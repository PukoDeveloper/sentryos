import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Kernel, type ServiceMap } from '../kernel/Kernel';
import { EventBus } from '../events/EventBus';
import { ApplicationManager } from '../application/ApplicationManager';
import { ProcessManager } from '../process/ProcessManager';
import { RuntimeRegistry } from './RuntimeRegistry';
import { initializeQuickJS } from './QuickJsInit';
import { ScriptRuntime } from './ScriptRuntime';

function fixture() {
  const kernel = new Kernel();
  let credential = 0;
  kernel.set('systemAppId', 'system');
  kernel.set('userAppId', 'user');
  kernel.set('catalogApps', []);
  kernel.register('permissions', {
    has: () => true,
    hasAnyUnder: () => true,
    new: () => ({ success: true, data: credential++ === 0 ? 'instance' : `instance-${credential}` }),
    removeApp: () => ({ success: true }),
  } as unknown as ServiceMap['permissions']);
  const apps = new ApplicationManager();
  apps.register({ name: 'Test', version: '1', permissions: [] }, 'test');
  kernel.register('appManager', apps);
  const bus = new EventBus(kernel);
  kernel.register('eventBus', bus);
  const manager = new ProcessManager(kernel);
  kernel.register('processManager', manager);
  const registry = new RuntimeRegistry();
  kernel.register('runtimeRegistry', registry);
  const runtime = new ScriptRuntime(kernel);
  registry.register('quickjs', runtime);
  const launch = manager.launch('system', 'test', { type: 'Window' });
  if (!launch.success || launch.data === undefined) throw new Error('fixture launch failed');
  registry.bindProcess(launch.data, 'instance', 'quickjs');
  return { kernel, runtime, registry, manager, bus, pid: launch.data };
}

