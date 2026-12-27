// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import plugin from '../../apps/sentryos-workbench/plugin/workbench.js';

function fixture(config) {
  const controller = new AbortController();
  const process = { pid: 1, status: 'running', appDefId: 'sentryos-studio-editor', stopSignal: controller.signal };
  const unregisterGuard = vi.fn();
  const windows = {
    registerCloseGuard: vi.fn(() => ({ success: true, data: unregisterGuard })),
    maximizeWindow: vi.fn(() => ({ success: true })),
  };
  const processes = { getByProcessAppId: vi.fn(() => process) };
  const readFile = vi.fn();
  const registry = { getHostApiEntries: () => new Map([['storageApi', { factory: () => ({ readFile }) }]]) };
  const listeners = new Set();
  const fileSystem = { onDidChange: listener => { listeners.add(listener); return () => listeners.delete(listener); } };
  let renderer;
  let builder;
  const context = {
    resolve: name => name === 'processManager' ? processes : name === 'runtimeRegistry' ? registry
      : name === 'fileSystem' ? fileSystem : windows,
    registerUiComponent: (_type, value, build) => { renderer = value; builder = build; },
  };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => config }));
  return { context, controller, process, windows, unregisterGuard, readFile, listeners,
    getRenderer: () => renderer, getBuilder: () => builder };
}

