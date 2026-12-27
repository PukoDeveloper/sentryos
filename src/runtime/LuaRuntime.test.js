import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AdapterRuntime } from './AdapterRuntime';
import { RuntimeRegistry } from './RuntimeRegistry';
import { EnvironmentManager } from '../environment/EnvironmentManager';
import { registerEnvApi } from '../api/envApi';
import { registerDateApi } from '../api/dateApi';
import { registerTextApi } from '../api/textApi';
import { uiComponentRegistry } from '../window/UiComponentRegistry';
import '../window/nativeComponents';

const pluginPath = resolve('public', 'plugins', 'lua-runtime.js');

describe.skipIf(!existsSync(pluginPath))('Lua runtime integration', () => {
  it('loads all built-in libraries through the real adapter and dispatches events', async () => {
    const saved = {
      process: globalThis.process, fetch: globalThis.fetch, window: globalThis.window,
      document: globalThis.document, location: globalThis.location,
    };
    const wasm = readFileSync(resolve('node_modules', 'wasmoon', 'dist', 'glue.wasm'));
    const proc = { pid: 1, processAppId: 'p1', appDefId: 'app', status: 'running', type: 'Window', parentPid: null, children: new Set() };
    const registry = new RuntimeRegistry();
    const environment = new EnvironmentManager();
    for (const [name, file] of [
      ['Math Utils', 'math'], ['String Utils', 'string'], ['DateTime', 'datetime'],
      ['i18n', 'i18n'], ['UI Utils', 'ui'],
    ]) {
      environment.registerLibrary(`stdlib/${name}`, readFileSync(resolve('public', 'apps', 'stdlib', `${file}.lua`), 'utf8'), 'lua');
    }
    let languageListener;
    let nativeTree;
    const services = {
      runtimeRegistry: registry,
      processManager: { get: pid => pid === 1 ? proc : undefined, getByProcessAppId: id => id === 'p1' ? proc : undefined },
      permissions: { has: () => true, hasAnyUnder: () => true },
      environmentManager: environment,
      eventBus: {
        on: (_app, _event, listener) => { languageListener = listener; return { success: true }; },
        off: () => ({ success: true }),
      },
    };
    const kernel = {
      resolve: key => services[key],
      get: key => key === 'catalogApps' ? [] : undefined,
      has: () => false,
    };
    registerEnvApi(kernel);
    registerDateApi(kernel);
    registerTextApi(kernel);
    registry.registerApi('test', () => ({ translations: () => ({ en: { greeting: 'hello' } }) }), [], 'test');
    registry.registerApi('ui', () => ({
      createWindow: () => ({ success: true, data: 'win' }),
      initialize: (_windowId, tree) => { nativeTree = tree; return { success: true }; },
      textarea: (_value, _placeholder, _rows, _style, id) => ({ id }),
      native: uiComponentRegistry.getApiBuilders().get('native'),
    }), [], 'ui');
    let runtime;
    let result;
    globalThis.window = globalThis;
    globalThis.document = { currentScript: null, baseURI: 'http://localhost/' };
    globalThis.location = { href: 'http://localhost/' };
    globalThis.fetch = async () => new Response(wasm, { headers: { 'Content-Type': 'application/wasm' } });
    globalThis.process = undefined;
    try {
      const plugin = (await import(/* @vite-ignore */ pathToFileURL(pluginPath).href)).default;
      await plugin.setup({
        resolve: key => services[key],
        createRuntime: adapter => new AdapterRuntime(kernel, adapter),
        registerRuntime: (_name, value) => { runtime = value; },
        log: () => {},
      });
      registry.register('lua', runtime);
      registry.bindProcess(1, 'p1', 'lua');
      const start = runtime.execute(1, `
        for _, name in ipairs({ "Math Utils", "String Utils", "DateTime", "i18n", "UI Utils" }) do
          local result = OS.env.loadLibrary("stdlib/" .. name)
          if not result.success then error(name .. ": " .. tostring(result.error) .. " " .. tostring(result.data)) end
        end
        I18n.register(OS.test.translations())
        local app = UI.createApp({ render = function(state, self)
          return UI.textarea({ id = "edit", app = self, onFocus = function() focused = true end })
        end })
        UI.useNativeComponents()
        OS.ui.initialize("win", { OS.ui.native("card", {
          id = "card", children = { OS.ui.native("button", {
            id = "button", text = "Save", attributes = { variant = "primary" }, events = { "click" }
          }), UI.input({ id = "native-input", value = "initial", onChange = function(value) nativeValue = value end }) }
        }) })
      `);
      if (!start.success) throw new Error(JSON.stringify(start));
      const event = runtime.dispatchUiEvent('p1', { windowId: 'win', controlId: 'edit', type: 'focus' });
      if (!event.success) throw new Error(JSON.stringify(event));
      const nativeEvent = runtime.dispatchUiEvent('p1', { windowId: 'win', controlId: 'native-input', type: 'sl-input', value: 'updated' });
      if (!nativeEvent.success) throw new Error(JSON.stringify(nativeEvent));
      languageListener({ locale: 'en' });
      result = runtime.evaluateInContext(1, `
        return MathUtils.factorial(5) .. "|" .. StringUtils.slugify("Héllo") .. "|" ..
          DateUtils.formatDuration(60000) .. "|" .. I18n.t("greeting") .. "|" .. tostring(focused) .. "|" .. tostring(nativeValue)
      `);
    } finally {
      runtime?.destroyAll();
      Object.assign(globalThis, saved);
    }
    expect(result).toEqual({ success: true, data: '120|hello|1m|hello|true|updated' });
    expect(nativeTree).toMatchObject([{
      type: 'native', component: 'card', id: 'card', children: [{
        type: 'native', component: 'button', id: 'button', text: 'Save',
        attributes: { variant: 'primary' }, events: ['click'],
      }, {
        type: 'native', component: 'input', id: 'native-input',
        compat: true, attributes: { value: 'initial' }, events: ['sl-input'],
      }],
    }]);
  });
});
