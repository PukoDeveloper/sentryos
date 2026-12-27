import type { Kernel } from '../kernel/Kernel';
import type { StorageTier } from '../storage/FileSystem';
import { Permissions } from '../kernel/constants';
import type { RegisteredApplication } from '../application/ApplicationCatalog';

// ── Path Resolution ────────────────────────────────────────
// 路徑格式: [tier:][@namespace/]filename
//   tier:        sys | app | user | cache（預設 app）
//   @namespace/  跨應用存取（需要 file.cross-app 權限）
//   filename     檔案名稱（支援 / 子目錄）
//
// 範例:
//   "test.json"                → app 層, key = "{storageId}/test.json"
//   "user:doc:readme"          → user 層, key = "{storageId}/doc:readme"
//   "sys:boot-config"          → sys 層, key = "boot-config"（全域，無命名空間）
//   "tag:cache"                → 依照 tag 找到對應分區（不論實際名稱為何）
//   "@terminal/config.json"    → app 層, key = "terminal/config.json"（跨應用）
//   "user:@terminal/data.json" → user 層, key = "terminal/data.json"（跨應用）

interface ResolvedPath {
  tier: StorageTier;
  key: string;
  crossApp: boolean;
  namespace: string;
}

const TIER_PREFIXES: readonly string[] = ['sys:', 'app:', 'user:', 'cache:'];

function resolvePath(path: string, appId: string, fileSystem?: { resolveTierByTag?: (tag: string) => string | null }): ResolvedPath {
  let tier: StorageTier = 'app';
  let remaining = path;

  // 1. 提取 tier 前綴
  for (const prefix of TIER_PREFIXES) {
    if (remaining.startsWith(prefix)) {
      tier = prefix.slice(0, -1) as StorageTier;
      remaining = remaining.slice(prefix.length);
      break;
    }
  }

  if (!remaining) {
    return { tier, key: '', crossApp: false, namespace: appId };
  }

  const bareTier = ['sys', 'app', 'user', 'cache'].find((candidate) => remaining === candidate);
  if (bareTier) {
    tier = bareTier as StorageTier;
    remaining = '';
    return { tier, key: '', crossApp: false, namespace: appId };
  }

  if (remaining.startsWith('tag:')) {
    const tagName = remaining.slice(4);
    const resolvedTier = fileSystem?.resolveTierByTag?.(tagName) ?? null;
    if (resolvedTier) {
      return { tier: resolvedTier, key: '', crossApp: false, namespace: appId };
    }
  }

  // 2. 提取跨應用命名空間 (@appId/)
  let namespace = appId;
  let crossApp = false;

  if (remaining.startsWith('@')) {
    const slashIdx = remaining.indexOf('/');
    if (slashIdx > 1) {
      namespace = remaining.slice(1, slashIdx);
      remaining = remaining.slice(slashIdx + 1);
      crossApp = true;
    }
  }

  // 3. 建立最終 key（sys / user 層是全域共享的，不加命名空間前綴）
  const key = (tier === 'sys' || tier === 'user')
    ? (crossApp ? `${namespace}/${remaining}` : remaining)
    : `${namespace}/${remaining}`;

  return { tier, key, crossApp, namespace };
}

function stripNamespaceFromKey(key: string, namespace: string, tier: StorageTier): string {
  if (tier === 'sys' || tier === 'user') return key;
  const prefix = namespace + '/';
  return key.startsWith(prefix) ? key.slice(prefix.length) : key;
}