describe('optional workbench plugin', () => {
  afterEach(() => {
    plugin.teardown();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('requires explicit enablement, framing protection and a separate trusted URL', async () => {
    for (const config of [
      { enabled: false, hostFramingProtectionConfirmed: true, url: 'https://workbench.example/' },
      { enabled: true, url: 'https://workbench.example/' },
      { enabled: true, hostFramingProtectionConfirmed: true, url: location.origin + '/' },
      { enabled: true, hostFramingProtectionConfirmed: true, url: 'http://remote.example/' },
      { enabled: true, hostFramingProtectionConfirmed: true, url: 'https://workbench.example/?token=secret' },
    ]) {
      const { context } = fixture(config);
      await expect(plugin.setup(context)).rejects.toThrow();
    }
  });

  it('restricts rendering to Studio and cleans up the frame and close guard on process exit', async () => {
    const f = fixture({ enabled: true, hostFramingProtectionConfirmed: true, url: 'https://workbench.example/' });
    await plugin.setup(f.context);
    const renderer = f.getRenderer();
    const renderContext = { processAppId: 'p1', windowId: 'w1', registerNode: vi.fn() };
    f.process.appDefId = 'other';
    expect(() => renderer.render({ id: 'editor' }, renderContext)).toThrow('only to the running Studio editor');
    f.process.appDefId = 'sentryos-studio-editor';
    const iframe = renderer.render({ id: 'editor' }, renderContext);
    expect(iframe.src).toBe('https://workbench.example/');
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-downloads');
    iframe.removeAttribute('src');
    Object.defineProperty(iframe, 'src', { value: '', writable: true });
    iframe.srcdoc = '';
    document.body.appendChild(iframe);
    expect(f.windows.registerCloseGuard).toHaveBeenCalledWith('p1', 'w1', expect.any(Function));
    f.controller.abort();
    expect(iframe.isConnected).toBe(false);
    expect(f.unregisterGuard).toHaveBeenCalledOnce();
  });

  it('releases its close guard when the workbench window is removed', async () => {
    const f = fixture({ enabled: true, hostFramingProtectionConfirmed: true, url: 'http://127.0.0.1:3000/' });
    await plugin.setup(f.context);
    const iframe = f.getRenderer().render({}, { processAppId: 'p1', windowId: 'w1', registerNode: vi.fn() });
    iframe.removeAttribute('src');
    Object.defineProperty(iframe, 'src', { value: '', writable: true });
    iframe.srcdoc = '';
    document.body.appendChild(iframe);
    await Promise.resolve();
    iframe.remove();
    await vi.waitFor(() => expect(f.unregisterGuard).toHaveBeenCalledOnce());
  });

  it('shares only a confirmed snapshot with the selected frame and origin', async () => {
    const f = fixture({ enabled: true, hostFramingProtectionConfirmed: true, url: 'https://workbench.example/' });
    await plugin.setup(f.context);
    const project = {
      format: 'sentryos-studio-project', version: 2, id: 'my-app',
      files: { 'manifest.json': '{}', 'src/main.js': 'hello' }, privateMetadata: 'not shared',
    };
    vi.stubGlobal('confirm', vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true));
    expect(() => f.getBuilder()({ ...project, files: { 'manifest.json': '{}', '../escape': 'x' } }))
      .toThrow('Invalid Studio project files');
    expect(() => f.getBuilder()({ ...project, version: 3, directories: ['src/main.js/child'] }))
      .toThrow('Invalid Studio project directories');
    expect(window.confirm).not.toHaveBeenCalled();
    expect(f.getBuilder()(project).cancelled).toBe(true);
    const node = f.getBuilder()(project);
    expect(node).not.toHaveProperty('project');
    const renderer = f.getRenderer();
    expect(() => renderer.render({ shareToken: 'forged' }, { processAppId: 'p1', windowId: 'w1' })).toThrow();
    const frame = renderer.render(node, { processAppId: 'p1', windowId: 'w1', registerNode: vi.fn() });
    frame.removeAttribute('src');
    Object.defineProperty(frame, 'src', { value: '', writable: true });
    frame.srcdoc = '';
    const child = { postMessage: vi.fn() };
    Object.defineProperty(frame, 'contentWindow', { value: child });
    document.body.appendChild(frame);
    const send = child.postMessage;
    const ready = { type: 'sentryos-workbench-project-v1', action: 'ready' };
    window.dispatchEvent(new MessageEvent('message', { source: child, origin: 'https://attacker.example', data: ready }));
    window.dispatchEvent(new MessageEvent('message', { source: window, origin: 'https://workbench.example', data: ready }));
    expect(send).not.toHaveBeenCalled();
    expect(f.readFile).not.toHaveBeenCalled();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    f.readFile.mockReturnValueOnce({ success: false, error: 'PermissionDenied' });
    window.dispatchEvent(new MessageEvent('message', { source: child, origin: 'https://workbench.example', data: ready }));
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'error' }), 'https://workbench.example');
    expect(send.mock.calls[0][0]).not.toHaveProperty('project');
    f.readFile.mockReturnValueOnce({ success: true, data: { data: { ...project, files: { ...project.files, 'src/main.js': 'changed' } } } });
    window.dispatchEvent(new MessageEvent('message', { source: child, origin: 'https://workbench.example', data: ready }));
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'error' }), 'https://workbench.example');
    f.readFile.mockReturnValue({ success: true, data: { data: project } });
    window.dispatchEvent(new MessageEvent('message', { source: child, origin: 'https://workbench.example', data: ready }));
    expect(send).toHaveBeenCalledTimes(3);
    expect(f.readFile).toHaveBeenCalledWith('user:sentryos-studio/projects/my-app.json');
    expect(send).toHaveBeenCalledWith({
      type: ready.type, action: 'snapshot', project: { id: project.id, files: project.files },
    }, 'https://workbench.example');
    const changed = { tier: 'user', key: 'sentryos-studio/projects/my-app.json', action: 'write' };
    for (const listener of f.listeners) listener({ ...changed, key: 'other' });
    for (const listener of f.listeners) listener(changed);
    expect(send).toHaveBeenCalledTimes(3);
    f.readFile.mockReturnValue({ success: true, data: { data: {
      ...project, files: { ...project.files, 'src/main.js': 'changed' },
    } } });
    for (const listener of f.listeners) listener(changed);
    expect(send).toHaveBeenLastCalledWith({ type: ready.type, action: 'changed', reason: 'local' }, 'https://workbench.example');
    for (const listener of f.listeners) listener(changed);
    expect(send).toHaveBeenCalledTimes(4);
    expect(() => renderer.render(node, { processAppId: 'p1', windowId: 'w1' })).toThrow('already used');
    f.controller.abort();
    window.dispatchEvent(new MessageEvent('message', { source: child, origin: 'https://workbench.example', data: ready }));
    expect(f.listeners.size).toBe(0);
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('warns about external changes without resending the project', async () => {
    const f = fixture({ enabled: true, hostFramingProtectionConfirmed: true, url: 'https://workbench.example/' });
    await plugin.setup(f.context);
    const project = { format: 'sentryos-studio-project', version: 2, id: 'my-app', files: { 'manifest.json': '{}' } };
    f.readFile.mockReturnValue({ success: true, data: { data: project } });
    vi.stubGlobal('confirm', vi.fn(() => true));
    const node = f.getBuilder()(project);
    const frame = f.getRenderer().render(node, { processAppId: 'p1', windowId: 'w1', registerNode: vi.fn() });
    frame.removeAttribute('src');
    Object.defineProperty(frame, 'src', { value: '', writable: true });
    frame.srcdoc = '';
    const child = { postMessage: vi.fn() };
    Object.defineProperty(frame, 'contentWindow', { value: child });
    document.body.appendChild(frame);
    window.dispatchEvent(new MessageEvent('message', {
      source: child, origin: 'https://workbench.example',
      data: { type: 'sentryos-workbench-project-v1', action: 'ready' },
    }));
    for (const listener of f.listeners) listener({
      tier: 'user', key: 'sentryos-studio/projects/my-app.json', action: 'external',
    });
    expect(child.postMessage).toHaveBeenLastCalledWith({
      type: 'sentryos-workbench-project-v1', action: 'changed', reason: 'external',
    }, 'https://workbench.example');
    expect(f.readFile).toHaveBeenCalledOnce();
  });

  it('refuses to share if an external change arrives before the workbench is ready', async () => {
    const f = fixture({ enabled: true, hostFramingProtectionConfirmed: true, url: 'https://workbench.example/' });
    await plugin.setup(f.context);
    const project = { format: 'sentryos-studio-project', version: 2, id: 'my-app', files: { 'manifest.json': '{}' } };
    vi.stubGlobal('confirm', vi.fn(() => true));
    const frame = f.getRenderer().render(f.getBuilder()(project), {
      processAppId: 'p1', windowId: 'w1', registerNode: vi.fn(),
    });
    frame.removeAttribute('src');
    Object.defineProperty(frame, 'src', { value: '', writable: true });
    frame.srcdoc = '';
    const child = { postMessage: vi.fn() };
    Object.defineProperty(frame, 'contentWindow', { value: child });
    document.body.appendChild(frame);
    for (const listener of f.listeners) listener({ tier: 'user', key: null, action: 'external' });
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    window.dispatchEvent(new MessageEvent('message', {
      source: child, origin: 'https://workbench.example',
      data: { type: 'sentryos-workbench-project-v1', action: 'ready' },
    }));
    expect(child.postMessage).toHaveBeenCalledExactlyOnceWith({
      type: 'sentryos-workbench-project-v1', action: 'error',
      error: expect.stringContaining('not synchronized'),
    }, 'https://workbench.example');
    expect(f.readFile).not.toHaveBeenCalled();
    report.mockRestore();
  });

  it('compares older stored projects after upgrading them in memory', async () => {
    const f = fixture({ enabled: true, hostFramingProtectionConfirmed: true, url: 'https://workbench.example/' });
    await plugin.setup(f.context);
    const project = {
      format: 'sentryos-studio-project', version: 2, id: 'legacy',
      files: { 'manifest.json': '{}', 'main.js': 'legacy source' },
    };
    f.readFile.mockReturnValue({ success: true, data: { data: {
      format: project.format, version: 1, id: project.id, manifestText: '{}', source: 'legacy source',
    } } });
    vi.stubGlobal('confirm', vi.fn(() => true));
    const node = f.getBuilder()(project);
    const frame = f.getRenderer().render(node, { processAppId: 'p1', windowId: 'w1', registerNode: vi.fn() });
    frame.removeAttribute('src');
    Object.defineProperty(frame, 'src', { value: '', writable: true });
    frame.srcdoc = '';
    const child = { postMessage: vi.fn() };
    Object.defineProperty(frame, 'contentWindow', { value: child });
    document.body.appendChild(frame);
    window.dispatchEvent(new MessageEvent('message', {
      source: child, origin: 'https://workbench.example',
      data: { type: 'sentryos-workbench-project-v1', action: 'ready' },
    }));
    expect(child.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'snapshot', project: { id: project.id, files: project.files } }),
      'https://workbench.example',
    );
  });
});
