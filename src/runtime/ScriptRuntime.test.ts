import { beforeAll, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../events/EventBus';
import { Kernel, type ServiceMap } from '../kernel/Kernel';
import { RuntimeRegistry } from './RuntimeRegistry';
import { initializeQuickJS } from './QuickJsInit';
import { ScriptRuntime } from './ScriptRuntime';
import { SystemMonitor } from '../monitor/SystemMonitor';

function createRuntime(allowLibrary = true, limits?: { executionTimeoutMs?: number; memoryLimitBytes?: number; maxStackBytes?: number }, monitor?: SystemMonitor): ScriptRuntime {
  const kernel = new Kernel();
  const process = {
    pid: 1,
    appDefId: 'test-app',
    processAppId: 'test-app',
    type: 'Window' as const,
    parentPid: null,
    status: 'running' as const,
    children: new Set<number>(),
  };
  const runtimeRegistry = new RuntimeRegistry();
  if (monitor) kernel.register('systemMonitor', monitor);
  kernel.set('catalogApps', []);
  runtimeRegistry.registerApi('asyncApi', () => ({
    request: () => Promise.resolve({ success: true, data: 'complete' }),
    fail: () => Promise.reject(new Error('request failed')),
  }), [], 'asyncApi');

  kernel.register('processManager', {
    get: (pid: number) => pid === process.pid ? process : undefined,
  } as unknown as ServiceMap['processManager']);
  kernel.register('permissions', {
    has: (_appId: string, permission: string) => permission !== 'env.library.load' || allowLibrary,
    hasAnyUnder: () => false,
  } as unknown as ServiceMap['permissions']);
  kernel.register('eventBus', new EventBus(kernel));
  kernel.register('runtimeRegistry', runtimeRegistry);
  kernel.register('environmentManager', {
    getLibraryCode: (id: string) => id === 'test/lib' ? 'export const value = 42;' : undefined,
  } as unknown as ServiceMap['environmentManager']);

  return new ScriptRuntime(kernel, limits);
}

describe('ScriptRuntime async host APIs and module loading', () => {
  beforeAll(async () => {
    await initializeQuickJS();
  });

  it('bridges a host Promise into QuickJS and runs guest Promise callbacks', async () => {
    const runtime = createRuntime();
    try {
      const execution = runtime.execute(
        1,
        "OS.asyncApi.request().then(result => { globalThis.asyncResult = result.data; });",
      );

      expect(execution.success).toBe(true);
      await vi.waitFor(() => {
        expect(runtime.evaluateInContext(1, 'globalThis.asyncResult').data).toBe('complete');
      });
    } finally {
      runtime.destroyAll();
    }
  });

  it('interrupts long-running timer callbacks and keeps the runtime usable', async () => {
    vi.stubGlobal('window', globalThis);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const runtime = createRuntime(true, { executionTimeoutMs: 5 });
    try {
      expect(runtime.execute(1, 'globalThis.finished = false; setTimeout(() => { for (let i = 0; i < 10000000; i++) {} finished = true; }, 0);', 1000).success).toBe(true);
      await vi.waitFor(() => expect(log).toHaveBeenCalled());
      expect(runtime.execute(1, 'finished', 1000)).toEqual({ success: true, data: false });
    } finally {
      runtime.destroyAll();
      log.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('applies the execution budget to evaluation in an existing context', () => {
    const monitor = new SystemMonitor(0);
    const runtime = createRuntime(true, { executionTimeoutMs: 5 }, monitor);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(runtime.execute(1, 'globalThis.ready = true;', 1000).success).toBe(true);
      expect(runtime.evaluateInContext(1, 'for (let i = 0; i < 10000000; i++) {}')).toMatchObject({ success: false, error: 'RuntimeError' });
      expect(monitor.getSnapshot(1).diagnostics).toContainEqual(expect.objectContaining({ code: 'ExecutionBudgetExceeded', pid: 1 }));
      expect(runtime.execute(1, 'ready', 1000)).toEqual({ success: true, data: true });
    } finally {
      runtime.destroyAll();
      log.mockRestore();
    }
  });

  it('interrupts long-running promise jobs and reports the timeout', async () => {
    const runtime = createRuntime(true, { executionTimeoutMs: 5 });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(runtime.execute(1, 'globalThis.finished = false; OS.asyncApi.request().then(() => { for (let i = 0; i < 10000000; i++) {} finished = true; });', 1000).success).toBe(true);
      await vi.waitFor(() => expect(log).toHaveBeenCalledWith('[Runtime] QuickJS execution budget exceeded'));
      expect(runtime.execute(1, 'finished', 1000)).toEqual({ success: true, data: false });
    } finally {
      runtime.destroyAll();
      log.mockRestore();
    }
  });

  it('limits QuickJS memory independently for each process', () => {
    const runtime = createRuntime(true, { memoryLimitBytes: 2 * 1024 * 1024 });
    try {
      expect(runtime.execute(1, "'x'.repeat(8 * 1024 * 1024)", 1000)).toMatchObject({ success: false, error: 'RuntimeError' });
      expect(runtime.execute(1, '1 + 1', 1000)).toEqual({ success: true, data: 2 });
    } finally {
      runtime.destroyAll();
    }
  });

  it('rejects QuickJS promises when the host request rejects', async () => {
    const runtime = createRuntime();
    try {
      const execution = runtime.execute(
        1,
        "OS.asyncApi.fail().catch(error => { globalThis.asyncError = error.message; });",
      );

      expect(execution.success).toBe(true);
      await vi.waitFor(() => {
        expect(runtime.evaluateInContext(1, 'globalThis.asyncError').data).toBe('request failed');
      });
    } finally {
      runtime.destroyAll();
    }
  });

  it('preloads relative imports asynchronously before evaluating the app', async () => {
    const runtime = createRuntime();
    vi.stubGlobal('location', { origin: 'https://sentryos.test' });
    let dependencySource = "import { value } from './child.js'; export default { value };";
    let childSource = "export const value = 'preloaded';";
    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      const source = String(input).endsWith('/dep.js')
        ? dependencySource
        : childSource;
      return Promise.resolve(new Response(source, {
        status: 200,
        headers: { 'Content-Type': 'text/javascript' },
      }));
    }));

    try {
      const code = "import dep from './dep.js'; globalThis.importedValue = dep.value;";
      const prepared = await runtime.prepareModules!(1, code, 'apps/test/');

      expect(prepared.success).toBe(true);
      expect(fetch).toHaveBeenCalledWith('https://sentryos.test/apps/test/dep.js');
      expect(fetch).toHaveBeenCalledWith('https://sentryos.test/apps/test/child.js');
      expect(runtime.execute(1, code).success).toBe(true);
      expect(runtime.evaluateInContext(1, 'globalThis.importedValue').data).toBe('preloaded');
      const firstSnapshot = JSON.parse(prepared.data ?? '[]') as [Array<[string, string | null, string | null]>, Array<[string, string]>];
      expect(firstSnapshot[0].map(([path, , source]) => [path, source])).toEqual([
        ['https://sentryos.test/apps/test/child.js', "export const value = 'preloaded';"],
        ['https://sentryos.test/apps/test/dep.js', "import { value } from './child.js'; export default { value };"],
      ]);

      dependencySource = "import { value } from './child.js'; export default { value: value + ' changed' };";
      childSource = "export const value = 'updated';";
      const updated = await runtime.prepareModules!(1, code, 'apps/test/');
      expect(updated.data).not.toBe(prepared.data);
    } finally {
      runtime.destroyAll();
      vi.unstubAllGlobals();
    }
  });

  it('supports preloaded CommonJS-style imports() modules', async () => {
    const runtime = createRuntime();
    vi.stubGlobal('location', { origin: 'https://sentryos.test' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      'module.exports = { value: "preloaded" };',
      { status: 200, headers: { 'Content-Type': 'text/javascript' } },
    )));

    try {
      const code = "const dep = imports('./common.js'); globalThis.importedValue = dep.value;";
      expect((await runtime.prepareModules!(1, code, 'apps/test/')).success).toBe(true);
      expect(runtime.execute(1, code).success).toBe(true);
      expect(runtime.evaluateInContext(1, 'globalThis.importedValue').data).toBe('preloaded');
    } finally {
      runtime.destroyAll();
      vi.unstubAllGlobals();
    }
  });

  it('requires library permission for module imports', () => {
    const denied = createRuntime(false);
    const allowed = createRuntime(true);
    try {
      const code = "import { value } from '@test/lib'; globalThis.importedValue = value;";
      const result = denied.execute(1, code, 1000, 'apps/test/');
      expect(result.success).toBe(false);
      expect(JSON.stringify(result.data)).toContain('PermissionDenied');
      expect(allowed.execute(1, code, 1000, 'apps/test/').success).toBe(true);
      expect(allowed.evaluateInContext(1, 'globalThis.importedValue').data).toBe(42);
    } finally {
      denied.destroyAll();
      allowed.destroyAll();
    }
  });

  it('dispatches event callbacks with their channel and payload', () => {
    const runtime = createRuntime();
    try {
      expect(runtime.execute(1, `
        globalThis.onEvent = function(channel, payload) { globalThis.received = channel + ':' + payload.value; };
        OS.subscribe('sample');
        OS.emit('sample', { value: 3 });
      `).success).toBe(true);
      expect(runtime.evaluateInContext(1, 'globalThis.received').data).toBe('sample:3');
    } finally {
      runtime.destroyAll();
    }
  });
});