export function registerStorageApi(kernel: Kernel): void {
  const runtimeRegistry = kernel.resolve('runtimeRegistry');
  const permissions = kernel.resolve('permissions');
  const fileSystem = kernel.resolve('fileSystem');
  const catalogApps = kernel.get('catalogApps');

  /** 用 appDefId 查出穩定的 manifestId，作為儲存命名空間 */
  function resolveStorageId(appDefId: string): string {
    const entry = catalogApps.find((a: RegisteredApplication) => a.appId === appDefId);
    return entry?.manifestId ?? appDefId;
  }

  runtimeRegistry.registerApi('storageApi', ({ process }) => {
    const appId = process.processAppId;           // 權限檢查用
    const storageId = resolveStorageId(process.appDefId);  // 儲存命名空間用

    function checkCrossApp(resolved: ResolvedPath): string | null {
      if (resolved.crossApp && resolved.tier !== 'user' && !permissions.has(appId, Permissions.FILE_CROSS_APP)) {
        return 'PermissionDenied';
      }
      return null;
    }

    function getTierPolicy(tierName: string): { read: boolean; write: boolean; delete: boolean; list: boolean } | null {
      const tierInfo = fileSystem.getTierInfo();
      if (!tierInfo.success) {
        return null;
      }
      const tierDefinition = tierInfo.data?.tiers.find((tier) => tier.name === tierName);
      if (!tierDefinition) {
        return null;
      }

      const explicitRule = tierDefinition.access?.[appId];
      const roleRule = tierDefinition.access?.['user'] || tierDefinition.access?.['plugin'] || tierDefinition.access?.['app'];
      const wildcardRule = tierDefinition.access?.['*'];
      const resolvedRule = explicitRule ?? roleRule ?? wildcardRule;

      return resolvedRule ? {
        read: resolvedRule.read ?? true,
        write: resolvedRule.write ?? true,
        delete: resolvedRule.delete ?? true,
        list: resolvedRule.list ?? true,
      } : null;
    }

    function checkTierAccess(resolved: ResolvedPath, action: 'read' | 'write' | 'delete' | 'list'): string | null {
      const policy = getTierPolicy(resolved.tier);
      if (!policy) {
        return null;
      }
      const allowed = policy[action];
      if (allowed === false) {
        return 'PermissionDenied';
      }
      return null;
    }

    function sanitizeTierList(tiers: ReturnType<typeof fileSystem.getTierInfo>['data']): ReturnType<typeof fileSystem.getTierInfo>['data'] {
      if (!tiers) {
        return tiers;
      }
      return {
        ...tiers,
        tiers: tiers.tiers.filter((tier) => {
          const policy = getTierPolicy(tier.name);
          return policy ? (policy.list ?? true) : true;
        }),
      };
    }

    return {
      readFile: (path: string) => {
        const resolved = resolvePath(path, storageId, fileSystem as unknown as { resolveTierByTag?: (tag: string) => string | null });
        const err = checkCrossApp(resolved) ?? checkTierAccess(resolved, 'read');
        if (err) return { success: false, error: err };

        const result = fileSystem.read(appId, resolved.tier, resolved.key);
        if (result.success && result.data) {
          result.data = {
            ...result.data,
            key: stripNamespaceFromKey(result.data.key, resolved.namespace, resolved.tier),
          };
        }
        return result;
      },

      writeFile: (path: string, data: unknown, options?: Record<string, unknown>) => {
        const resolved = resolvePath(path, storageId, fileSystem as unknown as { resolveTierByTag?: (tag: string) => string | null });
        const err = checkCrossApp(resolved) ?? checkTierAccess(resolved, 'write');
        if (err) return { success: false, error: err };

        const result = fileSystem.write(appId, resolved.tier, resolved.key, data as any, { ...options, ownerLabel: storageId });
        if (result.success && result.data) {
          result.data = {
            ...result.data,
            key: stripNamespaceFromKey(result.data.key, resolved.namespace, resolved.tier),
          };
        }
        return result;
      },

      deleteFile: (path: string) => {
        const resolved = resolvePath(path, storageId, fileSystem as unknown as { resolveTierByTag?: (tag: string) => string | null });
        const err = checkCrossApp(resolved) ?? checkTierAccess(resolved, 'delete');
        if (err) return { success: false, error: err };

        return fileSystem.delete(appId, resolved.tier, resolved.key);
      },

      listFiles: (path?: string) => {
        const resolved = resolvePath(path || '', storageId, fileSystem as unknown as { resolveTierByTag?: (tag: string) => string | null });
        const err = checkCrossApp(resolved) ?? checkTierAccess(resolved, 'list');
        if (err) return { success: false, error: err };

        const result = fileSystem.listByPrefix(appId, resolved.tier, resolved.key);
        if (result.success && result.data) {
          result.data = result.data.map(entry => ({
            ...entry,
            key: stripNamespaceFromKey(entry.key, resolved.namespace, resolved.tier),
          }));
        }
        return result;
      },

      fileExists: (path: string) => {
        const resolved = resolvePath(path, storageId, fileSystem as unknown as { resolveTierByTag?: (tag: string) => string | null });
        const err = checkCrossApp(resolved) ?? checkTierAccess(resolved, 'read');
        if (err) return { success: false, error: err };

        return fileSystem.exists(appId, resolved.tier, resolved.key);
      },

      storageUsage: () => {
        if (!permissions.has(appId, Permissions.STORAGE_USAGE)) {
          return { success: false, error: 'PermissionDenied' };
        }
        return fileSystem.usage(appId);
      },

      listAllFiles: (tier?: string) => {
        if (!permissions.has(appId, Permissions.FILE_LIST_ALL)) {
          return { success: false, error: 'PermissionDenied' };
        }
        if (tier) {
          const resolved = resolvePath(tier, storageId, fileSystem as unknown as { resolveTierByTag?: (tag: string) => string | null });
          const err = checkCrossApp(resolved) ?? checkTierAccess(resolved, 'list');
          if (err) return { success: false, error: err };
        }
        return fileSystem.list(appId, tier as StorageTier | undefined);
      },

      getStorageTiers: () => {
        const tierInfo = fileSystem.getTierInfo(appId);
        if (!tierInfo.success) {
          return tierInfo;
        }
        return { success: true, data: sanitizeTierList(tierInfo.data) };
      },
    };
  }, ['file', 'storage'], 'storage');
}
