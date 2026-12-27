import { afterEach, describe, expect, it, vi } from 'vitest';
import { Kernel, type ServiceMap } from '../kernel/Kernel';
import { RuntimeRegistry } from '../runtime/RuntimeRegistry';
import { loadApplicationCatalog, type RegisteredApplication } from './ApplicationCatalog';
import { ApplicationLauncher } from './ApplicationLauncher';
import { EnvironmentManager } from '../environment/EnvironmentManager';

function createLauncher() {
  const kernel = new Kernel();
  const registry = new RuntimeRegistry();
  const processes = new Map<number, {
    pid: number; appDefId: string; processAppId: string; type: 'Window'; parentPid: number | null;
    status: 'running'; children: Set<number>;
  }>();
  const launch = vi.fn((_caller: string, appId: string, options: { parentPid?: number }) => {
    const pid = processes.size + 1;
    processes.set(pid, { pid, appDefId: appId, processAppId: `p${pid}`, type: 'Window', parentPid: options.parentPid ?? null, status: 'running', children: new Set() });
    if (options.parentPid) processes.get(options.parentPid)?.children.add(pid);
    return { success: true, data: pid };
  });
  const terminate = vi.fn((_caller: string, pid: number) => {
    const proc = processes.get(pid);
    if (proc?.parentPid) processes.get(proc.parentPid)?.children.delete(pid);
    processes.delete(pid);
    return { success: true, data: pid };
  });
  const executeBinary = vi.fn((_pid: number, _code: ArrayBuffer) => ({ success: true }));
  const destroyProcessRuntime = vi.fn();
  registry.register('riscv', { executeBinary, destroyProcessRuntime } as unknown as ServiceMap['runtime']);
  const environment = new EnvironmentManager();
  kernel.set('systemAppId', 'system');
  kernel.set('userAppId', 'user');
  kernel.register('runtimeRegistry', registry);
  kernel.register('environmentManager', environment);
  kernel.register('processManager', {
    launch, terminate,
    get: (pid: number) => processes.get(pid),
    getByProcessAppId: (id: string) => Array.from(processes.values()).find(p => p.processAppId === id),
  } as unknown as ServiceMap['processManager']);
  kernel.register('appManager', { get: () => ({ name: 'Test' }) } as unknown as ServiceMap['appManager']);
  const ensure = vi.fn().mockResolvedValue(true);
  kernel.register('appConsent', { ensure } as unknown as ServiceMap['appConsent']);
  kernel.register('eventBus', { emit: vi.fn() } as unknown as ServiceMap['eventBus']);
  kernel.register('systemMonitor', { recordProcessLaunch: vi.fn(), recordProcessTerminate: vi.fn(), recordDiagnostic: vi.fn() } as unknown as ServiceMap['systemMonitor']);
  kernel.register('systemAlert', { show: vi.fn() } as unknown as ServiceMap['systemAlert']);
  kernel.register('kernelConsole', { closeSessionByProcess: vi.fn() } as unknown as ServiceMap['kernelConsole']);
  const getWindowsByProcess = vi.fn((): string[] => []);
  const closeWindow = vi.fn();
  kernel.register('windowManager', { getWindowsByProcess, closeWindow, cleanupProcess: vi.fn() } as unknown as ServiceMap['windowManager']);
  return { kernel, launcher: new ApplicationLauncher(kernel), processes, registry, environment, launch, terminate, executeBinary, destroyProcessRuntime, ensure, getWindowsByProcess, closeWindow };
}

const app: RegisteredApplication = {
  appId: 'test', name: 'Test', version: '1', permissions: [], packageName: 'test',
  entryPath: 'apps/test', mainPath: 'apps/test/main', runtimeType: 'Window',
  autoStart: false, hidden: false, engine: 'riscv', entryFormat: 'binary',
};

