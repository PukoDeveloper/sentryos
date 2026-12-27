import { afterEach, describe, expect, it, vi } from 'vitest';
import { Kernel, type ServiceMap } from '../kernel/Kernel';
import { SYSTEM_PRIVATE_CONSENT_KEY, WebFileSystemAdapter } from '../storage/FileSystem';
import { AppConsent, type ConsentSnapshot } from './AppConsent';
import type { RegisteredApplication } from './ApplicationCatalog';
import { Process } from '../process/Process';

const app: RegisteredApplication = {
  appId: 'example', name: 'Example', version: '1', permissions: ['file.read.user'],
  packageName: 'example', entryPath: '/apps/example', mainPath: '/apps/example/main.js',
  runtimeType: 'Window', autoStart: false, hidden: false,
};

function fixture() {
  const persisted = new Map<string, string>();
  const setItem = vi.fn((key: string, value: string) => persisted.set(key, value));
  vi.stubGlobal('localStorage', { getItem: (key: string) => persisted.get(key) ?? null, setItem });
  vi.stubGlobal('location', { origin: 'https://sentry.example' });
  const kernel = new Kernel();
  kernel.set('systemAppId', 'system');
  kernel.set('userAppId', 'user');
  kernel.set('loginUser', 'alice');
  kernel.set('loginSubject', 'subject-alice');
  kernel.set('loginEndpoint', 'https://auth.example');
  kernel.register('permissions', { has: () => true, can: () => true, grant: () => ({ success: true }) } as unknown as ServiceMap['permissions']);
  const fs = new WebFileSystemAdapter(kernel, { persistenceKey: 'consent-test' });
  kernel.register('fileSystem', fs);
  const definition = { name: app.name, version: app.version, permissions: [...app.permissions] };
  kernel.register('appManager', { get: () => definition } as unknown as ServiceMap['appManager']);
  kernel.register('environmentManager', { getVariable: () => 'https://auth.example' } as unknown as ServiceMap['environmentManager']);
  const review = vi.fn().mockResolvedValue(true);
  kernel.register('appInstaller', { requestPermissionReview: review } as unknown as ServiceMap['appInstaller']);
  const consent = new AppConsent(kernel);
  const ensure = (
    targetApp: RegisteredApplication,
    source: string,
    promptDenied = false,
    snapshot: ConsentSnapshot = { entry: source, dependencies: '[]' },
  ) => consent.ensure(targetApp, source, snapshot, promptDenied);
  return { consent, ensure, kernel, fs, setItem, review, definition };
}

