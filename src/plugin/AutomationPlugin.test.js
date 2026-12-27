// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import plugin from '../../public/plugins/automation.js';

function createFixture({ canBlock = false } = {}) {
  let factory;
  const process = { processAppId: 'app-caller' };
  const app = { appId: 'example-app', runtimeType: 'Window' };
  const owner = { status: 'running', stopSignal: new AbortController().signal };
  const launcher = { launchApplication: vi.fn().mockResolvedValue({ success: true, pid: 7 }) };
  const permissions = { has: vi.fn(() => canBlock) };
  const context = {
    get: () => [app],
    resolve: name => name === 'permissions' ? permissions : name === 'processManager'
      ? { getByProcessAppId: () => owner } : launcher,
    registerApi: (_name, value) => { factory = value; },
    unregisterApi: vi.fn(),
  };
  return {
    api: () => factory({ process }),
    context,
    launcher,
    permissions,
    owner,
  };
}

describe('SentryOS automation plugin', () => {
  afterEach(async () => {
    await plugin.teardown({ unregisterApi: vi.fn() });
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it('runs allowed app launches and waits in order using the caller identity', async () => {
    const fixture = createFixture();
    await plugin.setup(fixture.context);

    await expect(fixture.api().run([
      { action: 'launch', appId: 'example-app' },
      { action: 'wait', ms: 0 },
    ])).resolves.toEqual({ success: true, completedSteps: 2 });
    expect(fixture.launcher.launchApplication).toHaveBeenCalledWith({
      app: expect.objectContaining({ appId: 'example-app' }),
      type: 'Window',
      callerAppId: 'app-caller',
    });
  });

  it('requires the separate block-input permission and offers an Escape cancel path', async () => {
    const denied = createFixture();
    await plugin.setup(denied.context);
    await expect(denied.api().run([{ action: 'wait', ms: 0 }], { blockUser: true }))
      .resolves.toMatchObject({ success: false, error: 'PermissionDenied' });
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();

    const allowed = createFixture({ canBlock: true });
    await plugin.setup(allowed.context);
    const pending = allowed.api().run([{ action: 'wait', ms: 5000 }], { blockUser: true });
    expect(document.querySelector('[aria-modal="true"]')).not.toBeNull();
    const blockedKey = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
    document.dispatchEvent(blockedKey);
    expect(blockedKey.defaultPrevented).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await expect(pending).resolves.toMatchObject({ success: false, error: 'Cancelled' });
    expect(document.querySelector('[aria-modal="true"]')).toBeNull();
  });

  it('does not continue when the authorized launcher rejects an app launch', async () => {
    const fixture = createFixture();
    fixture.launcher.launchApplication.mockResolvedValue({ success: false, error: 'PermissionDenied' });
    await plugin.setup(fixture.context);

    await expect(fixture.api().run([
      { action: 'launch', appId: 'example-app' },
      { action: 'wait', ms: 0 },
    ])).resolves.toEqual({ success: false, error: 'PermissionDenied', step: 0 });
  });

  it('rejects invalid or unbounded workflows before performing actions', async () => {
    const fixture = createFixture();
    await plugin.setup(fixture.context);

    await expect(fixture.api().run([{ action: 'eval', code: 'anything' }]))
      .resolves.toMatchObject({ success: false, error: 'UnsupportedAction' });
    await expect(fixture.api().run([{ action: 'wait', ms: 10_001 }]))
      .resolves.toMatchObject({ success: false, error: 'InvalidWait' });
    expect(fixture.launcher.launchApplication).not.toHaveBeenCalled();
  });

  it('stops the workflow when its owning process exits', async () => {
    const fixture = createFixture();
    await plugin.setup(fixture.context);
    const pending = fixture.api().run([{ action: 'wait', ms: 5000 }]);
    fixture.owner.stopSignal.dispatchEvent(new Event('abort'));

    await expect(pending).resolves.toMatchObject({ success: false, error: 'CallerStopped' });
  });
});
