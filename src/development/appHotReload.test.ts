// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Kernel, type ServiceMap } from '../kernel/Kernel';
import { installAppHotReload } from './appHotReload';

afterEach(() => {
  delete window.__sentryosDevReload;
  vi.unstubAllGlobals();
});

describe('development app hot reload', () => {
  it('does not terminate a process that has children', async () => {
    const kernel = new Kernel();
    const process = { pid: 1, processAppId: 'running', type: 'Window', status: 'running', parentPid: null, children: new Set([2]) };
    const terminateApplication = vi.fn();
    kernel.set('catalogApps', [{
      appId: 'app', name: 'App', version: '1', permissions: [], packageName: 'test',
      entryPath: '/apps/test', mainPath: '/apps/test/main.js', manifestUrl: '/apps/test/manifest.json',
      developmentManifestSnapshot: '{}', runtimeType: 'Window', autoStart: false, hidden: false,
    }]);
    kernel.set('userAppId', 'user');
    kernel.register('permissions', { has: () => true } as unknown as ServiceMap['permissions']);
    kernel.register('processManager', { getByApp: () => [process] } as unknown as ServiceMap['processManager']);
    kernel.register('applicationLauncher', { terminateApplication } as unknown as ServiceMap['applicationLauncher']);
    const response = new Response('{}');
    Object.defineProperty(response, 'url', { value: new URL('/apps/test/manifest.json', location.href).href });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    installAppHotReload(kernel);
    expect(await window.__sentryosDevReload!('app')).toEqual({ success: false, error: 'ProcessHasFamily' });
    expect(terminateApplication).not.toHaveBeenCalled();
    process.children.clear();
    process.status = 'suspended';
    const retry = new Response('{}');
    Object.defineProperty(retry, 'url', { value: new URL('/apps/test/manifest.json', location.href).href });
    vi.mocked(fetch).mockResolvedValueOnce(retry);
    expect(await window.__sentryosDevReload!('app')).toEqual({ success: false, error: 'ProcessNotRunning' });
    expect(terminateApplication).not.toHaveBeenCalled();
  });
});
