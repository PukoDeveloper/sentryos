import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { LuaFactory } from 'wasmoon';
import { Kernel } from '../kernel/Kernel';
import { RuntimeRegistry } from './RuntimeRegistry';
import { registerDateApi } from '../api/dateApi';

describe('Lua standard libraries', () => {
  let engine;
  const initialized = vi.fn();
  let nextWindow = 0;
  const javascript = { OS: {
    env: { getVariable: () => ({ success: true, data: 'en' }) },
    subscribe: () => ({ success: true }),
    ui: { createWindow: () => ({ success: true, data: 'window-1' }) },
  } };
  beforeAll(async () => {
    engine = await new LuaFactory().createEngine();
    const kernel = new Kernel();
    const registry = new RuntimeRegistry();
    kernel.register('runtimeRegistry', registry);
    registerDateApi(kernel);
    const date = registry.getHostApiEntries().get('dateApi').factory({
      pid: 1, process: { pid: 1, processAppId: 'p1', appDefId: 'app', type: 'Window', status: 'running', parentPid: null, children: new Set() },
    });
    const node = (...args) => ({ args });
    engine.global.set('OS', {
      date,
      array: () => [],
      text: { upper: value => value.toUpperCase(), lower: value => value.toLowerCase() },
      env: { getVariable: () => ({ success: true, data: 'en' }) },
      subscribe: () => ({ success: true }),
      ui: {
        createWindow: () => ({ success: true, data: `window-${++nextWindow}` }),
        initialize: initialized,
        stack: node, panel: node, label: node, button: node, input: node, textarea: node,
      },
    });
    for (const name of ['math', 'string', 'datetime', 'i18n', 'ui']) {
      engine.doStringSync(readFileSync(new URL(`../../public/apps/stdlib/${name}.lua`, import.meta.url), 'utf8'));
      runInNewContext(readFileSync(new URL(`../../public/apps/stdlib/${name}.js`, import.meta.url), 'utf8'), javascript);
    }
  });
  afterAll(() => engine?.global.close());

  it('provides math and Unicode-aware string utilities', () => {
    expect(engine.doStringSync(`
      assert(MathUtils.factorial(5) == 120)
      assert(MathUtils.fibonacci(10) == 55)
      assert(MathUtils.isPrime(29) and not MathUtils.isPrime(30))
      assert(MathUtils.median({3, 1, 2}) == 2)
      assert(MathUtils.stdDev({2, 4}) == 1)
      assert(table.concat(MathUtils.range(3, 0, -1), ",") == "3.0,2.0,1.0")
      assert(StringUtils.slugify("Héllo Wörld!") == "hello-world")
      assert(StringUtils.capitalize("éclair") == "Éclair")
      assert(StringUtils.reverse("你好") == "好你")
      assert(StringUtils.template("Hi {{name}}", { name = "Lua" }) == "Hi Lua")
      assert(StringUtils.countOccurrences("aaaa", "aa") == 2)
      return true
    `)).toBe(true);
  });

  it('exports the same public functions as the JavaScript libraries', () => {
    for (const name of ['MathUtils', 'StringUtils', 'DateUtils', 'I18n', 'UI']) {
      engine.global.set('expectedFunctions', Object.keys(javascript[name]));
      expect(engine.doStringSync(`
        for i = 1, #expectedFunctions do
          local name = expectedFunctions[i]
          assert(type(_G["${name}"][name]) == "function", "${name} missing " .. name)
        end
        return true
      `)).toBe(true);
    }
  });

  it('matches JavaScript math and string results for representative inputs', () => {
    const cases = [
      ['MathUtils', 'factorial', [5]], ['MathUtils', 'fibonacci', [12]],
      ['MathUtils', 'isPrime', [91]], ['MathUtils', 'firstPrimes', [5]],
      ['MathUtils', 'gcd', [-54, 24]], ['MathUtils', 'lcm', [6, 8]],
      ['MathUtils', 'clamp', [12, 0, 10]], ['MathUtils', 'lerp', [2, 10, 0.25]],
      ['MathUtils', 'roundTo', [-1.25, 1]], ['MathUtils', 'range', [0, 3]],
      ['MathUtils', 'sum', [[1, 2, 3]]], ['MathUtils', 'average', [[1, 2, 3]]],
      ['MathUtils', 'median', [[9, 2, 4, 1]]], ['MathUtils', 'stdDev', [[2, 4]]],
      ['StringUtils', 'repeat', ['ab', 3]], ['StringUtils', 'padLeft', ['x', 3, '0']],
      ['StringUtils', 'padRight', ['x', 3, '0']], ['StringUtils', 'capitalize', ['hello']],
      ['StringUtils', 'capitalize', ['éclair']],
      ['StringUtils', 'titleCase', ['hello world']], ['StringUtils', 'camelCase', ['hello-world']],
      ['StringUtils', 'snakeCase', ['Hello World']], ['StringUtils', 'kebabCase', ['Hello World']],
      ['StringUtils', 'slugify', ['Héllo Wörld!']], ['StringUtils', 'reverse', ['hello']],
      ['StringUtils', 'truncate', ['testing', 5]], ['StringUtils', 'wordCount', ['one  two']],
      ['StringUtils', 'countOccurrences', ['banana', 'an']],
      ['DateUtils', 'formatDuration', [3661000]], ['DateUtils', 'diff', [5000, 1000, 'seconds']],
    ];
    for (const [module, name, args] of cases) {
      engine.global.set('testArgs', args);
      const actual = engine.doStringSync(`return ${module}["${name}"](table.unpack(testArgs, 1, #testArgs))`);
      const expected = javascript[module][name](...args);
      expect(actual, `${module}.${name}`).toEqual(expected);
    }
  });

  it('handles locale changes and plural fallback', () => {
    expect(engine.doStringSync(`
      I18n.register({ en = { apple = "{{count}} apple", apple_plural = "{{count}} apples" }, ["zh-TW"] = { hello = "你好" } })
      assert(I18n.tp("apple", 2) == "2 apples")
      assert(I18n.t("hello") == "你好")
      local seen
      I18n.onChange(function(event) seen = event.locale end)
      onEvent("language.changed", { locale = "zh-TW" })
      assert(seen == "zh-TW" and I18n.locale() == "zh-TW")
      return true
    `)).toBe(true);
  });

  it('provides portable date operations and reports invalid inputs', () => {
    expect(engine.doStringSync(`
      local date = DateUtils.parseISO("2024-01-15T10:30:00Z")
      assert(date == 1705314600000)
      assert(DateUtils.diff(DateUtils.add(date, 2, "hours"), date, "hours") == 2)
      assert(DateUtils.formatDuration(3661000) == "1h 1m 1s")
      assert(DateUtils.format(nil) == "Invalid Date")
      assert(OS.date.parseISO("not a date").error == "InvalidDate")
      assert(OS.date.add(date, 1, "invalid").error == "InvalidUnit")
      return true
    `)).toBe(true);
  });

  it('routes UI focus and click events to the owning window', () => {
    expect(engine.doStringSync(`
      local focus, clicks, other = 0, 0, 0
      local app = UI.createApp({
        render = function(state, self)
          return UI.column({
            UI.textarea({ id = "edit", app = self, onFocus = function() focus = focus + 1 end }),
            UI.button("Go", { id = "go", app = self, onClick = function() clicks = clicks + 1 end }),
          }, nil, nil, self)
        end,
      })
      local second = UI.createApp({
        render = function(state, self)
          return UI.button("Other", { id = "go", app = self, onClick = function() other = other + 1 end })
        end,
      })
      onWindowEvent({ windowId = "other", controlId = "edit", type = "focus" })
      onWindowEvent({ windowId = app.windowId, controlId = "edit", type = "focus" })
      onWindowEvent({ windowId = app.windowId, controlId = "go", type = "click" })
      onWindowEvent({ windowId = second.windowId, controlId = "go", type = "click" })
      assert(focus == 1 and clicks == 1 and other == 1)
      return true
    `)).toBe(true);
    expect(initialized).toHaveBeenCalledTimes(2);
    const tree = initialized.mock.calls[0][1];
    expect(Array.isArray(tree)).toBe(true);
    expect(tree[0].args[0][0].events).toEqual(['focus']);
    const empty = engine.doStringSync('return UI.spacer()');
    expect(empty.args[0]).toEqual([]);
  });
});
