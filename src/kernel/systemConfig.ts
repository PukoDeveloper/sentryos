import type { SystemUiConfig } from '../ui/modes/types';

export type SystemStorageTier = string;

export interface StorageAccessRule {
  read?: boolean;
  write?: boolean;
  delete?: boolean;
  list?: boolean;
}

export interface StorageTierDefinition {
  capacity?: number;
  tags?: string[];
  access?: Record<string, StorageAccessRule>;
}

export interface SystemBootstrapConfig {
  system?: {
    name?: string;
    version?: string;
  };
  storage?: {
    totalCapacity?: number;
    tierCapacities?: Partial<Record<SystemStorageTier, number>>;
    tiers?: Record<SystemStorageTier, StorageTierDefinition>;
  };
  remoteApps?: {
    enabled?: boolean;
    autoLoadOnBoot?: boolean;
    allowCrossOrigin?: boolean;
    manifestUrlsKey?: string;
    settingsKey?: string;
    defaultUrls?: string[];
  };
  permissions?: {
    userDefaultPermissions?: string[];
    pluginPermissions?: string[];
    appTypePermissions?: Partial<Record<'window' | 'console' | 'service' | 'library' | 'plugin', string[]>>;
  };
  quickjs?: {
    executionTimeoutMs?: number;
    memoryLimitBytes?: number;
    maxStackBytes?: number;
  };
  /** 系統 UI 模式配置（開機前設定） */
  ui?: SystemUiConfig;
}

export interface SystemRuntimeMetadata {
  name: string;
  version: string;
}
