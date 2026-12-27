import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BaseRuntime } from './BaseRuntime';
import { RuntimeRegistry } from './RuntimeRegistry';

const pluginPath = resolve('public', 'plugins', 'riscv-runtime.js');

describe.skipIf(!existsSync(pluginPath))('RISC-V host API bridge', () => {
  it('yields and retrieves an asynchronous result from guest code', async () => {
    const plugin = (await import(/* @vite-ignore */ pathToFileURL(pluginPath).href)).default;
    const process = { pid: 1, processAppId: 'p1', appDefId: 'app', status: 'running', type: 'Console', parentPid: null, children: new Set() };
    const registry = new RuntimeRegistry();
    registry.registerApi('test', () => ({ request: () => Promise.resolve({ success: true, data: 'done' }) }), [], 'test');
    const services = {
      runtimeRegistry: registry,
      processManager: { get: pid => pid === 1 ? process : undefined },
      permissions: { has: () => true, hasAnyUnder: () => true },
      eventBus: { on: () => ({ success: true }), off: () => ({ success: true }) },
    };
    let runtime;
    await plugin.setup({
      BaseRuntime,
      log: () => undefined,
      has: () => false,
      resolve: key => services[key],
      registerRuntime: (_name, value) => { runtime = value; },
      registerApi: () => undefined,
    });
    const program = `
      .section .text
      la a0, name
      la a1, empty
      la a2, output
      li a3, 128
      li a7, 7
      ecall
      li a7, 10
      ecall
      la a0, poll
      la a1, request
      la a2, output
      li a3, 128
      li a7, 7
      ecall
      li a7, 0
      ecall
      .section .data
      name: .asciz "test.request"
      empty: .asciz "[]"
      poll: .asciz "__async.poll"
      request: .asciz "[1]"
      output: .space 128
    `;
    try {
      expect(runtime.execute(1, program).data.yielded).toBe(true);
      const state = runtime.getOrCreateState(1);
      expect(runtime.getApiSurface(process, state).subscribe('sample')).toEqual({ success: true });
      await vi.waitFor(() => expect(state.halted).toBe(true));
      expect(JSON.parse(runtime.readNullTerminatedString(state.memory, state.labels.get('output'))))
        .toEqual({ success: true, data: 'done' });
    } finally {
      runtime.destroyAll();
    }
  });
});
