import type { Kernel } from '../kernel/Kernel';
import { SYSTEM_PRIVATE_CONSENT_KEY, type StorageRecord } from '../storage/FileSystem';
import type { RegisteredApplication } from './ApplicationCatalog';
import type { Process } from '../process/Process';
import { isOptionalPermission } from '../permissions/optionalPermissions';

const lowRisk = new Set([
  'window.create', 'console.write', 'console.read', 'service.publish-health',
  'event.subscribe.window.ui', 'event.emit.window.ui', 'notification.send',
  'env.library.load', 'settings.read', 'network.status', 'storage.usage',
  'audio.play', 'dialog.open',
]);

function covers(granted: string, requested: string): boolean {
  const left = granted.split('.');
  const right = requested.split('.');
  return left.length <= right.length && left.every((part, index) => part === '*' || part === right[index]);
}

function sourceUrl(value: string): string {
  return new URL(value, location.origin).href;
}

async function identityDigest(value: string | ArrayBuffer): Promise<string> {
  const data = typeof value === 'string' ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export interface ConsentSnapshot {
  entry: string | ArrayBuffer;
  dependencies: string;
}

export class AppConsent {
  private readonly pending = new Map<string, Promise<boolean>>();
  private readonly kernel: Kernel;
  private queue: Promise<void> = Promise.resolve();
  private revision = 0;
  private readonly runtimeRequests = new Set<number>();

  constructor(kernel: Kernel) {
    this.kernel = kernel;
  }

  private async scope(app: RegisteredApplication): Promise<{ user: string; group: string }> {
    const endpoint = this.kernel.get('loginEndpoint');
    if (!endpoint) throw new Error('Authentication endpoint is unavailable');
    const subject = this.kernel.get('loginSubject');
    const user = await identityDigest(JSON.stringify([endpoint, subject ? 'subject' : 'username', subject ?? this.kernel.get('loginUser')]));
    const group = await identityDigest(JSON.stringify([
      sourceUrl(app.manifestUrl ?? `${app.entryPath}/manifest.json`),
      sourceUrl(app.manifestResolvedUrl ?? app.manifestUrl ?? `${app.entryPath}/manifest.json`),
      app.manifestId ?? app.name, app.packageName, app.author ?? '', sourceUrl(app.mainPath), app.engine ?? 'quickjs',
    ]));
    return { user, group };
  }

  async ensure(app: RegisteredApplication, source: string, snapshot: ConsentSnapshot, promptDenied = false): Promise<boolean> {
    if (app.coreConsentExempt === true) return true;
    if (!app.appId) return false;
    const definition = this.kernel.resolve('appManager').get(app.appId);
    if (!definition) return false;
    const permissions = [...new Set(definition.permissions)].sort();
    const highRisk = permissions.filter(permission => !lowRisk.has(permission));
    const content = await identityDigest(snapshot.entry);
    const dependencies = await identityDigest(snapshot.dependencies);

    const { user, group } = await this.scope(app);
    const identity = await identityDigest(JSON.stringify([
      sourceUrl(app.manifestUrl ?? `${app.entryPath}/manifest.json`),
      sourceUrl(app.manifestResolvedUrl ?? app.manifestUrl ?? `${app.entryPath}/manifest.json`),
      app.manifestId ?? app.name, app.packageName, app.author ?? '', sourceUrl(app.mainPath), sourceUrl(source), app.engine ?? 'quickjs',
      content, dependencies,
    ]));
    const key = JSON.stringify([user, identity]);
    const pendingKey = JSON.stringify([key, this.revision]);
    const active = this.pending.get(pendingKey);
    if (active) return active;
    const check = this.queue.then(() => this.review(app, key, JSON.stringify(['revoked', user, group]), source, permissions, highRisk, promptDenied));
    this.queue = check.then(() => undefined, () => undefined);
    this.pending.set(pendingKey, check);
    try {
      return await check;
    } finally {
      this.pending.delete(pendingKey);
    }
  }

  async revoke(app: RegisteredApplication, canCommit: () => boolean = () => true): Promise<void> {
    if (app.coreConsentExempt || !app.appId) throw new Error('Cannot revoke this application');
    this.revision++;
    const operation = this.queue.then(async () => {
      const { user, group } = await this.scope(app);
      const fs = this.kernel.resolve('fileSystem');
      const system = this.kernel.get('systemAppId');
      const stored = fs.read(system, 'sys', SYSTEM_PRIVATE_CONSENT_KEY);
      if (!stored.success && stored.error !== 'NotFound') throw new Error(`Cannot read permission decisions: ${stored.error}`);
      const raw = stored.data?.data;
      if (raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) {
        throw new Error('Permission decisions are malformed');
      }
      const records: StorageRecord = raw ? { ...raw } : {};
      records[JSON.stringify(['revoked', user, group])] = crypto.randomUUID();
      if (!canCommit()) throw new Error('ProcessNotRunning');
      this.persist(records, raw as StorageRecord | undefined);
    });
    this.queue = operation.then(() => undefined, () => undefined);
    await operation;
  }

  async requestOptional(app: RegisteredApplication, process: Process, permission: unknown): Promise<{ success: boolean; data?: { granted: boolean }; error?: string }> {
    if (!isOptionalPermission(permission)) {
      return { success: false, error: 'InvalidPermission' };
    }
    const permissions = this.kernel.resolve('permissions');
    const isRunning = () => this.kernel.resolve('processManager').get(process.pid) === process && process.status === 'running';
    if (!isRunning()) return { success: false, error: 'ProcessNotRunning' };
    if (permissions.can(process.processAppId, permission)) return { success: true, data: { granted: true } };
    if (!app.optionalPermissions?.includes(permission)) return { success: false, error: 'PermissionNotDeclared' };
    if (this.runtimeRequests.has(process.pid)) return { success: false, error: 'RequestPending' };
    if (this.runtimeRequests.size >= 32) return { success: false, error: 'TooManyRequests' };
    this.runtimeRequests.add(process.pid);
    const operation = this.queue.then(async () => {
      if (!isRunning()) return { success: false, error: 'ProcessNotRunning' };
      if (permissions.can(process.processAppId, permission)) return { success: true, data: { granted: true } };
      const allowed = await this.kernel.resolve('appInstaller').requestPermissionReview({
        name: app.name, version: app.version, author: app.author, description: app.description,
        manifestUrl: app.manifestResolvedUrl ?? app.manifestUrl ?? app.entryPath,
        sourceUrl: process.sourceUrl ?? app.mainPath,
        permissions: [permission],
      }, lowRisk.has(permission) ? [] : [permission], { runtime: true, signal: process.stopSignal });
      if (!isRunning()) return { success: false, error: 'ProcessNotRunning' };
      if (!allowed) return { success: true, data: { granted: false } };
      const grant = permissions.grant(this.kernel.get('systemAppId'), process.processAppId, permission);
      if (!grant.success) return { success: false, error: grant.error ?? 'GrantFailed' };
      return { success: true, data: { granted: true } };
    });
    this.queue = operation.then(() => undefined, () => undefined);
    try {
      return await operation;
    } catch (error) {
      console.error('[AppConsent] Runtime permission review failed:', error);
      return { success: false, error: 'ConsentUnavailable' };
    } finally {
      this.runtimeRequests.delete(process.pid);
    }
  }

  private persist(records: StorageRecord, previous: StorageRecord | undefined): void {
    const fs = this.kernel.resolve('fileSystem');
    const system = this.kernel.get('systemAppId');
    const written = fs.write(system, 'sys', SYSTEM_PRIVATE_CONSENT_KEY, records, { ownerLabel: 'system' });
    if (!written.success) throw new Error(`Cannot write permission decision: ${written.error}`);
    if (fs.flush().success) return;
    const rollback = previous === undefined
      ? fs.delete(system, 'sys', SYSTEM_PRIVATE_CONSENT_KEY)
      : fs.write(system, 'sys', SYSTEM_PRIVATE_CONSENT_KEY, previous, { ownerLabel: 'system' });
    if (!rollback.success) console.error('[AppConsent] Cannot restore unpersisted permission decisions:', rollback.error);
    throw new Error('Cannot persist permission decision');
  }

  private async review(app: RegisteredApplication, key: string, revocationKey: string, source: string, permissions: string[], highRisk: string[], promptDenied: boolean): Promise<boolean> {
    const fs = this.kernel.resolve('fileSystem');
    const system = this.kernel.get('systemAppId');
    const stored = fs.read(system, 'sys', SYSTEM_PRIVATE_CONSENT_KEY);
    if (!stored.success && stored.error !== 'NotFound') {
      throw new Error(`Cannot read permission decisions: ${stored.error}`);
    }
    const raw = stored.data?.data;
    if (raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) {
      throw new Error('Permission decisions are malformed');
    }
    const records: StorageRecord = raw ? { ...raw } : {};
    const previous = records[key];
    if (records[revocationKey] !== undefined && typeof records[revocationKey] !== 'string') {
      throw new Error('Permission revocation is malformed');
    }
    const generation = typeof records[revocationKey] === 'string' ? records[revocationKey] : undefined;
    const requiresReconsideration = generation !== undefined && (
      !previous || typeof previous !== 'object' || Array.isArray(previous) || previous.generation !== generation
    );
    if (requiresReconsideration && !promptDenied) return false;
    let allowed: boolean | undefined;
    if (!requiresReconsideration && previous && typeof previous === 'object' && !Array.isArray(previous)
        && (previous.decision === 'allowed' || previous.decision === 'denied')) {
      const previousPermissions = previous.permissions;
      const covered = Array.isArray(previousPermissions)
        && previousPermissions.every(value => typeof value === 'string')
        && permissions.every(permission => previousPermissions.some(grant => typeof grant === 'string' && covers(grant, permission)));
      if (covered && previous.decision === 'allowed' && Array.isArray(previousPermissions)) {
        if (previousPermissions.length === permissions.length && previousPermissions.every((permission, index) => permission === permissions[index])) return true;
        allowed = true;
      }
      if (covered && previous.decision === 'denied' && !promptDenied) return false;
    }

    allowed ??= (!requiresReconsideration && highRisk.length === 0) || await this.kernel.resolve('appInstaller').requestPermissionReview({
      name: app.name,
      version: app.version,
      author: app.author,
      description: app.description,
      manifestUrl: app.manifestResolvedUrl ?? app.manifestUrl ?? app.entryPath,
      sourceUrl: source,
      permissions,
    }, highRisk);
    records[key] = { decision: allowed ? 'allowed' : 'denied', permissions, ...(generation ? { generation } : {}) };
    this.persist(records, raw as StorageRecord | undefined);
    return allowed;
  }
}
