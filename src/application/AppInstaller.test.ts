// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Kernel, type ServiceMap } from '../kernel/Kernel';
import { WebFileSystemAdapter } from '../storage/FileSystem';
import { AppInstaller } from './AppInstaller';

describe('application installation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it('does not report a successful install when persistence fails', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: vi.fn().mockImplementationOnce(() => { throw new Error('quota'); }),
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const kernel = new Kernel();
      kernel.set('systemAppId', 'system');
      kernel.set('userAppId', 'user');
      kernel.register('permissions', { has: () => true, can: () => true } as unknown as ServiceMap['permissions']);
      const fs = new WebFileSystemAdapter(kernel, { persistenceKey: 'install-test' });
      kernel.register('fileSystem', fs);
      const installer = new AppInstaller(kernel);
      const container = installer.createContainer();
      document.body.appendChild(container);
      const result = installer.requestInstall({ name: 'Example', permissions: [], manifestUrl: 'https://example.test/manifest.json' });
      container.querySelector<HTMLButtonElement>('.app-installer-btn-confirm')!.click();
      expect(await result).toEqual({ confirmed: false, error: 'PersistenceFailed' });
      expect(fs.read('system', 'sys', 'app.js').error).toBe('NotFound');
      expect(fs.flush().success).toBe(true);
    } finally {
      log.mockRestore();
    }
  });

  it('shows a permission name and identifier and closes a cancelled runtime review', async () => {
    const installer = new AppInstaller(new Kernel());
    const container = installer.createContainer();
    document.body.appendChild(container);
    const controller = new AbortController();
    const review = installer.requestPermissionReview({
      name: 'Example', permissions: ['clipboard.read'], manifestUrl: '/manifest.json',
    }, ['clipboard.read'], { runtime: true, signal: controller.signal });
    expect(container.querySelector('.app-installer-perms-list')?.textContent).toContain('讀取剪貼簿');
    expect(container.querySelector('.app-installer-perms-list')?.textContent).toContain('clipboard.read');
    controller.abort();
    expect(await review).toBe(false);
    expect(container.querySelector('.app-installer-backdrop')?.classList.contains('is-dismissed')).toBe(true);
  });
});
