// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { registerUiApi } from '../api/uiApi';
import { EventBus } from '../events/EventBus';
import { Kernel } from '../kernel/Kernel';
import { initializeQuickJS } from '../runtime/QuickJsInit';
import { RuntimeRegistry } from '../runtime/RuntimeRegistry';
import { ScriptRuntime } from '../runtime/ScriptRuntime';
import { WindowManager } from './WindowManager';

describe('native UI guest integration', () => {
  it('runs the bundled example in QuickJS and dispatches native events', async () => {
    await initializeQuickJS();
    const kernel = new Kernel();
    const process = {
      pid: 1, appDefId: 'native-ui-demo', processAppId: 'demo', type: 'Window',
      parentPid: null, status: 'running', children: new Set(),
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    let runtime;
    const manager = new WindowManager(host, event => {
      const result = runtime.dispatchUiEvent('demo', event);
      if (!result.success) throw new Error(JSON.stringify(result));
    });
    kernel.register('processManager', {
      get: pid => pid === 1 ? process : undefined,
      getByProcessAppId: id => id === 'demo' ? process : undefined,
    });
    kernel.register('permissions', { has: () => true, hasAnyUnder: () => true });
    kernel.register('eventBus', new EventBus(kernel));
    kernel.register('runtimeRegistry', new RuntimeRegistry());
    kernel.register('appManager', { get: () => ({ name: 'Native UI demo' }) });
    kernel.register('windowManager', manager);
    kernel.set('iconMap', new Map());
    registerUiApi(kernel);
    runtime = new ScriptRuntime(kernel);
    try {
      const code = readFileSync(resolve('public', 'apps', 'developer-tools', 'native-ui-demo.js'), 'utf8');
      expect(runtime.execute(1, code)).toMatchObject({ success: true });
      host.querySelector('sl-button').click();
      expect(host.querySelector('[data-control-id="count"]').textContent).toBe('1');
      const input = host.querySelector('sl-input');
      input.value = 'Hello';
      input.dispatchEvent(new CustomEvent('sl-input'));
      expect(host.querySelector('[data-control-id="preview"]').textContent).toBe('Hello');
    } finally {
      runtime.destroyAll();
      manager.destroy();
      host.remove();
    }
  });
});
