import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../events/EventBus';
import { Kernel } from '../kernel/Kernel';
import { RuntimeRegistry } from './RuntimeRegistry';
import { initializeQuickJS } from './QuickJsInit';
import { ScriptRuntime } from './ScriptRuntime';

describe('isolated QuickJS execution budgets', () => {
  beforeAll(async () => {
    if (process.env.SENTRYOS_RUNTIME_ISOLATED === '1') await initializeQuickJS();
  });

  it.skipIf(process.env.SENTRYOS_RUNTIME_ISOLATED !== '1')('infinite guest callbacks', async () => {
    vi.stubGlobal('window', globalThis);
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const kernel = new Kernel();
    const proc = { pid: 1, appDefId: 'test', processAppId: 'test', type: 'Window', parentPid: null, status: 'running', children: new Set() };
    const registry = new RuntimeRegistry();
    registry.registerApi('asyncApi', () => ({ request: () => Promise.resolve('ok') }), [], 'asyncApi');
    kernel.set('catalogApps', []);
    kernel.register('processManager', { get: pid => pid === 1 ? proc : undefined });
    kernel.register('permissions', { has: () => true, hasAnyUnder: () => false });
    kernel.register('eventBus', new EventBus(kernel));
    kernel.register('runtimeRegistry', registry);
    const runtime = new ScriptRuntime(kernel, { executionTimeoutMs: 10 });
    try {
      expect(runtime.execute(1, 'setTimeout(() => { while (true) {} }, 0)', 1000).success).toBe(true);
      await vi.waitFor(() => expect(log).toHaveBeenCalledWith('[Runtime] QuickJS execution budget exceeded'));
      log.mockClear();
      expect(runtime.execute(1, 'OS.asyncApi.request().then(() => { while (true) {} })', 1000).success).toBe(true);
      await vi.waitFor(() => expect(log).toHaveBeenCalledWith('[Runtime] QuickJS execution budget exceeded'));
      expect(runtime.execute(1, '1 + 1', 1000)).toEqual({ success: true, data: 2 });
    } finally {
      runtime.destroyAll();
      log.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it.skipIf(process.env.SENTRYOS_RUNTIME_ISOLATED === '1')('interrupts infinite callbacks in a killable subprocess', async () => {
    const outcome = await new Promise((resolveExit, reject) => {
      const child = spawn(process.execPath, [
        resolve('node_modules', 'vitest', 'vitest.mjs'), 'run',
        resolve('src', 'runtime', 'ScriptRuntime.isolated.test.js'), '--pool=threads', '-t', 'infinite guest callbacks',
      ], { env: { ...process.env, SENTRYOS_RUNTIME_ISOLATED: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      const capture = chunk => { output = (output + chunk.toString()).slice(-16000); };
      child.stdout.on('data', capture);
      child.stderr.on('data', capture);
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error(`Isolated QuickJS test exceeded its deadline: ${output}`));
      }, 10000);
      child.once('error', error => { clearTimeout(timeout); reject(error); });
      child.once('close', code => { clearTimeout(timeout); resolveExit({ code, output }); });
    });
    expect(outcome.code, outcome.output).toBe(0);
    expect(stripVTControlCharacters(outcome.output)).toMatch(/Tests\s+1 passed/);
  }, 15000);
});