describe('process suspension', () => {
  beforeAll(async () => { await initializeQuickJS(); });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('freezes timer deadlines and does not replay missed interval ticks', () => {
    vi.useFakeTimers();
    vi.stubGlobal('window', globalThis);
    const f = fixture();
    try {
      expect(f.runtime.execute(f.pid, `
        globalThis.ticks = 0; globalThis.done = false;
        globalThis.interval = setInterval(() => { ticks++; }, 30);
        setTimeout(() => { done = true; }, 100);
      `).success).toBe(true);
      vi.advanceTimersByTime(25);
      expect(f.manager.suspend('system', f.pid).success).toBe(true);
      expect(f.manager.suspend('system', f.pid).success).toBe(true);
      vi.advanceTimersByTime(1000);
      expect(f.runtime.execute(f.pid, 'ticks').error).toBe('ProcessNotRunning');
      expect(f.manager.resume('system', f.pid).success).toBe(true);
      vi.advanceTimersByTime(4);
      expect(f.runtime.execute(f.pid, '[ticks, done]').data).toEqual([0, false]);
      vi.advanceTimersByTime(71);
      expect(f.runtime.execute(f.pid, '[ticks, done]').data).toEqual([3, true]);
      expect(f.runtime.execute(f.pid, 'clearInterval(interval)').success).toBe(true);
      expect(f.runtime.getMemoryUsage().totalTimers).toBe(0);
    } finally {
      f.runtime.destroyAll();
    }
  });

  it('queues UI, event, IPC and asynchronous results until resumption', async () => {
    vi.stubGlobal('window', globalThis);
    const f = fixture();
    let resolveRequest!: (value: string) => void;
    f.registry.registerApi('asyncApi', () => ({
      request: () => new Promise<string>(resolve => { resolveRequest = resolve; }),
    }), [], 'asyncApi');
    try {
      const execution = f.runtime.execute(f.pid, `
        globalThis.received = [];
        function onWindowEvent(e) { received.push(e.kind); }
        function onEvent(name, value) { received.push(value); }
        function onMessage(message) { received.push(message.payload); }
        OS.subscribe('example');
        OS.asyncApi.request().then(value => received.push(value));
      `);
      expect(execution).toMatchObject({ success: true });
      expect(f.manager.suspend('system', f.pid).success).toBe(true);
      expect(f.runtime.dispatchUiEvent('instance', { kind: 'ui' }).success).toBe(true);
      expect(f.bus.emit('system', 'example', 'event').success).toBe(true);
      expect(f.runtime.deliverMessage({ fromPid: 2, toPid: f.pid, type: 'ipc', channel: 'test', payload: 'ipc', timestamp: 0 }).success).toBe(true);
      resolveRequest('promise');
      await Promise.resolve();
      expect(f.manager.resume('system', f.pid).success).toBe(true);
      expect(f.runtime.execute(f.pid, 'received').data).toEqual(['promise', 'ui', 'event', 'ipc']);
    } finally {
      f.runtime.destroyAll();
    }
  });

  it('reports unsupported runtimes without changing process status', () => {
    const f = fixture();
    f.registry.register('experimental', {} as ServiceMap['runtime']);
    f.registry.bindProcess(f.pid, 'instance', 'experimental');
    expect(f.manager.suspend('system', f.pid)).toEqual({ success: false, error: 'SuspendUnsupported' });
    expect(f.manager.get(f.pid)?.status).toBe('running');
  });

  it('rejects suspension while the target guest is executing', () => {
    const f = fixture();
    f.registry.registerApi('control', () => ({
      suspend: () => f.manager.suspend('system', f.pid),
    }), [], 'control');
    try {
      expect(f.runtime.execute(f.pid, 'OS.control.suspend()').data)
        .toEqual({ success: false, error: 'ProcessBusy' });
      expect(f.manager.get(f.pid)?.status).toBe('running');
    } finally {
      f.runtime.destroyAll();
    }
  });

  it('bounds queued UI callbacks and reports overflow', () => {
    const f = fixture();
    try {
      expect(f.runtime.execute(f.pid, 'globalThis.count = 0; function onWindowEvent() { count++; }').success).toBe(true);
      expect(f.manager.suspend('system', f.pid).success).toBe(true);
      for (let i = 0; i < 256; i++) expect(f.runtime.dispatchUiEvent('instance', {}).success).toBe(true);
      expect(f.runtime.dispatchUiEvent('instance', {})).toEqual({ success: false, error: 'InboxFull' });
      expect(f.manager.resume('system', f.pid).success).toBe(true);
      expect(f.runtime.execute(f.pid, 'count').data).toBe(256);
    } finally {
      f.runtime.destroyAll();
    }
  });

  it('disposes deferred results when a suspended process is terminated', async () => {
    vi.stubGlobal('window', globalThis);
    const f = fixture();
    let resolveRequest!: (value: string) => void;
    f.registry.registerApi('asyncApi', () => ({
      request: () => new Promise<string>(resolve => { resolveRequest = resolve; }),
    }), [], 'asyncApi');
    expect(f.runtime.execute(f.pid, 'OS.asyncApi.request().then(() => {})').success).toBe(true);
    expect(f.manager.suspend('system', f.pid).success).toBe(true);
    resolveRequest('done');
    await Promise.resolve();
    f.runtime.destroyProcessRuntime(f.pid);
    expect(f.manager.terminate('system', f.pid).success).toBe(true);
    expect(f.runtime.getMemoryUsage().activeProcesses).toBe(0);
  });

  it('does not implicitly suspend child processes', () => {
    const f = fixture();
    try {
      expect(f.runtime.execute(f.pid, 'globalThis.ready = true').success).toBe(true);
      const child = f.manager.launch('system', 'test', { parentPid: f.pid });
      if (!child.success || child.data === undefined) throw new Error('child launch failed');
      f.registry.bindProcess(child.data, 'instance-2', 'quickjs');
      expect(f.runtime.execute(child.data, 'globalThis.ready = true').success).toBe(true);
      expect(f.manager.suspend('system', f.pid).success).toBe(true);
      expect(f.manager.get(child.data)?.status).toBe('running');
      expect(f.runtime.execute(child.data, 'ready').data).toBe(true);
    } finally {
      f.runtime.destroyAll();
    }
  });
});
