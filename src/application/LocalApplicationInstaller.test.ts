// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApplicationManager } from './ApplicationManager';
import { inspectLocalApplication, installLocalApplication, loadLocalApplications, uninstallLocalApplication } from './LocalApplicationInstaller';
import { Kernel, type ServiceMap } from '../kernel/Kernel';
import { Process } from '../process/Process';
import { SYSTEM_PRIVATE_LOCAL_APPS_KEY, WebFileSystemAdapter } from '../storage/FileSystem';

function project(source = 'original') {
  return {
    format: 'sentryos-studio-project', version: 2, id: 'my-app',
    files: {
      'manifest.json': JSON.stringify({
        name: 'Example',
        apps: [{ id: 'my-app', name: 'Example', main: 'main.js', permissions: ['window.create'] }],
      }),
      'main.js': source,
    },
  };
}

function setup(review: ServiceMap['appInstaller']['requestLocalInstallReview'],
  uninstallReview: ServiceMap['appInstaller']['requestLocalUninstallReview'] = vi.fn()) {
  const kernel = new Kernel();
  kernel.set('systemAppId', 'system');
  kernel.set('userAppId', 'user');
  kernel.set('systemConfig', {});
  kernel.set('catalogApps', []);
  kernel.set('iconMap', new Map());
  kernel.register('permissions', {
    has: (id: string, permission: string) => id !== 'denied' || permission !== 'file.read.user',
    can: () => true,
  } as unknown as ServiceMap['permissions']);
  const fs = new WebFileSystemAdapter(kernel, { persistenceKey: `local-installer-test-${crypto.randomUUID()}` });
  kernel.register('fileSystem', fs);
  kernel.register('appManager', new ApplicationManager());
  const proc = new Process(1, 'studio', 'studio-process', 'Window');
  const denied = new Process(2, 'denied-app', 'denied', 'Window');
  const getByApp = vi.fn((): Process[] => []);
  kernel.register('processManager', {
    getByProcessAppId: (id: string) => id === proc.processAppId ? proc : id === denied.processAppId ? denied : undefined,
    getByApp,
  } as unknown as ServiceMap['processManager']);
  kernel.register('appInstaller', { requestLocalInstallReview: review, requestLocalUninstallReview: uninstallReview } as ServiceMap['appInstaller']);
  const setApplications = vi.fn();
  kernel.register('desktopShell', { setApplications } as unknown as ServiceMap['desktopShell']);
  expect(fs.write('system', 'user', 'project.json', project()).success).toBe(true);
  expect(fs.flush().success).toBe(true);
  return { kernel, fs, proc, setApplications, getByApp };
}

