import type { Kernel } from '../kernel/Kernel';
import { SYSTEM_PRIVATE_LOCAL_APPS_KEY } from '../storage/FileSystem';
import type { RegisteredApplication } from './ApplicationCatalog';
import { parseLocalApplicationPackage, type LocalApplicationPackage } from './LocalApplicationPackage';

type SnapshotVersion = {
  id: string;
  sourcePath: string;
  project: { format: string; version: number; id: string; files: Record<string, string>; directories?: string[] };
};
type Snapshot = SnapshotVersion & { previous?: SnapshotVersion };
type LoadedSnapshot = { snapshot: Snapshot; app: LocalApplicationPackage };
type StoreResult =
  | { success: true; snapshots: LoadedSnapshot[]; previous?: string }
  | { success: false; error: string };
type InstallResult = { success: true; appId: string; updated: boolean } | { success: false; error: string };

function snapshotProject(app: LocalApplicationPackage): SnapshotVersion['project'] {
  return {
    format: 'sentryos-studio-project', version: app.directories ? 3 : 2,
    id: app.projectId, files: app.files,
    ...(app.directories ? { directories: app.directories } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validSourcePath(path: unknown): path is string {
  return typeof path === 'string' && path.startsWith('user:') &&
    path.length > 5 && !path.slice(5).startsWith('@') && !path.includes('..');
}

function parseSnapshot(value: unknown): LoadedSnapshot | null {
  if (!isRecord(value) || typeof value.id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.id) ||
      !validSourcePath(value.sourcePath)) return null;
  const parsed = parseLocalApplicationPackage(value.project);
  if (!parsed.success) return null;
  const snapshot: Snapshot = {
    id: value.id,
    sourcePath: value.sourcePath,
    project: snapshotProject(parsed.data),
  };
  if (value.previous !== undefined) {
    if (!isRecord(value.previous) || value.previous.previous !== undefined) return null;
    const previous = parseSnapshot(value.previous);
    if (!previous || previous.snapshot.id === snapshot.id ||
        previous.snapshot.sourcePath !== snapshot.sourcePath ||
        previous.app.projectId !== parsed.data.projectId || previous.app.app.id !== parsed.data.app.id) return null;
    snapshot.previous = previous.snapshot;
  }
  return { snapshot, app: parsed.data };
}

function readStore(kernel: Kernel): StoreResult {
  const result = kernel.resolve('fileSystem').read(kernel.get('systemAppId'), 'sys', SYSTEM_PRIVATE_LOCAL_APPS_KEY);
  if (!result.success) {
    return result.error === 'NotFound' ? { success: true, snapshots: [] } : { success: false, error: result.error ?? 'StorageError' };
  }
  const previous = result.data?.data;
  if (typeof previous !== 'string') return { success: false, error: 'InvalidLocalAppStore' };
  let raw: unknown;
  try {
    raw = JSON.parse(previous);
  } catch {
    return { success: false, error: 'InvalidLocalAppStore' };
  }
  if (!Array.isArray(raw)) return { success: false, error: 'InvalidLocalAppStore' };
  const snapshots: LoadedSnapshot[] = [];
  const ids = new Set<string>();
  const appIds = new Set<string>();
  for (const item of raw) {
    const loaded = parseSnapshot(item);
    if (!loaded || ids.has(loaded.snapshot.id) ||
        (loaded.snapshot.previous && ids.has(loaded.snapshot.previous.id)) ||
        appIds.has(loaded.app.app.id)) {
      return { success: false, error: 'InvalidLocalAppStore' };
    }
    ids.add(loaded.snapshot.id);
    if (loaded.snapshot.previous) ids.add(loaded.snapshot.previous.id);
    appIds.add(loaded.app.app.id);
    snapshots.push(loaded);
  }
  return { success: true, snapshots, previous };
}

function toRegistered({ snapshot, app }: LoadedSnapshot): RegisteredApplication {
  const entryPath = `sentryos-local://${snapshot.id}/`;
  return {
    name: app.app.name,
    version: app.version,
    permissions: [...app.app.permissions],
    optionalPermissions: [...app.app.optionalPermissions],
    maxInstances: app.app.maxInstances,
    packageName: app.packageName,
    manifestId: app.app.id,
    description: app.description,
    author: app.author,
    icon: '/default-app-icon.svg',
    entryPath,
    mainPath: `${entryPath}main.js`,
    manifestUrl: `${entryPath}manifest.json`,
    manifestResolvedUrl: `${entryPath}manifest.json`,
    runtimeType: app.app.type,
    engine: 'quickjs',
    entryFormat: 'text',
    autoStart: false,
    hidden: false,
    localFiles: Object.freeze({ ...app.files }),
  };
}

export function loadLocalApplications(kernel: Kernel): { success: true; apps: RegisteredApplication[] } | { success: false; error: string } {
  const store = readStore(kernel);
  return store.success
    ? { success: true, apps: store.snapshots.map(toRegistered) }
    : store;
}

function restoreStore(kernel: Kernel, previous: string | undefined): boolean {
  const fs = kernel.resolve('fileSystem');
  const system = kernel.get('systemAppId');
  const restored = previous === undefined
    ? fs.delete(system, 'sys', SYSTEM_PRIVATE_LOCAL_APPS_KEY)
    : fs.write(system, 'sys', SYSTEM_PRIVATE_LOCAL_APPS_KEY, previous, { ownerLabel: 'system' });
  if (!restored.success || !fs.flush().success) {
    console.error('[LocalApplicationInstaller] Cannot restore local application store:', restored.error);
    return false;
  }
  return true;
}

function readLocalSource(kernel: Kernel, processAppId: string, path: unknown) {
  if (!validSourcePath(path)) return { success: false as const, error: 'InvalidPath' };
  const process = kernel.resolve('processManager').getByProcessAppId(processAppId);
  if (!process || process.status !== 'running') return { success: false as const, error: 'ProcessNotRunning' };
  const fs = kernel.resolve('fileSystem');
  const source = fs.read(processAppId, 'user', path.slice(5));
  if (!source.success || !source.data) return { success: false as const, error: source.error ?? 'ReadFailed' };
  const parsed = parseLocalApplicationPackage(source.data.data);
  return parsed.success ? { success: true as const, data: parsed.data, process, path } : parsed;
}

export function inspectLocalApplication(kernel: Kernel, processAppId: string, path: unknown) {
  const source = readLocalSource(kernel, processAppId, path);
  if (!source.success) return source;
  const { projectId, packageName, version, description, author, app } = source.data;
  return {
    success: true as const,
    data: { projectId, packageName, version, description, author, app },
  };
}

export async function installLocalApplication(kernel: Kernel, processAppId: string, inputPath: unknown): Promise<InstallResult> {
  const source = readLocalSource(kernel, processAppId, inputPath);
  if (!source.success) return source;
  const { process, path } = source;
  const parsed = source;
  const fs = kernel.resolve('fileSystem');
  const initialStore = readStore(kernel);
  if (!initialStore.success) return initialStore;
  const appId = parsed.data.app.id;
  if (initialStore.snapshots.some(item => item.snapshot.sourcePath === path && item.app.app.id !== appId)) {
    return { success: false, error: 'ApplicationIdChanged' };
  }
  const existing = initialStore.snapshots.find(item => item.app.app.id === appId);
  const appManager = kernel.resolve('appManager');
  const catalog = kernel.get('catalogApps');
  const oldDefinition = appManager.get(appId);
  const oldRegistered = catalog.find(app => app.appId === appId);
  if (existing) {
    if (existing.snapshot.sourcePath !== path || existing.app.projectId !== parsed.data.projectId ||
        !oldDefinition || !oldRegistered?.localFiles ||
        oldRegistered.manifestUrl !== `sentryos-local://${existing.snapshot.id}/manifest.json`) {
      return { success: false, error: 'ApplicationIdInUse' };
    }
    if (kernel.resolve('processManager').getByApp(appId).length) return { success: false, error: 'ApplicationRunning' };
  } else if (oldDefinition || oldRegistered) {
    return { success: false, error: 'ApplicationIdInUse' };
  }

  const snapshot: Snapshot = {
    id: crypto.randomUUID(),
    sourcePath: path,
    project: snapshotProject(parsed.data),
  };
  if (existing) {
    snapshot.previous = {
      id: existing.snapshot.id,
      sourcePath: existing.snapshot.sourcePath,
      project: existing.snapshot.project,
    };
  }
  const registered = toRegistered({ snapshot, app: parsed.data });
  const config = kernel.get('systemConfig').permissions?.appTypePermissions ?? {};
  const type = parsed.data.app.type.toLowerCase() as 'window' | 'console' | 'service';
  const permissions = [...new Set([...(config[type] ?? []), ...parsed.data.app.permissions])];
  const review = await kernel.resolve('appInstaller').requestLocalInstallReview({
    name: `${parsed.data.app.name} (${appId})`,
    version: parsed.data.version,
    description: parsed.data.description,
    author: parsed.data.author,
    permissions: [...new Set([...permissions, ...parsed.data.app.optionalPermissions])],
    manifestUrl: registered.manifestUrl!,
    sourceUrl: path,
  }, process.stopSignal, !!existing);
  if (!review.confirmed) return { success: false, error: review.error ?? 'Cancelled' };
  if (kernel.resolve('processManager').getByProcessAppId(processAppId) !== process || process.status !== 'running') {
    return { success: false, error: 'ProcessNotRunning' };
  }

  const store = readStore(kernel);
  if (!store.success) return store;
  if (store.snapshots.some(item => item.snapshot.sourcePath === path && item.app.app.id !== appId)) {
    return { success: false, error: 'ConcurrentModification' };
  }
  const current = store.snapshots.find(item => item.app.app.id === appId);
  if (current?.snapshot.id !== existing?.snapshot.id ||
      appManager.get(appId) !== oldDefinition || catalog.find(app => app.appId === appId) !== oldRegistered) {
    return { success: false, error: 'ConcurrentModification' };
  }
  if (existing && kernel.resolve('processManager').getByApp(appId).length) {
    return { success: false, error: 'ApplicationRunning' };
  }
  const currentDefaults = kernel.get('systemConfig').permissions?.appTypePermissions?.[type] ?? [];
  if (JSON.stringify([...new Set([...currentDefaults, ...parsed.data.app.permissions])].sort()) !== JSON.stringify([...permissions].sort())) {
    return { success: false, error: 'PermissionsChanged' };
  }
  const definition = { name: registered.name, version: registered.version, permissions, maxInstances: registered.maxInstances };
  try {
    if (existing) {
      if (!appManager.replace(appId, definition)) return { success: false, error: 'RegistrationFailed' };
      registered.appId = appId;
    } else {
      registered.appId = appManager.register(definition, appId);
    }
  } catch (error) {
    console.error('[LocalApplicationInstaller] Registration failed:', error);
    return { success: false, error: 'RegistrationFailed' };
  }
  const rollbackDefinition = () => existing && oldDefinition
    ? appManager.replace(appId, oldDefinition)
    : appManager.unregister(appId);
  const system = kernel.get('systemAppId');
  const snapshots = existing
    ? store.snapshots.map(item => item.app.app.id === appId ? snapshot : item.snapshot)
    : [...store.snapshots.map(item => item.snapshot), snapshot];
  const written = fs.write(system, 'sys', SYSTEM_PRIVATE_LOCAL_APPS_KEY, JSON.stringify(snapshots), { ownerLabel: 'system' });
  if (!written.success) {
    return { success: false, error: rollbackDefinition() ? (written.error ?? 'StorageError') : 'RollbackFailed' };
  }
  if (!fs.flush().success) {
    const restored = restoreStore(kernel, store.previous);
    const definitionRestored = rollbackDefinition();
    return { success: false, error: restored && definitionRestored ? 'PersistenceFailed' : 'RollbackFailed' };
  }
  const iconMap = kernel.get('iconMap');
  const oldIcon = iconMap.get(appId);
  const oldIndex = oldRegistered ? catalog.indexOf(oldRegistered) : -1;
  try {
    if (oldIndex >= 0) catalog[oldIndex] = registered;
    else catalog.push(registered);
    if (registered.icon) iconMap.set(registered.appId, registered.icon);
    kernel.resolve('desktopShell').setApplications(catalog.filter(app => app.runtimeType !== 'Service' && app.runtimeType !== 'Library' && !app.hidden));
  } catch (error) {
    console.error('[LocalApplicationInstaller] Cannot update application list:', error);
    if (oldIndex >= 0 && oldRegistered) catalog[oldIndex] = oldRegistered;
    else {
      const index = catalog.indexOf(registered);
      if (index >= 0) catalog.splice(index, 1);
    }
    if (oldIcon === undefined) iconMap.delete(appId);
    else iconMap.set(appId, oldIcon);
    const definitionRestored = rollbackDefinition();
    const restored = restoreStore(kernel, store.previous);
    try {
      kernel.resolve('desktopShell').setApplications(catalog.filter(app => app.runtimeType !== 'Service' && app.runtimeType !== 'Library' && !app.hidden));
    } catch (rollbackError) {
      console.error('[LocalApplicationInstaller] Cannot restore application list:', rollbackError);
      return { success: false, error: 'RollbackFailed' };
    }
    return { success: false, error: restored && definitionRestored ? 'RegistrationFailed' : 'RollbackFailed' };
  }
  return { success: true, appId: registered.appId, updated: !!existing };
}

export async function uninstallLocalApplication(kernel: Kernel, processAppId: string, appId: unknown):
  Promise<{ success: true; appId: string } | { success: false; error: string }> {
  if (typeof appId !== 'string' || !/^[a-z0-9-]+$/.test(appId)) return { success: false, error: 'InvalidApplicationId' };
  const processManager = kernel.resolve('processManager');
  const process = processManager.getByProcessAppId(processAppId);
  if (!process || process.status !== 'running') return { success: false, error: 'ProcessNotRunning' };
  const store = readStore(kernel);
  if (!store.success) return store;
  const existing = store.snapshots.find(item => item.app.app.id === appId);
  if (!existing) return { success: false, error: 'LocalApplicationNotFound' };
  const appManager = kernel.resolve('appManager');
  const catalog = kernel.get('catalogApps');
  const definition = appManager.get(appId);
  const registered = catalog.find(app => app.appId === appId);
  if (!definition || !registered?.localFiles ||
      registered.manifestUrl !== `sentryos-local://${existing.snapshot.id}/manifest.json`) {
    return { success: false, error: 'ConcurrentModification' };
  }
  if (processManager.getByApp(appId).length) return { success: false, error: 'ApplicationRunning' };
  const review = await kernel.resolve('appInstaller').requestLocalUninstallReview({
    name: `${existing.app.app.name} (${appId})`,
    version: existing.app.version,
    description: existing.app.description,
    author: existing.app.author,
    permissions: [],
    manifestUrl: registered.manifestUrl,
    sourceUrl: existing.snapshot.sourcePath,
  }, process.stopSignal);
  if (!review.confirmed) return { success: false, error: review.error ?? 'Cancelled' };
  if (processManager.getByProcessAppId(processAppId) !== process || process.status !== 'running') {
    return { success: false, error: 'ProcessNotRunning' };
  }
  const current = readStore(kernel);
  if (!current.success) return current;
  if (current.snapshots.find(item => item.app.app.id === appId)?.snapshot.id !== existing.snapshot.id ||
      appManager.get(appId) !== definition || catalog.find(app => app.appId === appId) !== registered) {
    return { success: false, error: 'ConcurrentModification' };
  }
  if (processManager.getByApp(appId).length) return { success: false, error: 'ApplicationRunning' };
  const fs = kernel.resolve('fileSystem');
  const written = fs.write(kernel.get('systemAppId'), 'sys', SYSTEM_PRIVATE_LOCAL_APPS_KEY,
    JSON.stringify(current.snapshots.filter(item => item.app.app.id !== appId).map(item => item.snapshot)),
    { ownerLabel: 'system' });
  if (!written.success) return { success: false, error: written.error ?? 'StorageError' };
  if (!fs.flush().success) {
    return { success: false, error: restoreStore(kernel, current.previous) ? 'PersistenceFailed' : 'RollbackFailed' };
  }
  if (!appManager.unregister(appId)) {
    return { success: false, error: restoreStore(kernel, current.previous) ? 'RegistrationFailed' : 'RollbackFailed' };
  }
  const index = catalog.indexOf(registered);
  const iconMap = kernel.get('iconMap');
  const icon = iconMap.get(appId);
  try {
    catalog.splice(index, 1);
    iconMap.delete(appId);
    kernel.resolve('desktopShell').setApplications(catalog.filter(app => app.runtimeType !== 'Service' && app.runtimeType !== 'Library' && !app.hidden));
  } catch (error) {
    console.error('[LocalApplicationInstaller] Cannot remove application from list:', error);
    catalog.splice(index, 0, registered);
    if (icon !== undefined) iconMap.set(appId, icon);
    let restoredDefinition = true;
    try { appManager.register(definition, appId); } catch (rollbackError) {
      console.error('[LocalApplicationInstaller] Cannot restore application registration:', rollbackError);
      restoredDefinition = false;
    }
    const restored = restoreStore(kernel, current.previous);
    try {
      kernel.resolve('desktopShell').setApplications(catalog.filter(app => app.runtimeType !== 'Service' && app.runtimeType !== 'Library' && !app.hidden));
    } catch (rollbackError) {
      console.error('[LocalApplicationInstaller] Cannot restore application list:', rollbackError);
      return { success: false, error: 'RollbackFailed' };
    }
    return { success: false, error: restored && restoredDefinition ? 'RegistrationFailed' : 'RollbackFailed' };
  }
  return { success: true, appId };
}
