// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Kernel } from '../kernel/Kernel';
import { RuntimeRegistry } from '../runtime/RuntimeRegistry';
import { WebFileSystemAdapter } from '../storage/FileSystem';
import { registerBackupApi } from './backupApi';

function fixture(allowed = true) {
  const persisted = new Map();
  vi.stubGlobal('localStorage', {
    getItem: key => persisted.get(key) ?? null,
    setItem: (key, value) => persisted.set(key, value),
  });
  const kernel = new Kernel();
  kernel.set('systemAppId', 'system');
  kernel.set('userAppId', 'user');
  kernel.register('permissions', { has: () => allowed, can: () => allowed });
  const fs = new WebFileSystemAdapter(kernel, { persistenceKey: 'backup-api-test' });
  kernel.register('fileSystem', fs);
  kernel.register('languageManager', { t: (_namespace, key) => key });
  kernel.register('processManager', { get: pid => pid === 1 ? { pid: 1, processAppId: 'app', status: 'running' } : undefined });
  const registry = new RuntimeRegistry();
  kernel.register('runtimeRegistry', registry);
  registerBackupApi(kernel);
  return { fs, kernel, api: registry.getHostApiEntries().get('backupApi').factory({ pid: 1, process: { pid: 1, processAppId: 'app' } }) };
}

describe('backup API', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it('does not open a download or picker without backup permission', async () => {
    const { api } = fixture(false);
    const confirm = vi.fn();
    vi.stubGlobal('confirm', confirm);
    expect(api.exportBackup(['user'])).toEqual({ success: false, error: 'PermissionDenied' });
    expect(await api.importBackup()).toEqual({ success: false, error: 'PermissionDenied' });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('requires confirmation and downloads only the selected tier', async () => {
    const { api, fs } = fixture();
    fs.write('system', 'user', 'doc', 'user data');
    fs.write('system', 'app', 'app/doc', 'app data');
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true));
    const blobs = [];
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob); return 'blob:backup'; });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    expect(api.exportBackup(['user'])).toEqual({ success: true, data: { entries: 1, excluded: 0 } });
    expect(blobs).toHaveLength(1);
    const saved = JSON.parse(await blobs[0].text());
    expect(saved.entries.map(entry => entry.key)).toEqual(['doc']);
    expect(fs.flush().success).toBe(true);
  });

  it('confirms conflicts before restoring a selected backup', async () => {
    const { api, fs } = fixture();
    fs.write('system', 'user', 'doc', 'old');
    const content = JSON.stringify({ format: 'sentryos-data', version: 1, entries: [{ tier: 'user', key: 'doc', owner: 'user', data: 'new' }] });
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true));
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function () {
      Object.defineProperty(this, 'files', { value: [{ size: content.length, text: async () => content }] });
      this.dispatchEvent(new Event('change'));
    });
    expect(await api.importBackup()).toEqual({ success: true, data: { entries: 1, conflicts: 1 } });
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('1 restore.conflicts'));
    expect(fs.read('system', 'user', 'doc').data.data).toBe('new');
  });

  it('does not restore when confirmation is declined', async () => {
    const { api, fs } = fixture();
    fs.write('system', 'user', 'doc', 'old');
    const content = JSON.stringify({ format: 'sentryos-data', version: 1, entries: [{ tier: 'user', key: 'doc', owner: 'user', data: 'new' }] });
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(false));
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function () {
      Object.defineProperty(this, 'files', { value: [{ size: content.length, text: async () => content }] });
      this.dispatchEvent(new Event('change'));
    });
    expect(await api.importBackup()).toEqual({ success: false, error: 'Cancelled' });
    expect(fs.read('system', 'user', 'doc').data.data).toBe('old');
    expect(fs.flush().success).toBe(true);
  });

  it('does not restore after the requesting process has terminated', async () => {
    const { api, fs, kernel } = fixture();
    vi.spyOn(kernel.resolve('processManager'), 'get').mockReturnValue(undefined);
    const content = JSON.stringify({ format: 'sentryos-data', version: 1, entries: [{ tier: 'user', key: 'doc', owner: 'user', data: 'new' }] });
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true));
    vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function () {
      Object.defineProperty(this, 'files', { value: [{ size: content.length, text: async () => content }] });
      this.dispatchEvent(new Event('change'));
    });
    expect(await api.importBackup()).toEqual({ success: false, error: 'ProcessNotRunning' });
    expect(fs.read('system', 'user', 'doc').error).toBe('NotFound');
    expect(window.confirm).not.toHaveBeenCalled();
  });
});
