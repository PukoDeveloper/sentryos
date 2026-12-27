import type { Kernel } from '../kernel/Kernel';
import type { Result } from '../kernel/types';
import { STORAGE_TOTAL_CAPACITY, STORAGE_TIER_CAPACITIES, Permissions } from '../kernel/constants';
import type { StorageTierDefinition } from '../kernel/systemConfig';

type StorageTier = string;

type StoragePrimitive = string | number | boolean | null;

type StorageData =
	| StoragePrimitive
	| StoragePrimitive[]
	| { [key: string]: StoragePrimitive | StoragePrimitive[] | StorageRecord };

interface StorageRecord {
	[key: string]: StoragePrimitive | StoragePrimitive[] | StorageRecord;
}

interface StorageEntry<TData extends StorageData = StorageData> {
	key: string;
	tier: StorageTier;
	ownerAppId: string;
	data: TData;
	createdAt: number;
	updatedAt: number;
	metadata?: Record<string, string | number | boolean | null>;
}

interface StorageUsage {
	totalBytes: number;
	totalCapacityBytes: number;
	totalEntries: number;
	tiers: Record<StorageTier, { usedBytes: number; capacityBytes: number; entries: number }>;
}

type StorageError =
	| 'PermissionDenied'
	| 'NotFound'
	| 'AlreadyExists'
	| 'CapacityExceeded'
	| 'InvalidTier'
	| 'InvalidKey'
	| 'PersistenceFailed'
	| 'StorageCorrupted'
	| 'UnknownError';

type StorageResult<TData = unknown> = Result<TData, StorageError> & {
	success: boolean;
	error?: StorageError;
};

type StorageGuardResult =
	| { success: true }
	| { success: false; error: StorageError };

interface WriteOptions {
	metadata?: Record<string, string | number | boolean | null>;
	overwrite?: boolean;
	/** 若提供，寫入時以此作為 ownerAppId（用於顯示穩定的擁有者識別） */
	ownerLabel?: string;
}

interface StorageChange {
	tier: StorageTier;
	key: string | null;
	action: 'write' | 'delete' | 'external';
}

interface FileSystemAdapter {
	flush(): StorageResult<void>;
	retryPersistence(): StorageResult<void>;
	onPersistenceError(listener: (tier: StorageTier, error: 'PersistenceFailed' | 'StorageCorrupted') => void): void;
	onDidChange(listener: (change: StorageChange) => void): () => void;
	read<TData extends StorageData>(appId: string, tier: StorageTier, key: string): StorageResult<StorageEntry<TData>>;
	write<TData extends StorageData>(
		appId: string,
		tier: StorageTier,
		key: string,
		data: TData,
		options?: WriteOptions
	): StorageResult<StorageEntry<TData>>;
	delete(appId: string, tier: StorageTier, key: string): StorageResult<string>;
	list(appId: string, tier?: StorageTier): StorageResult<StorageEntry[]>;
	listByPrefix(appId: string, tier: StorageTier, prefix: string): StorageResult<StorageEntry[]>;
	exists(appId: string, tier: StorageTier, key: string): StorageResult<boolean>;
	usage(appId: string): StorageResult<StorageUsage>;
	getTierInfo(appId?: string): StorageResult<{
		totalCapacityBytes: number;
		tiers: Array<{
			name: string;
			capacityBytes: number;
			usedBytes: number;
			entries: number;
			tags: string[];
			access: Record<string, { read: boolean; write: boolean; delete: boolean; list: boolean }>;
		}>;
	}>;
	configureCapacity(appId: string, tier: StorageTier, capacity: number): StorageResult<number>;
}

interface FileSystemOptions {
	totalCapacity?: number;
	tierCapacities?: Partial<Record<StorageTier, number>>;
	tiers?: Record<StorageTier, StorageTierDefinition>;
	persistenceKey?: string;
}

const DEFAULT_STORAGE_TIERS: StorageTier[] = ['sys', 'app', 'user', 'cache'];
const SYSTEM_PRIVATE_CONSENT_KEY = 'app-consents-v1';
const SYSTEM_PRIVATE_LOCAL_APPS_KEY = 'local-app-packages-v1';

const DEFAULT_TOTAL_CAPACITY = STORAGE_TOTAL_CAPACITY;

