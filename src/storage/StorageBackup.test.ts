import { afterEach, describe, expect, it, vi } from 'vitest';
import { Kernel, type ServiceMap } from '../kernel/Kernel';
import { WebFileSystemAdapter } from './FileSystem';
import { applyRestore, createBackup, prepareRestore } from './StorageBackup';

function fixture() {
  const persisted = new Map<string, string>();
  const setItem = vi.fn((key: string, value: string) => persisted.set(key, value));
  vi.stubGlobal('localStorage', { getItem: (key: string) => persisted.get(key) ?? null, setItem });
  const kernel = new Kernel();
  kernel.set('systemAppId', 'system');
  kernel.set('userAppId', 'user');
  kernel.register('permissions', { has: () => true, can: () => true } as unknown as ServiceMap['permissions']);
  return { kernel, fs: new WebFileSystemAdapter(kernel, { persistenceKey: 'backup-test' }), persisted, setItem };
}

describe('storage backup', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('exports only selected tiers and excludes known sensitive entries', () => {
    const { fs } = fixture();
    fs.write('system', 'user', 'document', { title: 'hello' });
    fs.write('system', 'user', 'account', { apiToken: 'secret' });
    fs.write('system', 'user', 'password.txt', 'private');
    fs.write('system', 'app', 'example/config', 'app data');
    fs.write('system', 'sys', 'app-consents-v1', { decision: 'allowed' });
    const backup = createBackup(fs, 'system', ['user']);
    expect(backup.document.entries.map(entry => entry.key)).toEqual(['document']);
    expect(backup.excluded).toBe(2);
    expect(JSON.stringify(backup.document)).not.toContain('private');
    expect(fs.flush().success).toBe(true);
  });

  it('rejects system entries, duplicate keys, and sensitive fields on restore', () => {
    const { fs } = fixture();
    const document = { format: 'sentryos-data', version: 1, entries: [{ tier: 'sys', key: 'app-consents-v1', owner: 'system', data: {} }] };
    expect(() => prepareRestore(fs, 'system', JSON.stringify(document))).toThrow('Invalid');
    document.entries[0] = { tier: 'user', key: 'doc', owner: 'user', data: { password: 'x' } };
    expect(() => prepareRestore(fs, 'system', JSON.stringify(document))).toThrow('sensitive');
    document.entries[0].data = {};
    document.entries.push(document.entries[0]);
    expect(() => prepareRestore(fs, 'system', JSON.stringify(document))).toThrow('Duplicate');
  });

  it('previews conflicts and restores selected data', () => {
    const { fs } = fixture();
    fs.write('system', 'user', 'doc', 'old');
    const backup = {
      format: 'sentryos-data', version: 1,
      entries: [
        { tier: 'user', key: 'doc', owner: 'user', data: 'new' },
        { tier: 'app', key: 'app/config', owner: 'app', data: { setting: true } },
      ],
    };
    const plan = prepareRestore(fs, 'system', JSON.stringify(backup));
    expect(plan.conflicts).toBe(1);
    expect(fs.read('system', 'user', 'doc').data?.data).toBe('old');
    applyRestore(fs, 'system', plan);
    expect(fs.read('system', 'user', 'doc').data?.data).toBe('new');
    expect(fs.read('system', 'app', 'app/config').data?.data).toEqual({ setting: true });
  });

  it('rejects restores that exceed tier capacity before writing', () => {
    const { kernel } = fixture();
    const fs = new WebFileSystemAdapter(kernel, { persistenceKey: 'capacity-test', tierCapacities: { user: 128 } });
    const document = {
      format: 'sentryos-data', version: 1,
      entries: [{ tier: 'user', key: 'doc', owner: 'user', data: 'x'.repeat(200) }],
    };
    expect(() => prepareRestore(fs, 'system', JSON.stringify(document))).toThrow('capacity');
    expect(fs.read('system', 'user', 'doc').error).toBe('NotFound');
  });

  it('applies space-releasing overwrites before new entries', () => {
    const { kernel } = fixture();
    const fs = new WebFileSystemAdapter(kernel, { persistenceKey: 'restore-order', tierCapacities: { user: 125 } });
    expect(fs.write('system', 'user', 'doc', 'x'.repeat(50)).success).toBe(true);
    const plan = prepareRestore(fs, 'system', JSON.stringify({
      format: 'sentryos-data', version: 1,
      entries: [
        { tier: 'user', key: 'new', owner: 'system', data: 'y'.repeat(40) },
        { tier: 'user', key: 'doc', owner: 'system', data: '' },
      ],
    }));
    applyRestore(fs, 'system', plan);
    expect(fs.read('system', 'user', 'new').data?.data).toBe('y'.repeat(40));
    expect(fs.read('system', 'user', 'doc').data?.data).toBe('');
  });

  it('rolls back changes when persistence fails during restore', () => {
    const { kernel, fs, setItem } = fixture();
    fs.write('system', 'user', 'doc', 'original');
    expect(fs.flush().success).toBe(true);
    const plan = prepareRestore(fs, 'system', JSON.stringify({
      format: 'sentryos-data', version: 1,
      entries: [
        { tier: 'user', key: 'doc', owner: 'user', data: 'modified' },
        { tier: 'app', key: 'app/new', owner: 'app', data: 'new' },
      ],
    }));
    setItem.mockImplementationOnce(() => { throw new Error('quota'); });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => applyRestore(fs, 'system', plan)).toThrow('Cannot persist restore');
      expect(fs.read('system', 'user', 'doc').data?.data).toBe('original');
      expect(fs.read('system', 'app', 'app/new').error).toBe('NotFound');
      const restored = new WebFileSystemAdapter(kernel, { persistenceKey: 'backup-test' });
      expect(restored.read('system', 'user', 'doc').data?.data).toBe('original');
      expect(restored.read('system', 'app', 'app/new').error).toBe('NotFound');
    } finally {
      log.mockRestore();
    }
  });

  it('reports when a rollback also cannot be persisted', () => {
    const { fs, setItem } = fixture();
    fs.write('system', 'user', 'doc', 'original');
    expect(fs.flush().success).toBe(true);
    const plan = prepareRestore(fs, 'system', JSON.stringify({
      format: 'sentryos-data', version: 1,
      entries: [{ tier: 'user', key: 'doc', owner: 'user', data: 'changed' }],
    }));
    setItem.mockImplementation(() => { throw new Error('storage unavailable'); });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => applyRestore(fs, 'system', plan)).toThrow('rollback could not be persisted');
      expect(fs.read('system', 'user', 'doc').data?.data).toBe('original');
    } finally {
      log.mockRestore();
    }
  });
});
