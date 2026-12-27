import { describe, expect, it, vi } from 'vitest';
import { EventBus } from '../events/EventBus';
import { Kernel, type ServiceMap } from '../kernel/Kernel';
import { AdapterRuntime } from './AdapterRuntime';
import { RuntimeRegistry } from './RuntimeRegistry';
import type { HostApiFunction, HostApiValue, RuntimeAdapter } from './types';

describe('runtime-neutral event and IPC routing', () => {
  it('cleans up failed adapter initialization and permits a retry', () => {
    const kernel = new Kernel();
    const proc = { pid: 1, appDefId: 'app', processAppId: 'p1', type: 'Window', parentPid: null, status: 'running', children: new Set<number>() };
    kernel.register('runtimeRegistry', new RuntimeRegistry());
    kernel.register('permissions', { has: () => true, hasAnyUnder: () => true } as unknown as ServiceMap['permissions']);
    kernel.register('processManager', { get: () => proc } as unknown as ServiceMap['processManager']);
    kernel.register('eventBus', new EventBus(kernel));
    const destroy = vi.fn();
    const injectGlobals = vi.fn().mockImplementationOnce(() => { throw new Error('injection failed'); });
    const adapter: RuntimeAdapter = {
      createSandbox: () => 0,
      injectGlobals,
      execute: () => 'ok',
      destroy,
      callHandler: () => undefined,
    };
    const runtime = new AdapterRuntime(kernel, adapter);
    expect(runtime.execute(1, '')).toEqual({ success: false, error: 'RuntimeError', data: 'injection failed' });
    expect(destroy).toHaveBeenCalledWith(0);
    expect(runtime.getMemoryUsage().activeProcesses).toBe(0);
    expect(runtime.execute(1, '')).toEqual({ success: true, data: 'ok' });
    expect(runtime.evaluateInContext(1, '')).toEqual({ success: true, data: 'ok' });
    runtime.destroyAll();
    expect(destroy).toHaveBeenCalledTimes(2);
  });

  it('dispatches events and IPC across runtimes and uses the launcher for process lifecycle', async () => {
    const kernel = new Kernel();
    const processes = [
      { pid: 1, appDefId: 'parent', processAppId: 'p1', type: 'Window', parentPid: null, status: 'running', children: new Set([2]) },
      { pid: 2, appDefId: 'child', processAppId: 'p2', type: 'Window', parentPid: 1, status: 'running', children: new Set<number>() },
    ];
    const registry = new RuntimeRegistry();
    kernel.register('runtimeRegistry', registry);
    kernel.register('permissions', { has: () => true, hasAnyUnder: () => true } as unknown as ServiceMap['permissions']);
    kernel.register('processManager', {
      get: (pid: number) => processes.find(p => p.pid === pid),
      getByProcessAppId: (id: string) => processes.find(p => p.processAppId === id),
    } as unknown as ServiceMap['processManager']);
    const eventBus = new EventBus(kernel);
    kernel.register('eventBus', eventBus);
    const launchApplication = vi.fn().mockResolvedValue({ success: true, pid: 3 });
    const terminateApplication = vi.fn();
    kernel.register('applicationLauncher', { launchApplication, terminateApplication } as unknown as ServiceMap['applicationLauncher']);
    kernel.set('catalogApps', [{
      appId: 'child', name: 'Child', version: '1', permissions: [], packageName: 'test',
      entryPath: 'apps/test', mainPath: 'apps/test/main', runtimeType: 'Window', autoStart: false, hidden: false,
    }]);

    const surfaces = new Map<number, Record<string, HostApiValue>>();
    const calls = vi.fn();
    const adapter: RuntimeAdapter = {
      createSandbox: pid => ({ pid }),
      injectGlobals: (sandbox, api) => surfaces.set((sandbox as { pid: number }).pid, api),
      execute: () => undefined,
      callHandler: (sandbox, name, ...args) => calls((sandbox as { pid: number }).pid, name, ...args),
      destroy: () => undefined,
    };
    const parent = new AdapterRuntime(kernel, adapter);
    const child = new AdapterRuntime(kernel, adapter);
    registry.register('parent', parent);
    registry.register('child', child);
    registry.bindProcess(1, 'p1', 'parent');
    registry.bindProcess(2, 'p2', 'child');
    try {
      expect(parent.execute(1, '').success).toBe(true);
      expect(child.execute(2, '').success).toBe(true);
      const parentApi = surfaces.get(1)!;
      const childApi = surfaces.get(2)!;
      expect((parentApi.subscribe as HostApiFunction)('sample')).toEqual({ success: true });
      eventBus.emit('p1', 'sample', { value: 3 });
      expect(calls).toHaveBeenCalledWith(1, 'onEvent', 'sample', { value: 3 });

      expect((parentApi.sendToChild as HostApiFunction)(2, { hello: true })).toEqual({ success: true, data: true });
      expect(calls).toHaveBeenCalledWith(2, 'onMessage', expect.objectContaining({ fromPid: 1, payload: { hello: true } }));
      expect((childApi.receive as HostApiFunction)()).toEqual([expect.objectContaining({ fromPid: 1, toPid: 2 })]);
      expect(await (parentApi.spawnChild as HostApiFunction)('child')).toEqual({ success: true, pid: 3 });
      expect(launchApplication).toHaveBeenCalledWith(expect.objectContaining({ callerAppId: 'p1', parentPid: 1 }));
      vi.useFakeTimers();
      expect((parentApi.terminateSelf as HostApiFunction)()).toEqual({ success: true, data: 1 });
      vi.runAllTimers();
      expect(terminateApplication).toHaveBeenCalledWith('p1', 'Self-terminated');
    } finally {
      vi.useRealTimers();
      parent.destroyAll();
      child.destroyAll();
    }
  });
});