const DEFAULT_TIER_CAPACITIES: Record<StorageTier, number> = { ...STORAGE_TIER_CAPACITIES };

function makeStoragePermission(action: 'read' | 'write' | 'delete' | 'list', tier: StorageTier): string {
	return Permissions.fileAction(action, tier);
}

function isStorageRecord(value: StorageData): value is StorageRecord {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function cloneStorageData<TData extends StorageData>(value: TData): TData {
	if (typeof structuredClone === 'function') {
		return structuredClone(value);
	}

	return JSON.parse(JSON.stringify(value)) as TData;
}

function isValidKey(key: string): boolean {
	return key.trim().length > 0 && !key.includes('..');
}

const textEncoder = new TextEncoder();

function utf8ByteLength(str: string): number {
	return textEncoder.encode(str).length;
}

function calculateDataByteSize(data: StorageData): number {
	return utf8ByteLength(JSON.stringify(data));
}

function calculateEntryByteSize(entry: StorageEntry): number {
	let size = utf8ByteLength(entry.key);
	size += utf8ByteLength(entry.ownerAppId);
	size += utf8ByteLength(entry.tier);
	size += calculateDataByteSize(entry.data);
	if (entry.metadata) {
		size += utf8ByteLength(JSON.stringify(entry.metadata));
	}
	size += 16; // createdAt + updatedAt (two 8-byte timestamps)
	return size;
}

class WebFileSystemAdapter implements FileSystemAdapter {
	private readonly kernel: Kernel;
	private readonly totalCapacity: number;
	private readonly tierCapacities: Record<StorageTier, number>;
	private readonly tierDefinitions: Record<StorageTier, StorageTierDefinition>;
	private readonly storage = new Map<StorageTier, Map<string, StorageEntry>>();
	private readonly persistenceKey: string | null;
	private readonly tierNames: StorageTier[];
	private readonly pendingPersistence = new Set<StorageTier>();
	private readonly changeListeners = new Set<(change: StorageChange) => void>();
	private readonly blockedTiers = new Map<StorageTier, 'PersistenceFailed' | 'StorageCorrupted'>();
	private readonly persistenceErrors = new Map<StorageTier, 'PersistenceFailed' | 'StorageCorrupted'>();
	private persistenceErrorListener?: (tier: StorageTier, error: 'PersistenceFailed' | 'StorageCorrupted') => void;
	private persistTimer: ReturnType<typeof setTimeout> | null = null;
	/** 增量記錄每個 tier 的已用位元組數，避免每次寫入時全量掃描 */
	private readonly tierUsedBytes: Record<StorageTier, number>;
	private totalUsedBytes = 0;

	constructor(kernel: Kernel, options: FileSystemOptions = {}) {
		this.kernel = kernel;
		this.totalCapacity = options.totalCapacity ?? DEFAULT_TOTAL_CAPACITY;
		this.tierNames = Array.from(new Set<StorageTier>([
			...DEFAULT_STORAGE_TIERS,
			...(options.tiers ? Object.keys(options.tiers) : []),
		]));
		const configuredTierCapacities = Object.fromEntries(
			Object.entries(options.tiers ?? {}).map(([tier, definition]) => [tier, definition.capacity ?? options.tierCapacities?.[tier] ?? DEFAULT_TIER_CAPACITIES[tier] ?? 0])
		) as Record<StorageTier, number>;
		this.tierCapacities = Object.fromEntries(
			Object.entries({
				...DEFAULT_TIER_CAPACITIES,
				...options.tierCapacities,
				...configuredTierCapacities,
			}).map(([tier, capacity]) => [tier, capacity ?? 0])
		) as Record<StorageTier, number>;
		this.tierDefinitions = {} as Record<StorageTier, StorageTierDefinition>;
		for (const tier of this.tierNames) {
			this.tierDefinitions[tier] = options.tiers?.[tier] ?? {};
		}
		this.persistenceKey = options.persistenceKey ?? 'sentryos:fs';
		this.tierUsedBytes = Object.fromEntries(this.tierNames.map(tier => [tier, 0])) as Record<StorageTier, number>;

		for (const tier of this.tierNames) {
			this.storage.set(tier, new Map());
		}

		this.loadFromStorage();
		if (typeof window !== 'undefined') {
			window.addEventListener('pagehide', this.flushPendingPersistence);
		}
	}

	private readonly flushPendingPersistence = (): void => {
		this.flush();
	};

	onPersistenceError(listener: (tier: StorageTier, error: 'PersistenceFailed' | 'StorageCorrupted') => void): void {
		this.persistenceErrorListener = listener;
		for (const [tier, error] of this.persistenceErrors) listener(tier, error);
	}

	onDidChange(listener: (change: StorageChange) => void): () => void {
		if (!this.changeListeners.size && typeof window !== 'undefined') {
			window.addEventListener('storage', this.notifyExternalChange);
		}
		this.changeListeners.add(listener);
		return () => {
			this.changeListeners.delete(listener);
			if (!this.changeListeners.size && typeof window !== 'undefined') {
				window.removeEventListener('storage', this.notifyExternalChange);
			}
		};
	}

	private readonly notifyExternalChange = (event: StorageEvent): void => {
		if (!this.persistenceKey) return;
		let storageUnavailable = false;
		try {
			if (event.storageArea !== localStorage) return;
		} catch (error) {
			console.error('[FileSystem] Cannot inspect external storage change:', error);
			storageUnavailable = true;
		}
		if (event.key === null) {
			for (const tier of this.tierNames) this.notifyChange({ tier, key: null, action: 'external' });
			return;
		}
		const prefix = `${this.persistenceKey}:`;
		if (!event.key.startsWith(prefix)) return;
		const tier = event.key.slice(prefix.length);
		if (!this.tierNames.includes(tier)) return;
		if (storageUnavailable) {
			this.notifyChange({ tier, key: null, action: 'external' });
			return;
		}
		const parse = (raw: string | null): Map<string, string | undefined> => {
			const entries: unknown = raw === null ? [] : JSON.parse(raw);
			if (!Array.isArray(entries)) throw new Error('Invalid storage snapshot');
			const result = new Map<string, string | undefined>();
			for (const entry of entries) {
				if (!entry || typeof entry !== 'object' || typeof entry.key !== 'string' ||
					typeof entry.ownerAppId !== 'string' || entry.tier !== tier ||
					typeof entry.createdAt !== 'number' || typeof entry.updatedAt !== 'number' ||
					!('data' in entry) || result.has(entry.key)) throw new Error('Invalid storage entry');
				result.set(entry.key, JSON.stringify(entry.data));
			}
			return result;
		};
		try {
			const before = parse(event.oldValue);
			const after = parse(event.newValue);
			for (const key of new Set([...before.keys(), ...after.keys()])) {
				if (before.has(key) !== after.has(key) || before.get(key) !== after.get(key)) {
					this.notifyChange({ tier, key, action: 'external' });
				}
			}
		} catch (error) {
			console.error(`[FileSystem] Cannot compare external storage changes for '${tier}':`, error);
			this.notifyChange({ tier, key: null, action: 'external' });
		}
	};

	private notifyChange(change: StorageChange): void {
		if (!this.changeListeners.size) return;
		const listeners = [...this.changeListeners];
		queueMicrotask(() => {
			for (const listener of listeners) {
				if (!this.changeListeners.has(listener)) continue;
				try {
					listener(change);
				} catch (error) {
					console.error('[FileSystem] Change listener failed:', error);
				}
			}
		});
	}

	private reportPersistenceError(tier: StorageTier, error: 'PersistenceFailed' | 'StorageCorrupted'): void {
		const previous = this.persistenceErrors.get(tier);
		this.persistenceErrors.set(tier, error);
		if (previous !== error) this.persistenceErrorListener?.(tier, error);
	}

	flush(): StorageResult<void> {
		if (this.persistTimer !== null) {
			clearTimeout(this.persistTimer);
			this.persistTimer = null;
		}
		let failed = false;
		for (const tier of this.pendingPersistence) {
			try {
				const tierMap = this.storage.get(tier);
				if (!tierMap) continue;
				const entries = Array.from(tierMap.values());
				localStorage.setItem(`${this.persistenceKey}:${tier}`, JSON.stringify(entries));
				this.pendingPersistence.delete(tier);
				this.persistenceErrors.delete(tier);
			} catch (error) {
				failed = true;
				console.error(`[FileSystem] Failed to persist storage tier '${tier}'`, error);
				this.reportPersistenceError(tier, 'PersistenceFailed');
			}
		}
		return failed ? { success: false, error: 'PersistenceFailed' } : { success: true };
	}

	retryPersistence(): StorageResult<void> {
		for (const tier of Array.from(this.blockedTiers.keys())) this.loadTier(tier);
		const blocked = this.blockedTiers.values().next().value;
		if (blocked) return { success: false, error: blocked };
		return this.flush();
	}

	private get permissions() { return this.kernel.resolve('permissions'); }

	read<TData extends StorageData>(appId: string, tier: StorageTier, key: string): StorageResult<StorageEntry<TData>> {
		const entry = this.getEntry<TData>(appId, 'read', tier, key);
		if (!entry.success) {
			return entry;
		}

		const currentEntry = entry.data;
		if (!currentEntry) {
			return { success: false, error: 'UnknownError' };
		}

		return {
			success: true,
			data: {
				...currentEntry,
				data: cloneStorageData(currentEntry.data),
			},
		};
	}

	write<TData extends StorageData>(
		appId: string,
		tier: StorageTier,
		key: string,
		data: TData,
		options: WriteOptions = {}
	): StorageResult<StorageEntry<TData>> {
		const guard = this.validateOperation(appId, 'write', tier, key);
		if (!guard.success) {
			return { success: false, error: guard.error };
		}

		const tierStorage = this.storage.get(tier)!;
		const existingEntry = tierStorage.get(key) as StorageEntry<TData> | undefined;
		if (existingEntry && options.overwrite === false) {
			return { success: false, error: 'AlreadyExists' };
		}

		const incomingBytes = calculateDataByteSize(data) + utf8ByteLength(key) + utf8ByteLength(options.ownerLabel ?? appId) + utf8ByteLength(tier) + 16
			+ (options.metadata ? utf8ByteLength(JSON.stringify(options.metadata)) : 0);
		const existingBytes = existingEntry ? calculateEntryByteSize(existingEntry) : 0;
		const netBytes = incomingBytes - existingBytes;
		if (netBytes > 0) {
			const capacityCheck = this.checkCapacity(tier, netBytes);
			if (!capacityCheck.success) {
				return { success: false, error: capacityCheck.error };
			}
		}

		const now = Date.now();
		const nextEntry: StorageEntry<TData> = {
			key,
			tier,
			ownerAppId: existingEntry?.ownerAppId ?? options.ownerLabel ?? appId,
			data: cloneStorageData(data),
			createdAt: existingEntry?.createdAt ?? now,
			updatedAt: now,
			metadata: options.metadata,
		};

		// Update counters after the storage operation succeeds
		tierStorage.set(key, nextEntry);
		this.tierUsedBytes[tier] += netBytes;
		this.totalUsedBytes += netBytes;
		this.persistTier(tier);
		this.notifyChange({ tier, key, action: 'write' });
		return {
			success: true,
			data: {
				...nextEntry,
				data: cloneStorageData(nextEntry.data),
			},
		};
	}

	delete(appId: string, tier: StorageTier, key: string): StorageResult<string> {
		const guard = this.validateOperation(appId, 'delete', tier, key);
		if (!guard.success) {
			return { success: false, error: guard.error };
		}

		const tierStorage = this.storage.get(tier)!;
		const existingEntry = tierStorage.get(key);
		if (!existingEntry) {
			return { success: false, error: 'NotFound' };
		}

		const freedBytes = calculateEntryByteSize(existingEntry);
		// Compute freed bytes before deletion, then update counters after deletion succeeds
		tierStorage.delete(key);
		this.tierUsedBytes[tier] -= freedBytes;
		this.totalUsedBytes -= freedBytes;
		this.persistTier(tier);
		this.notifyChange({ tier, key, action: 'delete' });
		return { success: true, data: key };
	}

	list(appId: string, tier?: StorageTier): StorageResult<StorageEntry[]> {
		if (tier) {
			const tierCheck = this.validateTier(tier);
			if (!tierCheck.success) {
				return { success: false, error: tierCheck.error };
			}

			const access = this.checkTierAccess(appId, 'list', tier);
			if (!access.success) return { success: false, error: access.error };

			return {
				success: true,
				data: this.cloneEntries(Array.from(this.storage.get(tier)!.values()).filter(entry => this.canAccessEntry(appId, tier, entry.key)), this.checkTierAccess(appId, 'read', tier, false).success),
			};
		}

		const entries: StorageEntry[] = [];
		for (const currentTier of this.tierNames) {
			const accessCheck = this.checkTierAccess(appId, 'list', currentTier, false);
			if (!accessCheck.success) {
				continue;
			}
			const blocked = this.blockedTiers.get(currentTier);
			if (blocked) return { success: false, error: blocked };
			entries.push(...this.cloneEntries(Array.from(this.storage.get(currentTier)!.values()).filter(entry => this.canAccessEntry(appId, currentTier, entry.key)), this.checkTierAccess(appId, 'read', currentTier, false).success));
		}

		return { success: true, data: entries };
	}

	listByPrefix(appId: string, tier: StorageTier, prefix: string): StorageResult<StorageEntry[]> {
		const tierCheck = this.validateTier(tier);
		if (!tierCheck.success) {
			return { success: false, error: tierCheck.error };
		}

		const access = this.checkTierAccess(appId, 'list', tier);
		if (!access.success) return { success: false, error: access.error };

		const tierStorage = this.storage.get(tier)!;
		const entries: StorageEntry[] = [];
		for (const [key, entry] of tierStorage) {
			if (key.startsWith(prefix) && this.canAccessEntry(appId, tier, key)) {
				entries.push(entry);
			}
		}

		return { success: true, data: this.cloneEntries(entries, this.checkTierAccess(appId, 'read', tier, false).success) };
	}

	exists(appId: string, tier: StorageTier, key: string): StorageResult<boolean> {
		const guard = this.validateOperation(appId, 'read', tier, key);
		if (!guard.success && guard.error !== 'NotFound') {
			return { success: false, error: guard.error };
		}

		const tierStorage = this.storage.get(tier);
		return { success: true, data: tierStorage?.has(key) ?? false };
	}

	usage(appId: string): StorageResult<StorageUsage> {
		const tiers = {} as Record<StorageTier, { usedBytes: number; capacityBytes: number; entries: number }>;
		let totalBytes = 0;
		let totalEntries = 0;

		for (const tier of this.tierNames) {
			const accessCheck = this.checkTierAccess(appId, 'list', tier, false);
			if (!accessCheck.success) {
				tiers[tier] = { usedBytes: 0, capacityBytes: this.tierCapacities[tier], entries: 0 };
				continue;
			}
			const blocked = this.blockedTiers.get(tier);
			if (blocked) return { success: false, error: blocked };

			const tierMap = this.storage.get(tier)!;
			const tierBytes = this.tierUsedBytes[tier];
			tiers[tier] = { usedBytes: tierBytes, capacityBytes: this.tierCapacities[tier], entries: tierMap.size };
			totalBytes += tierBytes;
			totalEntries += tierMap.size;
		}

		return {
			success: true,
			data: {
				totalBytes,
				totalCapacityBytes: this.totalCapacity,
				totalEntries,
				tiers,
			},
		};
	}

	configureCapacity(appId: string, tier: StorageTier, capacity: number): StorageResult<number> {
		if (!this.permissions.has(appId, Permissions.FILE_ADMIN_CONFIGURE)) {
			return { success: false, error: 'PermissionDenied' };
		}

		const tierCheck = this.validateTier(tier);
		if (!tierCheck.success) {
			return { success: false, error: tierCheck.error };
		}

		if (!Number.isInteger(capacity) || capacity < 0) {
			return { success: false, error: 'UnknownError' };
		}

		this.tierCapacities[tier] = capacity;
		return { success: true, data: capacity };
	}

	private getEntry<TData extends StorageData>(
		appId: string,
		action: 'read' | 'write' | 'delete',
		tier: StorageTier,
		key: string
	): StorageResult<StorageEntry<TData>> {
		const guard = this.validateOperation(appId, action, tier, key);
		if (!guard.success) {
			return { success: false, error: guard.error };
		}

		const entry = this.storage.get(tier)!.get(key) as StorageEntry<TData> | undefined;
		if (!entry) {
			return { success: false, error: 'NotFound' };
		}

		return { success: true, data: entry };
	}

	private validateOperation(
		appId: string,
		action: 'read' | 'write' | 'delete',
		tier: StorageTier,
		key: string
	): StorageGuardResult {
		const tierCheck = this.validateTier(tier);
		if (!tierCheck.success) {
			return tierCheck;
		}

		if (!isValidKey(key)) {
			return { success: false, error: 'InvalidKey' };
		}

		if (!this.canAccessEntry(appId, tier, key)) return { success: false, error: 'PermissionDenied' };
		return this.checkTierAccess(appId, action, tier);
	}

	private canAccessEntry(appId: string, tier: StorageTier, key: string): boolean {
		return tier !== 'sys' || (key !== SYSTEM_PRIVATE_CONSENT_KEY && key !== SYSTEM_PRIVATE_LOCAL_APPS_KEY)
			|| appId === this.kernel.get('systemAppId');
	}

	private validateTier(tier: StorageTier): StorageGuardResult {
		if (!this.storage.has(tier)) {
			return { success: false, error: 'InvalidTier' };
		}
		const blocked = this.blockedTiers.get(tier);
		if (blocked) return { success: false, error: blocked };

		return { success: true };
	}

	private checkCapacity(tier: StorageTier, incomingBytes = 0): StorageGuardResult {
		if (this.totalUsedBytes + incomingBytes > this.totalCapacity) {
			return { success: false, error: 'CapacityExceeded' };
		}

		if (this.tierUsedBytes[tier] + incomingBytes > this.tierCapacities[tier]) {
			return { success: false, error: 'CapacityExceeded' };
		}

		return { success: true };
	}

	private checkTierAccess(appId: string, action: 'read' | 'write' | 'delete' | 'list', tier: StorageTier, audit = true): StorageGuardResult {
		const tierDefinition = this.tierDefinitions[tier] ?? {};
		const role = this.resolveAccessRole(appId);
		const explicitRule = tierDefinition.access?.[appId];
		const roleRule = tierDefinition.access?.[role];
		const wildcardRule = tierDefinition.access?.['*'];
		const resolvedRule = explicitRule ?? roleRule ?? wildcardRule;
		const allowed = resolvedRule?.[action] ?? true;
		if (allowed === false) {
			return { success: false, error: 'PermissionDenied' };
		}

		if (action === 'list' && this.permissions.can(appId, Permissions.FILE_LIST_ALL)) {
			if (audit) this.permissions.has(appId, Permissions.FILE_LIST_ALL);
			return { success: true };
		}

		const permission = makeStoragePermission(action, tier);
		if (!(audit ? this.permissions.has(appId, permission) : this.permissions.can(appId, permission))) {
			return { success: false, error: 'PermissionDenied' };
		}

		return { success: true };
	}

	resolveTierByTag(tag: string): StorageTier | null {
		for (const tier of this.tierNames) {
			const definition = this.tierDefinitions[tier] ?? {};
			if ((definition.tags ?? []).includes(tag)) {
				return tier;
			}
		}
		return null;
	}

	private resolveAccessRole(appId: string): string {
		if (appId === this.kernel.get('systemAppId')) {
			return 'system';
		}
		if (appId.startsWith('plugin_') || this.permissions.can(appId, '*')) {
			return 'plugin';
		}
		if (appId.startsWith('user_') || appId === this.kernel.get('userAppId')) {
			return 'user';
		}
		if (this.permissions.can(appId, Permissions.fileAction('read', 'user'))
			|| this.permissions.can(appId, Permissions.fileAction('write', 'user'))
			|| this.permissions.can(appId, Permissions.fileAction('list', 'user'))
			|| this.permissions.can(appId, Permissions.fileAction('delete', 'user'))
		) {
			return 'user';
		}
		return 'app';
	}

	getTierInfo(appId?: string): StorageResult<{
		totalCapacityBytes: number;
		tiers: Array<{
			name: string;
			capacityBytes: number;
			usedBytes: number;
			entries: number;
			tags: string[];
			access: Record<string, { read: boolean; write: boolean; delete: boolean; list: boolean }>;
		}>;
	}> {
		const tiers = this.tierNames
			.map((tier) => {
				if (appId && !this.checkTierAccess(appId, 'list', tier, false).success) {
					return null;
				}

				const definition = this.tierDefinitions[tier] ?? {};
				const access = Object.fromEntries(
					Object.entries(definition.access ?? {}).map(([role, rule]) => [role, {
						read: rule.read ?? true,
						write: rule.write ?? true,
						delete: rule.delete ?? true,
						list: rule.list ?? true,
					}])
				) as Record<string, { read: boolean; write: boolean; delete: boolean; list: boolean }>;
				return {
					name: tier,
					capacityBytes: this.tierCapacities[tier] ?? 0,
					usedBytes: this.tierUsedBytes[tier] ?? 0,
					entries: this.storage.get(tier)?.size ?? 0,
					tags: definition.tags ?? [],
					access,
				};
			})
			.filter((tier): tier is NonNullable<typeof tier> => tier !== null);

		return {
			success: true,
			data: {
				totalCapacityBytes: this.totalCapacity,
				tiers,
			},
		};
	}

	private cloneEntries(entries: StorageEntry[], includeData: boolean): StorageEntry[] {
		return entries.map(entry => ({
			...entry,
			data: includeData ? cloneStorageData(entry.data) : null,
		}));
	}

	// ── Persistence ────────────────────────────────────────────

	private persistTier(tier: StorageTier): void {
		if (!this.persistenceKey) return;
		this.pendingPersistence.add(tier);
		if (this.persistTimer === null) {
			this.persistTimer = setTimeout(this.flushPendingPersistence, 100);
		}
	}

	private loadFromStorage(): void {
		if (!this.persistenceKey) return;
		for (const tier of this.tierNames) this.loadTier(tier);
	}

	private loadTier(tier: StorageTier): void {
		let raw: string | null;
		try {
			raw = localStorage.getItem(`${this.persistenceKey}:${tier}`);
		} catch (error) {
			this.blockedTiers.set(tier, 'PersistenceFailed');
			console.error(`[FileSystem] Storage tier '${tier}' is unavailable`, error);
			this.reportPersistenceError(tier, 'PersistenceFailed');
			return;
		}
		try {
			const entries: unknown = raw === null ? [] : JSON.parse(raw);
			if (!Array.isArray(entries)) throw new Error('Storage snapshot is not an array');
			const tierMap = new Map<string, StorageEntry>();
			let bytes = 0;
			for (const entry of entries) {
				if (!entry || typeof entry !== 'object' || typeof entry.key !== 'string'
					|| typeof entry.ownerAppId !== 'string' || entry.tier !== tier
					|| typeof entry.createdAt !== 'number' || typeof entry.updatedAt !== 'number'
					|| !('data' in entry) || tierMap.has(entry.key)) {
					throw new Error('Invalid storage entry');
				}
				tierMap.set(entry.key, entry);
				bytes += calculateEntryByteSize(entry);
			}
			this.totalUsedBytes += bytes - this.tierUsedBytes[tier];
			this.storage.set(tier, tierMap);
			this.tierUsedBytes[tier] = bytes;
			this.blockedTiers.delete(tier);
			this.persistenceErrors.delete(tier);
		} catch (error) {
			this.blockedTiers.set(tier, 'StorageCorrupted');
			console.error(`[FileSystem] Invalid storage tier '${tier}'; original data was preserved`, error);
			this.reportPersistenceError(tier, 'StorageCorrupted');
		}
	}
}

export type {
	FileSystemAdapter,
	FileSystemOptions,
	StorageData,
	StorageChange,
	StorageEntry,
	StorageError,
	StorageRecord,
	StorageResult,
	StorageTier,
	StorageUsage,
	WriteOptions,
};

export {
	SYSTEM_PRIVATE_CONSENT_KEY,
	SYSTEM_PRIVATE_LOCAL_APPS_KEY,
	DEFAULT_TIER_CAPACITIES,
	DEFAULT_TOTAL_CAPACITY,
	WebFileSystemAdapter,
	makeStoragePermission,
	isStorageRecord,
	calculateDataByteSize,
	calculateEntryByteSize,
};