describe('application launch lifecycle', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('resolves and validates library variant paths from the package manifest', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json(['apps/example']))
      .mockResolvedValueOnce(Response.json({
        name: 'example',
        apps: [
          { id: 'library', name: 'Library', main: 'main.js', type: 'Library', libraryVariants: { lua: 'main.lua' } },
          { id: 'invalid', name: 'Invalid', main: 'main.js', type: 'Library', libraryVariants: { lua: false } },
        ],
      })));
    const result = await loadApplicationCatalog();
    expect(result.success).toBe(true);
    expect(result.data?.apps).toHaveLength(1);
    expect(result.data?.apps[0].libraryVariants).toEqual({ lua: '/apps/example/main.lua' });
  });

  it('accepts declared optional permissions but rejects malformed or wildcard declarations', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json(['apps/example']))
      .mockResolvedValueOnce(Response.json({
        name: 'example',
        apps: [
          { id: 'valid', name: 'Valid', main: 'main.js', optionalPermissions: ['clipboard.read'] },
          { id: 'wildcard', name: 'Wildcard', main: 'main.js', optionalPermissions: ['file.*'] },
          { id: 'invalid', name: 'Invalid', main: 'main.js', optionalPermissions: [42] },
        ],
      })));
    const result = await loadApplicationCatalog();
    expect(result.data?.apps).toHaveLength(1);
    expect(result.data?.apps[0].optionalPermissions).toEqual(['clipboard.read']);
  });

  it('passes binary entry bytes to a compatible runtime', async () => {
    const fixture = createLauncher();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([0, 255, 17]))));
    const result = await fixture.launcher.launchApplication({ app, type: 'Window' });
    expect(result).toEqual({ success: true, pid: 1 });
    const bytes = fixture.executeBinary.mock.calls[0][1];
    expect(Array.from(new Uint8Array(bytes))).toEqual([0, 255, 17]);
  });

  it('does not create a process when permission review is denied', async () => {
    const fixture = createLauncher();
    fixture.ensure.mockResolvedValue(false);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([0]))));
    expect(await fixture.launcher.launchApplication({ app, type: 'Window' })).toEqual({ success: false, error: 'ConsentDenied' });
    expect(fixture.launch).not.toHaveBeenCalled();
  });

  it('does not launch an outdated local snapshot after permission review', async () => {
    const fixture = createLauncher();
    const local = { ...app, localFiles: { 'main.js': 'old' } };
    fixture.kernel.set('catalogApps', [local]);
    let approve!: (value: boolean) => void;
    fixture.ensure.mockImplementationOnce(() => new Promise<boolean>(resolve => { approve = resolve; }));
    const pending = fixture.launcher.launchApplication({ app: local, type: 'Window' });
    fixture.kernel.get('catalogApps')[0] = { ...local, localFiles: { 'main.js': 'new' } };
    approve(true);
    expect(await pending).toEqual({ success: false, error: 'ApplicationChanged' });
    expect(fixture.launch).not.toHaveBeenCalled();
  });

  it('does not execute a redirected source that fails review', async () => {
    const fixture = createLauncher();
    fixture.ensure.mockResolvedValueOnce(false);
    const response = new Response(new Uint8Array([0]));
    Object.defineProperty(response, 'url', { value: 'https://other.example/main' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    expect(await fixture.launcher.launchApplication({ app, type: 'Window' })).toEqual({ success: false, error: 'ConsentDenied' });
    expect(fixture.executeBinary).not.toHaveBeenCalled();
    expect(fixture.processes.size).toBe(0);
    expect(fixture.ensure).toHaveBeenLastCalledWith(app, 'https://other.example/main', {
      entry: expect.any(ArrayBuffer),
      dependencies: JSON.stringify([[], []]),
    }, true);
  });

  it('does not execute until consent covers the prepared dependency snapshot', async () => {
    const fixture = createLauncher();
    const execute = vi.fn(() => ({ success: true }));
    const prepareModules = vi.fn(async () => ({ success: true, data: 'changed module bytes' }));
    fixture.registry.register('text-test', {
      execute,
      prepareModules,
      destroyProcessRuntime: fixture.destroyProcessRuntime,
    } as unknown as ServiceMap['runtime']);
    fixture.ensure.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('entry bytes')));
    const textApp = { ...app, engine: 'text-test', entryFormat: 'text' as const };
    expect(await fixture.launcher.launchApplication({ app: textApp, type: 'Window' })).toEqual({ success: false, error: 'ConsentDenied' });
    expect(prepareModules).toHaveBeenCalledTimes(1);
    expect(fixture.ensure).toHaveBeenLastCalledWith(textApp, textApp.mainPath, {
      entry: 'entry bytes',
      dependencies: 'changed module bytes',
    }, true);
    expect(execute).not.toHaveBeenCalled();
    expect(fixture.processes.size).toBe(0);
  });

  it('fails and removes the process when the requested engine is missing', async () => {
    const fixture = createLauncher();
    const result = await fixture.launcher.launchApplication({ app: { ...app, engine: 'missing' }, type: 'Window' });
    expect(result).toEqual({ success: false, error: 'RuntimeNotFound' });
    expect(fixture.processes.size).toBe(0);
    expect(fixture.executeBinary).not.toHaveBeenCalled();
  });

  it('cleans up child runtimes before terminating their parent', () => {
    const fixture = createLauncher();
    fixture.launch('user', 'test', {});
    fixture.launch('p1', 'test', { parentPid: 1 });
    fixture.registry.bindProcess(1, 'p1', 'riscv');
    fixture.registry.bindProcess(2, 'p2', 'riscv');
    fixture.launcher.terminateApplication('p1', 'test');
    expect(fixture.destroyProcessRuntime.mock.calls).toEqual([[2], [1]]);
    expect(fixture.processes.size).toBe(0);
  });

  it('forces window cleanup when terminating a process', () => {
    const fixture = createLauncher();
    fixture.launch('user', 'test', {});
    fixture.registry.bindProcess(1, 'p1', 'riscv');
    fixture.getWindowsByProcess.mockReturnValue(['window-1']);
    fixture.launcher.terminateApplication('p1', 'test');
    expect(fixture.closeWindow).toHaveBeenCalledWith('p1', 'window-1', true);
    expect(fixture.processes.size).toBe(0);
  });

  it('registers all library language variants without requiring their runtime', async () => {
    const fixture = createLauncher();
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('javascript source'))
      .mockResolvedValueOnce(new Response('lua source')));
    const library = { ...app, name: 'Library', runtimeType: 'Library' as const, entryFormat: 'text' as const, libraryVariants: { lua: 'apps/test/main.lua' } };
    expect(await fixture.launcher.launchApplication({ app: library, type: 'Library' })).toEqual({ success: true, pid: 1 });
    expect(fixture.environment.getLibraryCode('test/Library', 'riscv')).toBe('javascript source');
    expect(fixture.environment.getLibraryCode('test/Library', 'lua')).toBe('lua source');
    expect(fixture.processes.size).toBe(0);
  });

  it('does not register a library partially if a variant is missing', async () => {
    const fixture = createLauncher();
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response('javascript source'))
      .mockResolvedValueOnce(new Response('', { status: 404 })));
    const library = { ...app, name: 'Library', runtimeType: 'Library' as const, entryFormat: 'text' as const, libraryVariants: { lua: 'apps/test/missing.lua' } };
    expect(await fixture.launcher.launchApplication({ app: library, type: 'Library' })).toEqual({ success: false, error: 'FetchFailed' });
    expect(fixture.environment.hasLibrary('test/Library')).toBe(false);
    expect(fixture.processes.size).toBe(0);
  });
});
