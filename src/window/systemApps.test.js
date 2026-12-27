// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { registerUiApi } from '../api/uiApi';
import { EventBus } from '../events/EventBus';
import { Kernel } from '../kernel/Kernel';
import { initializeQuickJS } from '../runtime/QuickJsInit';
import { RuntimeRegistry } from '../runtime/RuntimeRegistry';
import { ScriptRuntime } from '../runtime/ScriptRuntime';
import { WindowManager } from './WindowManager';

const source = (...parts) => readFileSync(resolve('public', 'apps', ...parts), 'utf8');

describe('migrated system applications', () => {
  let runtime;
  let manager;
  let host;
  const saved = new Map();
  const setHandler = vi.fn(() => ({ success: true }));
  const terminate = vi.fn(() => ({ success: true }));
  const resolveDialog = vi.fn(() => ({ success: true }));

  beforeAll(async () => { await initializeQuickJS(); });
  afterEach(() => {
    runtime?.destroyAll();
    manager?.destroy();
    host?.remove();
    saved.clear();
    vi.clearAllMocks();
  });

  function launch(name, withLibrary = true) {
    const kernel = new Kernel();
    const process = { pid: 1, appDefId: name, processAppId: name, type: 'Window', parentPid: null, status: 'running', children: new Set() };
    const registry = new RuntimeRegistry();
    host = document.createElement('div');
    document.body.appendChild(host);
    manager = new WindowManager(host, event => {
      const result = runtime.dispatchUiEvent(name, event);
      if (!result.success) throw new Error(JSON.stringify(result));
    });
    kernel.register('processManager', {
      get: pid => pid === 1 ? process : undefined,
      getByProcessAppId: id => id === name ? process : undefined,
      getAllProcesses: () => [process],
    });
    kernel.register('permissions', { has: () => true, hasAnyUnder: () => true });
    kernel.register('eventBus', new EventBus(kernel));
    kernel.register('runtimeRegistry', registry);
    kernel.register('appManager', { get: () => ({ name: 'Test' }) });
    kernel.register('windowManager', manager);
    kernel.set('iconMap', new Map());
    registerUiApi(kernel);
    registry.registerApi('env', () => ({ loadLibrary: () => ({ success: true }) }), [], 'env');
    registry.registerApi('settings', () => ({
      loadSavedTheme: () => ({ success: false }),
      getNotificationSettings: () => ({ success: false }),
      sysinfo: () => ({ success: true, data: {} }),
      getApps: () => ({ success: true, data: [{ appId: 'editor', name: 'Editor', runtimeType: 'Window' }] }),
    }), [], 'settings');
    registry.registerApi('registry', () => ({
      getAllFileTypeHandlers: () => ({ success: true, data: [] }),
      setFileTypeHandler: setHandler,
    }), [], 'registry');
    registry.registerApi('notification', () => ({ notify: () => ({ success: true }) }), [], 'notification');
    registry.registerApi('storage', () => ({
      readFile: key => saved.has(key) ? { success: true, data: { data: saved.get(key) } } : { success: false },
      writeFile: (key, value) => { saved.set(key, value); return { success: true }; },
      getStorageTiers: () => ({ success: false }),
      storageUsage: () => ({ success: false }),
      listAllFiles: () => ({ success: true, data: [] }),
    }), [], 'storage');
    registry.registerApi('system', () => ({ terminateProcess: terminate }), [], 'system');
    registry.registerApi('dialog', () => ({
      bind: () => ({ success: true }), resolve: resolveDialog, cancel: () => ({ success: true }),
    }), [], 'dialog');
    runtime = new ScriptRuntime(kernel);
    if (withLibrary) expect(runtime.execute(1, source('stdlib', 'ui.js'))).toMatchObject({ success: true });
    const result = runtime.execute(1, source('system', name + '.js'));
    expect(result, JSON.stringify(result)).toMatchObject({ success: true });
  }

  it('navigates settings and submits a native input and select', () => {
    launch('settings');
    const layout = host.querySelector('.settings-container > .settings-layout');
    expect(layout.querySelector('.settings-sidebar [data-control-id="nav-defaults"]')).not.toBeNull();
    expect(layout.querySelector('.settings-content')).not.toBeNull();
    host.querySelector('[data-control-id="nav-defaults"]').click();
    const input = host.querySelector('sl-input');
    const select = host.querySelector('sl-select');
    expect(input).not.toBeNull();
    expect(select.querySelector('sl-option').textContent).toBe('Editor');
    input.value = '.md';
    input.dispatchEvent(new CustomEvent('sl-input'));
    select.value = 'editor';
    select.dispatchEvent(new CustomEvent('sl-change'));
    [...host.querySelectorAll('sl-button')].find(button => button.textContent === '新增').click();
    expect(setHandler).toHaveBeenCalledWith('.md', 'editor');
  });

  it('switches task manager tabs and selects and terminates a process', () => {
    launch('task-manager', false);
    host.querySelector('[data-control-id="select-1"]').click();
    host.querySelector('[data-control-id="action-terminate"]').click();
    expect(terminate).toHaveBeenCalledWith(1);
    host.querySelector('[data-control-id="tab-storage"]').click();
    expect(host.querySelector('[data-control-id="tab-storage"]').localName).toBe('sl-button');
  });

  it('reflects and updates the remote manager checkbox', () => {
    saved.set('sys:remote-app-settings', { allowCrossOrigin: true });
    launch('remote-app-manager');
    const checkbox = host.querySelector('sl-checkbox');
    expect(checkbox.hasAttribute('checked')).toBe(true);
    checkbox.checked = false;
    checkbox.dispatchEvent(new CustomEvent('sl-change'));
    expect(saved.get('sys:remote-app-settings')).toEqual({ allowCrossOrigin: false });
  });

  it('creates a file through native input and textarea controls', () => {
    launch('file-manager');
    const click = text => [...host.querySelectorAll('sl-button')].find(button => button.textContent === text).click();
    click('USER');
    click('+ 檔案');
    const input = host.querySelector('sl-input');
    const textarea = host.querySelector('sl-textarea');
    input.value = 'note.txt';
    input.dispatchEvent(new CustomEvent('sl-input'));
    textarea.value = 'Hello';
    textarea.dispatchEvent(new CustomEvent('sl-input'));
    click('建立檔案');
    expect(saved.get('user:note.txt')).toBe('Hello');
  });

  it('returns the selected save path from the native file picker', () => {
    launch('file-picker');
    expect(runtime.execute(1, "onFileOpen({dialogId:'d',mode:'save'})").success).toBe(true);
    const input = host.querySelector('sl-input');
    input.value = 'note.txt';
    input.dispatchEvent(new CustomEvent('sl-input'));
    [...host.querySelectorAll('sl-button')].find(button => button.textContent === '💾 儲存').click();
    expect(resolveDialog).toHaveBeenCalledWith('d', { path: 'note.txt', tier: 'user', filename: 'note.txt' });
  });
});
