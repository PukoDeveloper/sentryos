import type { Kernel } from '../kernel/Kernel';
import { Permissions } from '../kernel/constants';

type ReloadResult = { success: true; reloaded: number } | { success: false; error: string };

declare global {
  interface Window {
    __sentryosDevReload?: (appId: string) => Promise<ReloadResult>;
  }
}

export function installAppHotReload(kernel: Kernel): void {
  const pending = new Map<string, Promise<ReloadResult>>();

  async function reloadOnce(appId: string): Promise<ReloadResult> {
    try {
      const app = kernel.get('catalogApps').find(item => item.appId === appId);
      if (!app) return { success: false, error: 'AppNotFound' };
      if (app.verifiedCoreSource !== undefined || app.coreConsentExempt || app.runtimeType === 'Library') {
        return { success: false, error: 'UnsupportedApplication' };
      }
      if (!app.manifestUrl || app.developmentManifestSnapshot === undefined) {
        return { success: false, error: 'ManifestSnapshotUnavailable' };
      }
      const manifestUrl = new URL(app.manifestUrl, location.href);
      const sourceUrl = new URL(app.mainPath, location.href);
      if (manifestUrl.origin !== location.origin || sourceUrl.origin !== location.origin) {
        return { success: false, error: 'RemoteApplicationUnsupported' };
      }
      const manager = kernel.resolve('processManager');
      if (manager.getByApp(appId).length === 0) return { success: true, reloaded: 0 };
      const user = kernel.get('userAppId');
      if (!kernel.resolve('permissions').has(user, Permissions.processLaunch(appId))) {
        return { success: false, error: 'PermissionDenied' };
      }
      const response = await fetch(manifestUrl, { cache: 'no-store', redirect: 'error' });
      if (!response.ok || response.url !== manifestUrl.href ||
          await response.text() !== app.developmentManifestSnapshot) {
        return { success: false, error: 'ManifestChanged' };
      }
      const processes = manager.getByApp(appId);
      if (processes.some(proc => proc.parentPid !== null || proc.children.size !== 0)) {
        return { success: false, error: 'ProcessHasFamily' };
      }
      if (processes.some(proc => proc.status !== 'running')) {
        return { success: false, error: 'ProcessNotRunning' };
      }
      const launcher = kernel.resolve('applicationLauncher');
      for (const proc of processes) {
        launcher.terminateApplication(proc.processAppId, 'Development hot reload');
        if (manager.get(proc.pid)) return { success: false, error: 'TerminationFailed' };
      }
      let reloaded = 0;
      for (const proc of processes) {
        const result = await launcher.launchApplication({ app, type: proc.type, callerAppId: user });
        if (!result.success) return { success: false, error: result.error ?? 'LaunchFailed' };
        reloaded++;
      }
      return { success: true, reloaded };
    } catch (error) {
      console.error('[Development] App reload failed:', error);
      return { success: false, error: 'ReloadFailed' };
    }
  }

  function reload(appId: string): Promise<ReloadResult> {
    const previous = pending.get(appId);
    const next = previous ? previous.then(() => reloadOnce(appId)) : reloadOnce(appId);
    pending.set(appId, next);
    void next.then(() => { if (pending.get(appId) === next) pending.delete(appId); });
    return next;
  }

  window.__sentryosDevReload = reload;
  import.meta.hot?.on('sentryos:app-changed', (data: { path?: unknown }) => {
    if (typeof data.path !== 'string') return;
    const changed = new URL(data.path, location.origin);
    if (changed.origin !== location.origin) return;
    for (const app of kernel.get('catalogApps')) {
      const source = new URL(app.mainPath, location.href);
      if (!app.appId || source.origin !== changed.origin || source.pathname !== changed.pathname) continue;
      void reload(app.appId).then(result => {
        if (!result.success && result.error !== 'UnsupportedApplication') {
          console.error(`[Development] Cannot reload ${app.name}: ${result.error}`);
          kernel.resolve('systemAlert').show({ code: 'APP_LAUNCH_FAILED', detail: `${app.name}: ${result.error}` });
        }
      });
    }
  });
}
