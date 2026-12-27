import { describe, expect, it, vi } from 'vitest';
import { EnvironmentManager } from '../environment/EnvironmentManager';
import { Kernel, type ServiceMap } from '../kernel/Kernel';
import { Permissions } from '../kernel/constants';
import { RuntimeRegistry } from '../runtime/RuntimeRegistry';
import type { ConsoleWindowController } from '../window/types';
import { KernelConsole } from './KernelConsole';

describe('kernel console library loading', () => {
  it('uses the shared library policy and the user permission principal', () => {
    const kernel = new Kernel();
    const registry = new RuntimeRegistry();
    const environment = new EnvironmentManager();
    const evaluateInContext = vi.fn(() => ({ success: true }));
    const hasPermission = vi.fn((_appId: string, _permission: string) => true);
    registry.register('quickjs', { evaluateInContext } as unknown as ServiceMap['runtime']);
    registry.bindProcess(1, 'console-process', 'quickjs');
    environment.registerLibrary('valid', 'export function add(a, b) { return a + b; }');
    environment.registerLibrary('unsupported', 'export default 1;');

    kernel.set('userAppId', 'user');
    kernel.set('catalogApps', []);
    kernel.register('runtimeRegistry', registry);
    kernel.register('environmentManager', environment);
    kernel.register('permissions', { has: hasPermission } as unknown as ServiceMap['permissions']);

    const controller = {
      appendLine: vi.fn(),
      appendText: vi.fn(),
      clear: vi.fn(),
    } as unknown as ConsoleWindowController;
    const console = new KernelConsole(kernel);
    const sessionId = console.openSession('console-process', 1, controller);

    console.handleInput(sessionId, 'load valid');
    console.handleInput(sessionId, 'load unsupported');

    expect(hasPermission).toHaveBeenCalledWith('user', Permissions.ENV_LOAD_LIBRARY);
    expect(evaluateInContext).toHaveBeenCalledTimes(1);
    expect(evaluateInContext).toHaveBeenCalledWith(1, 'function add(a, b) { return a + b; }');
    expect(controller.appendLine).toHaveBeenCalledWith('console.libLoadedvalid');
    expect(controller.appendLine).toHaveBeenCalledWith('console.libFailedUnsupportedModuleSyntax');
  });

  it('does not dispatch a library command when the user lacks library-load permission', () => {
    const kernel = new Kernel();
    const registry = new RuntimeRegistry();
    const environment = new EnvironmentManager();
    const evaluateInContext = vi.fn(() => ({ success: true }));
    const execute = vi.fn(() => ({ success: true, data: '' }));
    const hasPermission = vi.fn(() => false);
    registry.register('quickjs', { evaluateInContext } as unknown as ServiceMap['runtime']);
    registry.bindProcess(1, 'console-process', 'quickjs');
    environment.registerLibrary('commands', 'globalThis.__commands = {};');
    environment.registerCommand('run', { libraryId: 'commands', description: '' });

    kernel.set('userAppId', 'user');
    kernel.set('catalogApps', []);
    kernel.register('runtimeRegistry', registry);
    kernel.register('runtime', { execute } as unknown as ServiceMap['runtime']);
    kernel.register('environmentManager', environment);
    kernel.register('permissions', { has: hasPermission } as unknown as ServiceMap['permissions']);

    const controller = {
      appendLine: vi.fn(),
      appendText: vi.fn(),
      clear: vi.fn(),
    } as unknown as ConsoleWindowController;
    const console = new KernelConsole(kernel);
    const sessionId = console.openSession('console-process', 1, controller);
    console.handleInput(sessionId, 'run');

    expect(hasPermission).toHaveBeenCalledWith('user', Permissions.ENV_LOAD_LIBRARY);
    expect(evaluateInContext).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(controller.appendLine).toHaveBeenCalledWith(
      expect.stringContaining('console.permissionDenied' + Permissions.ENV_LOAD_LIBRARY),
    );
  });
});
