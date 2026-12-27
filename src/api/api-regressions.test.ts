import { describe, expect, it, vi } from 'vitest';
import { EnvironmentManager } from '../environment/EnvironmentManager';
import { Kernel, type ServiceMap } from '../kernel/Kernel';
import { RuntimeRegistry } from '../runtime/RuntimeRegistry';
import type { HostApiFunction } from '../runtime/types';
import { registerConsoleApi } from './consoleApi';
import { registerEnvApi } from './envApi';

describe('host API regressions', () => {
  it('resolves a console controller when writing, not when the API is created', () => {
    const kernel = new Kernel();
    const registry = new RuntimeRegistry();
    const controllers = new Map();
    kernel.register('runtimeRegistry', registry);
    kernel.register('permissions', { has: () => true } as unknown as ServiceMap['permissions']);
    kernel.register('applicationLauncher', { getConsoleControllers: () => controllers } as unknown as ServiceMap['applicationLauncher']);
    registerConsoleApi(kernel);
    const api = registry.getHostApiEntries().get('consoleApi')!.factory({
      pid: 1, process: { pid: 1, processAppId: 'p1', appDefId: 'app', type: 'Console', status: 'running', parentPid: null, children: new Set() },
    });
    const write = api.writeLine as HostApiFunction;
    expect(write('before')).toEqual({ success: false, error: 'ConsoleNotAvailable' });
    const appendLine = vi.fn();
    controllers.set('p1', { appendLine });
    expect(write('after')).toEqual({ success: true, data: null });
    expect(appendLine).toHaveBeenCalledWith('after');
  });

  it('preserves named export declarations and selects library sources by engine', () => {
    const kernel = new Kernel();
    const registry = new RuntimeRegistry();
    const environment = new EnvironmentManager();
    const evaluateInContext = vi.fn(() => ({ success: true }));
    registry.register('quickjs', { evaluateInContext } as unknown as ServiceMap['runtime']);
    kernel.register('runtimeRegistry', registry);
    kernel.register('permissions', { has: () => true } as unknown as ServiceMap['permissions']);
    kernel.register('environmentManager', environment);
    kernel.set('catalogApps', []);
    registerEnvApi(kernel);
    environment.registerLibrary('math', 'export function add(a, b) { return a + b; }');
    environment.registerLibrary('math', 'return { value = 2 }', 'lua');
    const api = registry.getHostApiEntries().get('envApi')!.factory({
      pid: 1, process: { pid: 1, processAppId: 'p1', appDefId: 'app', type: 'Window', status: 'running', parentPid: null, children: new Set() },
    });
    const load = api.loadLibrary as HostApiFunction;
    expect(load('math')).toEqual({ success: true });
    expect(evaluateInContext).toHaveBeenCalledWith(1, 'function add(a, b) { return a + b; }');
    registry.bindProcess(1, 'p1', 'riscv');
    expect(load('math')).toEqual({ success: false, error: 'LibraryNotSupportedForRuntime' });
    expect(environment.getLibraryCode('math', 'lua')).toBe('return { value = 2 }');
    environment.registerLibrary('unsupported', 'export default 1;');
    registry.bindProcess(1, 'p1', 'quickjs');
    expect(load('unsupported')).toEqual({ success: false, error: 'UnsupportedModuleSyntax' });
    environment.registerLibrary('aliased', 'const local = 1; export { local as renamed };');
    expect(load('aliased')).toEqual({ success: false, error: 'UnsupportedModuleSyntax' });
    environment.registerLibrary('template', 'const text = `first\nexport function untouched() {}\n`;\nexport async function run() { return text; }');
    expect(load('template')).toEqual({ success: true });
    expect(evaluateInContext).toHaveBeenLastCalledWith(1, 'const text = `first\nexport function untouched() {}\n`;\nasync function run() { return text; }');
  });
});