describe('application permission decisions', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reuses decisions per subject, and rechecks upgrades and redirected sources', async () => {
    const f = fixture();
    expect(await f.ensure(app, app.mainPath)).toBe(true);
    expect(await f.ensure(app, app.mainPath)).toBe(true);
    expect(f.review).toHaveBeenCalledTimes(1);
    f.definition.permissions.push('*');
    expect(await f.ensure(app, app.mainPath)).toBe(true);
    expect(await f.ensure(app, 'https://other.example/main.js')).toBe(true);
    f.kernel.set('loginSubject', 'subject-bob');
    expect(await f.ensure(app, app.mainPath)).toBe(true);
    expect(f.review).toHaveBeenCalledTimes(4);
  });

  it('requires renewed consent when entry or imported source bytes change at the same URL', async () => {
    const f = fixture();
    const snapshot = { entry: 'entry-v1', dependencies: 'modules-v1' };
    expect(await f.ensure(app, app.mainPath, false, snapshot)).toBe(true);
    expect(await f.ensure(app, app.mainPath, false, snapshot)).toBe(true);
    expect(await f.ensure(app, app.mainPath, false, { ...snapshot, entry: 'entry-v2' })).toBe(true);
    expect(await f.ensure(app, app.mainPath, false, { ...snapshot, dependencies: 'modules-v2' })).toBe(true);
    expect(f.review).toHaveBeenCalledTimes(3);
  });

  it('retains a denial without prompting during automatic start, but permits explicit reconsideration', async () => {
    const f = fixture();
    f.review.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await f.ensure(app, app.mainPath)).toBe(false);
    expect(await f.ensure(app, app.mainPath)).toBe(false);
    expect(f.review).toHaveBeenCalledTimes(1);
    expect(await f.ensure(app, app.mainPath, true)).toBe(true);
    expect(f.review).toHaveBeenCalledTimes(2);
  });

  it('requires review again when previously removed high-risk permissions return', async () => {
    const f = fixture();
    expect(await f.ensure(app, app.mainPath)).toBe(true);
    f.definition.permissions = ['window.create'];
    expect(await f.ensure(app, app.mainPath)).toBe(true);
    expect(f.review).toHaveBeenCalledTimes(1);
    f.definition.permissions.push('file.read.user');
    expect(await f.ensure(app, app.mainPath)).toBe(true);
    expect(f.review).toHaveBeenCalledTimes(2);
  });

  it('revokes all source decisions for one user and requires explicit reconsideration', async () => {
    const f = fixture();
    const redirected = 'https://other.example/main.js';
    expect(await f.ensure(app, app.mainPath)).toBe(true);
    expect(await f.ensure(app, redirected)).toBe(true);
    f.kernel.set('loginSubject', 'subject-bob');
    expect(await f.ensure(app, app.mainPath)).toBe(true);
    f.kernel.set('loginSubject', 'subject-alice');
    await f.consent.revoke(app);
    expect(await f.ensure(app, app.mainPath)).toBe(false);
    expect(await f.ensure(app, redirected)).toBe(false);
    expect(await f.ensure(app, app.mainPath, true)).toBe(true);
    expect(await f.ensure(app, app.mainPath)).toBe(true);
    expect(await f.ensure(app, redirected)).toBe(false);
    f.kernel.set('loginSubject', 'subject-bob');
    expect(await f.ensure(app, app.mainPath)).toBe(true);
    expect(f.review).toHaveBeenCalledTimes(4);
  });

  it('does not apply an unpersisted revocation', async () => {
    const f = fixture();
    expect(await f.ensure(app, app.mainPath)).toBe(true);
    f.setItem.mockImplementationOnce(() => { throw new Error('quota'); });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(f.consent.revoke(app)).rejects.toThrow('Cannot persist');
      expect(await f.ensure(app, app.mainPath)).toBe(true);
    } finally {
      log.mockRestore();
    }
  });

  it('does not revoke when the requester stops before the decision is saved', async () => {
    const f = fixture();
    expect(await f.ensure(app, app.mainPath)).toBe(true);
    await expect(f.consent.revoke(app, () => false)).rejects.toThrow('ProcessNotRunning');
    expect(await f.ensure(app, app.mainPath)).toBe(true);
  });

  it('orders revocation after an in-progress review', async () => {
    const f = fixture();
    let resolveReview!: (value: boolean) => void;
    f.review.mockReturnValueOnce(new Promise<boolean>(resolve => { resolveReview = resolve; }));
    const first = f.ensure(app, app.mainPath);
    await vi.waitFor(() => expect(f.review).toHaveBeenCalledTimes(1));
    const revoked = f.consent.revoke(app);
    resolveReview(true);
    expect(await first).toBe(true);
    await revoked;
    expect(await f.ensure(app, app.mainPath)).toBe(false);
  });

  it('serializes separate decisions without losing either record', async () => {
    const f = fixture();
    const other = { ...app, appId: 'other', name: 'Other', mainPath: '/apps/other/main.js' };
    expect(await Promise.all([f.ensure(app, app.mainPath), f.ensure(other, other.mainPath)])).toEqual([true, true]);
    const stored = f.fs.read('system', 'sys', SYSTEM_PRIVATE_CONSENT_KEY);
    expect(stored.success).toBe(true);
    expect(Object.keys(stored.data?.data ?? {})).toHaveLength(2);
  });

  it('fails closed and rolls back an unpersisted decision', async () => {
    const f = fixture();
    f.setItem.mockImplementationOnce(() => { throw new Error('quota'); });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await expect(f.ensure(app, app.mainPath)).rejects.toThrow('Cannot persist');
      expect(f.fs.read('system', 'sys', SYSTEM_PRIVATE_CONSENT_KEY).error).toBe('NotFound');
      expect(await f.ensure(app, app.mainPath)).toBe(true);
      expect(f.review).toHaveBeenCalledTimes(2);
    } finally {
      log.mockRestore();
    }
  });

  it('grants only a declared optional permission after an explicit per-process approval', async () => {
    const f = fixture();
    const process = new Process(1, 'example', 'instance', 'Window');
    process.sourceUrl = 'https://cdn.example/main.js';
    const grants = new Set<string>();
    const grant = vi.fn((_system: string, _target: string, permission: string) => {
      grants.add(permission);
      return { success: true };
    });
    const kernel = f.kernel;
    const permissions = kernel.resolve('permissions');
    vi.spyOn(permissions, 'can').mockImplementation((_appId, permission) => grants.has(permission));
    vi.spyOn(permissions, 'grant').mockImplementation(grant);
    kernel.register('processManager', { get: () => process } as unknown as ServiceMap['processManager']);
    const optional = { ...app, optionalPermissions: ['clipboard.read'] };
    expect(await f.consent.requestOptional(optional, process, '*')).toEqual({ success: false, error: 'InvalidPermission' });
    expect(await f.consent.requestOptional(optional, process, 'clipboard.write')).toEqual({ success: false, error: 'PermissionNotDeclared' });
    f.review.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await f.consent.requestOptional(optional, process, 'clipboard.read')).toEqual({ success: true, data: { granted: false } });
    expect(f.review.mock.calls[0][0].sourceUrl).toBe('https://cdn.example/main.js');
    expect(grant).not.toHaveBeenCalled();
    expect(await f.consent.requestOptional(optional, process, 'clipboard.read')).toEqual({ success: true, data: { granted: true } });
    expect(grant).toHaveBeenCalledWith('system', 'instance', 'clipboard.read');
    expect(await f.consent.requestOptional(optional, process, 'clipboard.read')).toEqual({ success: true, data: { granted: true } });
    expect(f.review).toHaveBeenCalledTimes(2);
  });

  it('does not grant a permission after the requesting process stops', async () => {
    const f = fixture();
    const process = new Process(1, 'example', 'instance', 'Window');
    vi.spyOn(f.kernel.resolve('permissions'), 'can').mockReturnValue(false);
    const grant = vi.spyOn(f.kernel.resolve('permissions'), 'grant');
    f.kernel.register('processManager', { get: () => process } as unknown as ServiceMap['processManager']);
    let respond!: (allowed: boolean) => void;
    f.review.mockReturnValueOnce(new Promise<boolean>(resolve => { respond = resolve; }));
    const pending = f.consent.requestOptional({ ...app, optionalPermissions: ['clipboard.read'] }, process, 'clipboard.read');
    await vi.waitFor(() => expect(f.review).toHaveBeenCalledTimes(1));
    expect(await f.consent.requestOptional({ ...app, optionalPermissions: ['clipboard.read'] }, process, 'clipboard.read'))
      .toEqual({ success: false, error: 'RequestPending' });
    process.markStopped();
    respond(true);
    expect(await pending).toEqual({ success: false, error: 'ProcessNotRunning' });
    expect(grant).not.toHaveBeenCalled();
  });

  it('surfaces review and grant failures without claiming approval', async () => {
    const f = fixture();
    const process = new Process(1, 'example', 'instance', 'Window');
    const optional = { ...app, optionalPermissions: ['clipboard.read'] };
    vi.spyOn(f.kernel.resolve('permissions'), 'can').mockReturnValue(false);
    vi.spyOn(f.kernel.resolve('permissions'), 'grant').mockReturnValue({ success: false, error: 'PermissionDenied' });
    f.kernel.register('processManager', { get: () => process } as unknown as ServiceMap['processManager']);
    expect(await f.consent.requestOptional(optional, process, 'clipboard.read')).toEqual({ success: false, error: 'PermissionDenied' });
    f.review.mockRejectedValueOnce(new Error('UI unavailable'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(await f.consent.requestOptional(optional, process, 'clipboard.read')).toEqual({ success: false, error: 'ConsentUnavailable' });
    } finally {
      log.mockRestore();
    }
  });
});
