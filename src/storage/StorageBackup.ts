import {
  calculateEntryByteSize,
  type FileSystemAdapter,
  type StorageData,
  type StorageEntry,
} from './FileSystem';

type BackupTier = 'user' | 'app';
type BackupEntry = { tier: BackupTier; key: string; owner: string; data: StorageData };
type BackupDocument = { format: 'sentryos-data'; version: 1; entries: BackupEntry[] };
type RestorePlan = { document: BackupDocument; conflicts: number; originals: Array<StorageEntry | undefined> };

const sensitiveName = /password|passwd|passphrase|secret|credential|token|user.?key|private.?key|密碼|私鑰/i;
const unsafeNames = new Set(['__proto__', 'prototype', 'constructor']);
const maximumEntries = 10000;
export const MAX_BACKUP_BYTES = 64 * 1024 * 1024;

function isBackupData(value: unknown, depth = 0): value is StorageData {
  if (depth > 32) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) {
    return value.every(item => item === null || typeof item === 'string' || typeof item === 'boolean'
      || (typeof item === 'number' && Number.isFinite(item)));
  }
  if (typeof value !== 'object') return false;
  return Object.entries(value).every(([key, item]) =>
    !unsafeNames.has(key) && !sensitiveName.test(key) && isBackupData(item, depth + 1));
}

function validKey(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 2048
    && !value.includes('..') && !sensitiveName.test(value);
}

export function createBackup(fs: FileSystemAdapter, system: string, tiers: BackupTier[]): { document: BackupDocument; excluded: number } {
  if (!tiers.length || tiers.some(tier => tier !== 'user' && tier !== 'app')) throw new Error('Invalid backup tiers');
  const entries: BackupEntry[] = [];
  let excluded = 0;
  for (const tier of new Set(tiers)) {
    const result = fs.list(system, tier);
    if (!result.success || !result.data) throw new Error(`Cannot list ${tier}: ${result.error}`);
    for (const entry of result.data) {
      if (!validKey(entry.key) || !isBackupData(entry.data)) {
        excluded++;
        continue;
      }
      entries.push({ tier, key: entry.key, owner: entry.ownerAppId, data: entry.data });
      if (entries.length > maximumEntries) throw new Error('Too many backup entries');
    }
  }
  return { document: { format: 'sentryos-data', version: 1, entries }, excluded };
}

export function prepareRestore(fs: FileSystemAdapter, system: string, text: string): RestorePlan {
  if (new TextEncoder().encode(text).byteLength > MAX_BACKUP_BYTES) throw new Error('Backup is too large');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Backup is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid backup document');
  const raw = parsed as Record<string, unknown>;
  if (raw.format !== 'sentryos-data' || raw.version !== 1 || !Array.isArray(raw.entries) || raw.entries.length > maximumEntries) {
    throw new Error('Unsupported backup format');
  }
  const usage = fs.usage(system);
  if (!usage.success || !usage.data) throw new Error(`Cannot inspect storage capacity: ${usage.error}`);
  const seen = new Set<string>();
  const entries: BackupEntry[] = [];
  const originals: Array<StorageEntry | undefined> = [];
  const deltas: number[] = [];
  let conflicts = 0;
  let totalDelta = 0;
  const tierDeltas: Record<BackupTier, number> = { user: 0, app: 0 };

  for (const item of raw.entries) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Invalid backup entry');
    const entry = item as Record<string, unknown>;
    if ((entry.tier !== 'user' && entry.tier !== 'app') || !validKey(entry.key)
        || typeof entry.owner !== 'string' || !entry.owner || entry.owner.length > 256 || !isBackupData(entry.data)) {
      throw new Error('Invalid or sensitive backup entry');
    }
    const tier = entry.tier;
    const key = entry.key;
    const identifier = JSON.stringify([tier, key]);
    if (seen.has(identifier)) throw new Error('Duplicate backup entry');
    seen.add(identifier);
    const existing = fs.read(system, tier, key);
    if (!existing.success && existing.error !== 'NotFound') throw new Error(`Cannot inspect ${tier}: ${existing.error}`);
    const original = existing.data;
    if (original) conflicts++;
    const restored: StorageEntry = {
      tier, key, ownerAppId: original?.ownerAppId ?? entry.owner, data: entry.data,
      createdAt: original?.createdAt ?? 0, updatedAt: 0, metadata: original?.metadata,
    };
    const delta = calculateEntryByteSize(restored) - (original ? calculateEntryByteSize(original) : 0);
    totalDelta += delta;
    tierDeltas[tier] += delta;
    deltas.push(delta);
    originals.push(original);
    entries.push({ tier, key, owner: entry.owner, data: entry.data });
  }

  if (usage.data.totalBytes + totalDelta > usage.data.totalCapacityBytes) throw new Error('Insufficient total storage capacity');
  for (const tier of ['user', 'app'] as const) {
    const state = usage.data.tiers[tier];
    if (!state || state.usedBytes + tierDeltas[tier] > state.capacityBytes) throw new Error(`Insufficient ${tier} storage capacity`);
  }
  const order = entries.map((_, index) => index).sort((a, b) => deltas[a] - deltas[b]);
  return {
    document: { format: 'sentryos-data', version: 1, entries: order.map(index => entries[index]) },
    conflicts,
    originals: order.map(index => originals[index]),
  };
}

export function applyRestore(fs: FileSystemAdapter, system: string, plan: RestorePlan): void {
  let written = 0;
  try {
    for (let index = 0; index < plan.document.entries.length; index++) {
      const entry = plan.document.entries[index];
      const result = fs.write(system, entry.tier, entry.key, entry.data, {
        ownerLabel: entry.owner,
        metadata: plan.originals[index]?.metadata,
      });
      if (!result.success) throw new Error(`Cannot restore ${entry.tier}: ${result.error}`);
      written++;
    }
    const flushed = fs.flush();
    if (!flushed.success) throw new Error(`Cannot persist restore: ${flushed.error}`);
  } catch (error) {
    let rollbackFailed = false;
    for (let index = written - 1; index >= 0; index--) {
      const entry = plan.document.entries[index];
      const original = plan.originals[index];
      const result = original
        ? fs.write(system, entry.tier, entry.key, original.data, { ownerLabel: original.ownerAppId, metadata: original.metadata })
        : fs.delete(system, entry.tier, entry.key);
      if (!result.success) rollbackFailed = true;
    }
    if (!fs.flush().success) rollbackFailed = true;
    if (rollbackFailed) throw new Error(`Restore failed and rollback could not be persisted: ${String(error)}`);
    throw error;
  }
}