describe('local application installation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('identifies only valid projects the caller is permitted to read', () => {
    const { kernel, fs } = setup(vi.fn());
    const inspected = inspectLocalApplication(kernel, 'studio-process', 'user:project.json');
    expect(inspected.success).toBe(true);
    if (!inspected.success) throw new Error(inspected.error);
    expect(inspected.data).toMatchObject({
      projectId: 'my-app', packageName: 'Example', app: { id: 'my-app', permissions: ['window.create'] },
    });
    expect(inspected.data).not.toHaveProperty('files');
    expect(inspectLocalApplication(kernel, 'denied', 'user:project.json'))
      .toEqual({ success: false, error: 'PermissionDenied' });
    expect(inspectLocalApplication(kernel, 'studio-process', 'sys:project.json'))
      .toEqual({ success: false, error: 'InvalidPath' });
    expect(inspectLocalApplication(kernel, 'missing', 'user:project.json'))
      .toEqual({ success: false, error: 'ProcessNotRunning' });
    expect(fs.write('system', 'user', 'bad.json', { format: 'bad' }).success).toBe(true);
    expect(inspectLocalApplication(kernel, 'studio-process', 'user:bad.json'))
      .toEqual({ success: false, error: 'InvalidProject' });
  });

  it('installs a reviewed snapshot, isolates it from later edits, and reloads it', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    let confirm!: (result: { confirmed: boolean }) => void;
    const review = vi.fn(() => new Promise<{ confirmed: boolean }>(resolve => { confirm = resolve; }));
    const { kernel, fs, setApplications, getByApp } = setup(review);
    const pending = installLocalApplication(kernel, 'studio-process', 'user:project.json');
    expect(review).toHaveBeenCalledOnce();
    expect(fs.write('system', 'user', 'project.json', project('changed')).success).toBe(true);
    confirm({ confirmed: true });
    expect(await pending).toEqual({ success: true, appId: 'my-app', updated: false });
    const installed = kernel.get('catalogApps')[0];
    expect(installed.localFiles?.['main.js']).toBe('original');
    expect(installed.verifiedCoreSource).toBeUndefined();
    expect(setApplications).toHaveBeenCalledOnce();
    const loaded = loadLocalApplications(kernel);
    expect(loaded.success && loaded.apps[0].localFiles?.['main.js']).toBe('original');
    expect(fs.read('attacker', 'sys', SYSTEM_PRIVATE_LOCAL_APPS_KEY).error).toBe('PermissionDenied');
    expect(fs.write('system', 'user', 'other.json', project('other')).success).toBe(true);
    expect(await installLocalApplication(kernel, 'studio-process', 'user:other.json'))
      .toEqual({ success: false, error: 'ApplicationIdInUse' });
    getByApp.mockReturnValueOnce([new Process(2, 'my-app', 'running-app', 'Window')]);
    expect(await installLocalApplication(kernel, 'studio-process', 'user:project.json'))
      .toEqual({ success: false, error: 'ApplicationRunning' });
    const update = installLocalApplication(kernel, 'studio-process', 'user:project.json');
    confirm({ confirmed: true });
    expect(await update).toEqual({ success: true, appId: 'my-app', updated: true });
    expect(kernel.get('catalogApps')[0].localFiles?.['main.js']).toBe('changed');
    const persisted = fs.read('system', 'sys', SYSTEM_PRIVATE_LOCAL_APPS_KEY).data?.data;
    expect(typeof persisted).toBe('string');
    expect(JSON.parse(persisted as string)[0].previous.project.files['main.js']).toBe('original');
  });

  it('does not install after cancellation or persistence failure', async () => {
    const values = new Map<string, string>();
    let fail = false;
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (fail) { fail = false; throw new Error('quota'); }
        values.set(key, value);
      },
    });

    const review = vi.fn().mockResolvedValueOnce({ confirmed: false }).mockResolvedValue({ confirmed: true });
    const { kernel, fs } = setup(review);
    expect(await installLocalApplication(kernel, 'studio-process', 'user:project.json'))
      .toEqual({ success: false, error: 'Cancelled' });
    fail = true;
    expect(await installLocalApplication(kernel, 'studio-process', 'user:project.json'))
      .toEqual({ success: false, error: 'PersistenceFailed' });
    expect(kernel.resolve('appManager').get('my-app')).toBeUndefined();
    expect(kernel.get('catalogApps')).toEqual([]);
    expect(fs.read('system', 'sys', SYSTEM_PRIVATE_LOCAL_APPS_KEY).error).toBe('NotFound');
    expect(await installLocalApplication(kernel, 'studio-process', 'user:project.json'))
      .toEqual({ success: true, appId: 'my-app', updated: false });
    expect(fs.write('system', 'user', 'project.json', project('new')).success).toBe(true);
    expect(fs.flush().success).toBe(true);
    fail = true;
    expect(await installLocalApplication(kernel, 'studio-process', 'user:project.json'))
      .toEqual({ success: false, error: 'PersistenceFailed' });
    expect(kernel.get('catalogApps')[0].localFiles?.['main.js']).toBe('original');
    const loaded = loadLocalApplications(kernel);
    expect(loaded.success && loaded.apps[0].localFiles?.['main.js']).toBe('original');
  });

  it('preserves empty directories in installed and reloaded version 3 snapshots', async () => {
    const { kernel, fs } = setup(vi.fn().mockResolvedValue({ confirmed: true }));
    const input = { ...project(), version: 3, directories: ['empty/nested'] };
    expect(fs.write('system', 'user', 'project.json', input).success).toBe(true);
    expect(await installLocalApplication(kernel, 'studio-process', 'user:project.json'))
      .toEqual({ success: true, appId: 'my-app', updated: false });
    const persisted = fs.read('system', 'sys', SYSTEM_PRIVATE_LOCAL_APPS_KEY).data?.data;
    expect(typeof persisted).toBe('string');
    expect(JSON.parse(persisted as string)[0].project).toMatchObject({
      version: 3, directories: ['empty/nested'],
    });
    expect(loadLocalApplications(kernel).success).toBe(true);
  });

  it('uninstalls only after confirmation, preserves the project and rolls back persistence failures', async () => {
    const values = new Map<string, string>();
    let fail = false;
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (fail) { fail = false; throw new Error('quota'); }
        values.set(key, value);
      },
    });
    const review = vi.fn().mockResolvedValue({ confirmed: true });
    const uninstallReview = vi.fn().mockResolvedValueOnce({ confirmed: false }).mockResolvedValue({ confirmed: true });
    const { kernel, fs, getByApp } = setup(review, uninstallReview);
    await installLocalApplication(kernel, 'studio-process', 'user:project.json');
    getByApp.mockReturnValueOnce([new Process(2, 'my-app', 'running-app', 'Window')]);
    expect(await uninstallLocalApplication(kernel, 'studio-process', 'my-app'))
      .toEqual({ success: false, error: 'ApplicationRunning' });
    expect(await uninstallLocalApplication(kernel, 'studio-process', 'my-app'))
      .toEqual({ success: false, error: 'Cancelled' });
    fail = true;
    expect(await uninstallLocalApplication(kernel, 'studio-process', 'my-app'))
      .toEqual({ success: false, error: 'PersistenceFailed' });
    expect(kernel.resolve('appManager').get('my-app')).toBeDefined();
    expect(loadLocalApplications(kernel).success && kernel.get('catalogApps')).toHaveLength(1);
    expect(await uninstallLocalApplication(kernel, 'studio-process', 'my-app'))
      .toEqual({ success: true, appId: 'my-app' });
    expect(kernel.resolve('appManager').get('my-app')).toBeUndefined();
    expect(kernel.get('catalogApps')).toHaveLength(0);
    expect(loadLocalApplications(kernel)).toEqual({ success: true, apps: [] });
    expect(fs.read('system', 'user', 'project.json').data?.data).toEqual(project());
  });

  it('rejects uninstall if an instance starts while confirmation is open', async () => {
    let confirm!: (result: { confirmed: boolean }) => void;
    const uninstallReview = vi.fn(() => new Promise<{ confirmed: boolean }>(resolve => { confirm = resolve; }));
    const { kernel, getByApp } = setup(vi.fn().mockResolvedValue({ confirmed: true }), uninstallReview);
    await installLocalApplication(kernel, 'studio-process', 'user:project.json');
    const pending = uninstallLocalApplication(kernel, 'studio-process', 'my-app');
    getByApp.mockReturnValue([new Process(2, 'my-app', 'running-app', 'Window')]);
    confirm({ confirmed: true });
    expect(await pending).toEqual({ success: false, error: 'ApplicationRunning' });
    expect(kernel.get('catalogApps')).toHaveLength(1);
  });

  it('rejects a stale concurrent update rather than replacing the confirmed newer snapshot', async () => {
    const approvals: Array<(result: { confirmed: boolean }) => void> = [];
    const review = vi.fn()
      .mockResolvedValueOnce({ confirmed: true })
      .mockImplementation(() => new Promise<{ confirmed: boolean }>(resolve => approvals.push(resolve)));
    const { kernel, fs } = setup(review);
    await installLocalApplication(kernel, 'studio-process', 'user:project.json');
    expect(fs.write('system', 'user', 'project.json', project('first')).success).toBe(true);
    const first = installLocalApplication(kernel, 'studio-process', 'user:project.json');
    expect(fs.write('system', 'user', 'project.json', project('second')).success).toBe(true);
    const second = installLocalApplication(kernel, 'studio-process', 'user:project.json');
    approvals[1]({ confirmed: true });
    expect(await second).toEqual({ success: true, appId: 'my-app', updated: true });
    approvals[0]({ confirmed: true });
    expect(await first).toEqual({ success: false, error: 'ConcurrentModification' });
    expect(kernel.get('catalogApps')[0].localFiles?.['main.js']).toBe('second');
  });

  it('restores registration and snapshot if the desktop rejects an uninstall', async () => {
    const review = vi.fn().mockResolvedValue({ confirmed: true });
    const { kernel, setApplications } = setup(review, review);
    await installLocalApplication(kernel, 'studio-process', 'user:project.json');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    setApplications.mockImplementationOnce(() => { throw new Error('desktop failed'); });
    expect(await uninstallLocalApplication(kernel, 'studio-process', 'my-app'))
      .toEqual({ success: false, error: 'RegistrationFailed' });
    expect(kernel.resolve('appManager').get('my-app')).toBeDefined();
    expect(kernel.get('catalogApps')).toHaveLength(1);
    const loaded = loadLocalApplications(kernel);
    expect(loaded.success && loaded.apps[0].localFiles?.['main.js']).toBe('original');
  });
});
