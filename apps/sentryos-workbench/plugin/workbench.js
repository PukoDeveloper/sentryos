const frames = new Set();
const pendingShares = new Map();
let active = false;
const messageType = 'sentryos-workbench-project-v1';

function projectSnapshot(project) {
  if (!project || ![2, 3].includes(project.version) || project.format !== 'sentryos-studio-project' ||
      typeof project.id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(project.id) ||
      !project.files || typeof project.files !== 'object' || Array.isArray(project.files)) {
    throw new Error('Invalid Studio project snapshot');
  }
  const paths = Object.keys(project.files);
  if (paths.length > 256 || !Object.prototype.hasOwnProperty.call(project.files, 'manifest.json') ||
      paths.some(path => path.length > 256 || path.includes('\\') ||
        path.split('/').some(part => !part || part === '.' || part === '..' ||
          /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) ||
        typeof project.files[path] !== 'string') ||
      paths.some((path, i) => paths.some((other, j) => i !== j &&
        (path.toLowerCase() === other.toLowerCase() || other.toLowerCase().startsWith(path.toLowerCase() + '/'))))) {
    throw new Error('Invalid Studio project files');
  }
  if (project.version === 3 && (!Array.isArray(project.directories) || project.directories.length > 256 ||
      project.directories.some(directory => typeof directory !== 'string' || directory.length > 256 || directory.includes('\\') ||
        directory.split('/').some(part => !part || part === '.' || part === '..' ||
          /[<>:"|?*\x00-\x1f]/.test(part) || /[. ]$/.test(part) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) ||
      project.directories.some((directory, i) => {
        const lower = directory.toLowerCase();
        return project.directories.some((other, j) => i !== j && other.toLowerCase() === lower) ||
          paths.some(path => lower === path.toLowerCase() || lower.startsWith(path.toLowerCase() + '/'));
      }))) {
    throw new Error('Invalid Studio project directories');
  }
  const snapshot = { id: project.id, files: project.files,
    ...(project.version === 3 ? { directories: project.directories } : {}) };
  if (new TextEncoder().encode(JSON.stringify(snapshot)).length > 5 * 1024 * 1024) {
    throw new Error('Studio project snapshot exceeds 5 MiB');
  }
  return JSON.parse(JSON.stringify(snapshot));
}

function currentSnapshot(registry, process, id) {
  const entry = registry.getHostApiEntries().get('storageApi');
  if (!entry) throw new Error('Storage API unavailable');
  const storage = entry.factory({ pid: process.pid, process });
  const result = storage.readFile('user:sentryos-studio/projects/' + id + '.json');
  if (!result.success || !result.data) throw new Error('Project read failed: ' + result.error);
  let project = result.data.data;
  if (project?.version === 1 && project.format === 'sentryos-studio-project' &&
      typeof project.manifestText === 'string' && typeof project.source === 'string') {
    project = { format: project.format, version: 2, id: project.id,
      files: { 'manifest.json': project.manifestText, 'main.js': project.source } };
  }
  const snapshot = projectSnapshot(project);
  if (snapshot.id !== id) throw new Error('Project ID does not match the selected path');
  return snapshot;
}

export default {
  pluginName: 'sentryos-workbench',
  pluginVersion: '0.1.0',
  pluginDescription: 'Optional isolated SentryOS Studio workbench view',
  permissions: [],

  async setup(context) {
    const response = await fetch('/workbench.config.json', { cache: 'no-store' });
    if (!response.ok) throw new Error('Workbench configuration unavailable: ' + response.status);
    const config = await response.json();
    if (config.enabled !== true || config.hostFramingProtectionConfirmed !== true || typeof config.url !== 'string') {
      throw new Error('Workbench requires explicit enablement and host framing protection');
    }
    const url = new URL(config.url);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
        url.origin === location.origin || url.username || url.password || url.search || url.hash) {
      throw new Error('Workbench URL must be a separate HTTPS origin or loopback HTTP origin without credentials or query');
    }
    const processes = context.resolve('processManager');
    const windows = context.resolve('windowManager');
    const registry = context.resolve('runtimeRegistry');
    const fileSystem = context.resolve('fileSystem');
    active = true;
    context.registerUiComponent('sentryWorkbench', {
      render(node, renderContext) {
        const process = processes.getByProcessAppId(renderContext.processAppId);
        if (!active || !process || process.status !== 'running' ||
            process.appDefId !== 'sentryos-studio-editor' || process.stopSignal.aborted) {
          throw new Error('Workbench is available only to the running Studio editor');
        }
        const iframe = document.createElement('iframe');
        iframe.title = 'SentryOS Studio Workbench';
        iframe.sandbox.add('allow-scripts', 'allow-same-origin', 'allow-downloads');
        iframe.referrerPolicy = 'no-referrer';
        iframe.style.cssText = 'display:block;border:0;width:100%;height:100%;';
        let snapshot;
        if (node.shareToken) {
          const share = pendingShares.get(node.shareToken);
          if (!share) throw new Error('Workbench project share expired or was already used');
          clearTimeout(share.timer);
          pendingShares.delete(node.shareToken);
          snapshot = share.snapshot;
        }
        const frameUrl = new URL(url.href);
        if (snapshot) frameUrl.searchParams.set('sentryParentOrigin', location.origin);
        let ready = false;
        let stale = false;
        let externalChange = false;
        const receive = event => {
          if (!snapshot || !active || process.status !== 'running' || process.stopSignal.aborted ||
              !iframe.isConnected || event.source !== iframe.contentWindow || event.origin !== url.origin ||
              event.data?.type !== messageType || event.data?.action !== 'ready') return;
          try {
            if (externalChange) throw new Error('Project changed in another browser tab');
            const current = currentSnapshot(registry, process, snapshot.id);
            if (JSON.stringify(current) !== JSON.stringify(snapshot)) {
              throw new Error('Project changed after sharing was confirmed');
            }
            iframe.contentWindow.postMessage({ type: messageType, action: 'snapshot', project: snapshot }, url.origin);
            ready = true;
          } catch (error) {
            console.error('[SentryOS workbench] Cannot share project:', error);
            iframe.contentWindow.postMessage({
              type: messageType, action: 'error',
              error: externalChange
                ? 'Another browser tab changed the project. This page is not synchronized; back up your work and resolve the conflict before continuing.'
                : 'Project could not be read or changed after confirmation. Close the workbench and try again.',
            }, url.origin);
          }
        };
        iframe.src = frameUrl.href;
        if (node.id) renderContext.registerNode(node.id, iframe);
        const guard = windows.registerCloseGuard(renderContext.processAppId, renderContext.windowId,
          () => window.confirm('關閉工作台可能遺失未儲存的變更。請先儲存或備份，確定要關閉嗎？'));
        if (!guard.success || typeof guard.data !== 'function') {
          throw new Error('Cannot protect workbench close: ' + guard.error);
        }
        const maximized = windows.maximizeWindow(renderContext.processAppId, renderContext.windowId);
        if (!maximized.success) {
          guard.data();
          throw new Error('Cannot maximize workbench: ' + maximized.error);
        }
        const unsubscribe = snapshot ? fileSystem.onDidChange(change => {
          if (stale || !active || process.status === 'stopped' || process.stopSignal.aborted ||
              change.tier !== 'user' ||
              (change.key !== 'sentryos-studio/projects/' + snapshot.id + '.json' &&
                !(change.action === 'external' && change.key === null))) return;
          if (change.action === 'external') externalChange = true;
          if (!ready) return;
          if (change.action !== 'external') {
            try {
              if (JSON.stringify(currentSnapshot(registry, process, snapshot.id)) === JSON.stringify(snapshot)) return;
            } catch (error) {
              console.warn('[SentryOS workbench] Shared project is unavailable:', error);
            }
          }
          stale = true;
          iframe.contentWindow.postMessage({
            type: messageType, action: 'changed', reason: change.action === 'external' ? 'external' : 'local',
          }, url.origin);
        }) : () => {};
        if (snapshot) window.addEventListener('message', receive);
        const beforeUnload = event => {
          event.preventDefault();
          event.returnValue = '';
        };
        window.addEventListener('beforeunload', beforeUnload);
        const dispose = () => {
          if (!frames.delete(dispose)) return;
          observer.disconnect();
          process.stopSignal.removeEventListener('abort', dispose);
          window.removeEventListener('beforeunload', beforeUnload);
          window.removeEventListener('message', receive);
          unsubscribe();
          guard.data();
          iframe.src = 'about:blank';
          iframe.remove();
        };
        const observer = new MutationObserver(() => {
          if (!iframe.isConnected) dispose();
        });
        frames.add(dispose);
        process.stopSignal.addEventListener('abort', dispose, { once: true });
        observer.observe(document, { childList: true, subtree: true });
        queueMicrotask(() => { if (!iframe.isConnected) dispose(); });
        return iframe;
      },
    }, project => {
      if (!active) throw new Error('Workbench plugin is not active');
      if (project) {
        const snapshot = projectSnapshot(project);
        if (!window.confirm('將專案「' + snapshot.id + '」的唯讀快照傳送至 ' + url.origin +
            '。工作台營運者及其擴充功能可能讀取全部檔案，且變更不會同步。確定要分享嗎？')) {
          return { type: 'sentryWorkbench', cancelled: true };
        }
        const shareToken = crypto.randomUUID();
        const timer = setTimeout(() => pendingShares.delete(shareToken), 60000);
        pendingShares.set(shareToken, { snapshot, timer });
        return { type: 'sentryWorkbench', id: 'sentry-workbench', shareToken };
      }
      return { type: 'sentryWorkbench', id: 'sentry-workbench' };
    });
  },

  teardown() {
    active = false;
    for (const dispose of [...frames]) dispose();
    for (const share of pendingShares.values()) clearTimeout(share.timer);
    pendingShares.clear();
  },
};
