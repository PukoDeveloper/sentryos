import type { SystemUiModeDefinition, SystemUiModeId } from './types';

const BUILTIN_MODES: Record<SystemUiModeId, SystemUiModeDefinition> = {
  browser: {
    id: 'browser',
    label: '瀏覽器模式',
    description: '在瀏覽器分頁中執行，精簡浮動工作列',
    rootClass: 'is-mode-browser',
    enabledSlots: ['taskbar'],
    chromeComponents: ['taskbar'],
    defaultTaskbarMode: 'floating-compact',
    startMenu: true,
    features: { compactChrome: true },
  },
  desktop: {
    id: 'desktop',
    label: '桌上型電腦模式',
    description: '完整桌面體驗，工作列含電源控制',
    rootClass: 'is-mode-desktop',
    enabledSlots: ['taskbar'],
    chromeComponents: ['power-button', 'taskbar'],
    defaultTaskbarMode: 'docked',
    startMenu: true,
    features: { systemControls: true },
  },
  laptop: {
    id: 'laptop',
    label: '筆記型電腦模式',
    description: '桌面體驗加上電池指示與電源控制',
    rootClass: 'is-mode-laptop',
    enabledSlots: ['taskbar'],
    chromeComponents: ['battery-indicator', 'power-button', 'taskbar'],
    defaultTaskbarMode: 'docked',
    startMenu: true,
    features: { batteryIndicator: true },
  },
  'mobile-native': {
    id: 'mobile-native',
    label: '手機原生模式',
    description: '頂部狀態列 + 底部導覽列，適合行動裝置',
    rootClass: 'is-mode-mobile-native',
    enabledSlots: ['status-bar', 'taskbar'],
    chromeComponents: ['status-bar', 'taskbar'],
    defaultTaskbarMode: 'fullwidth',
    windowInsets: { top: 28, bottom: 56 },
    startMenu: false,
    features: { statusBar: true, touchOptimized: true },
  },
};

function mergeMode(
  base: SystemUiModeDefinition,
  override?: Partial<SystemUiModeDefinition>,
): SystemUiModeDefinition {
  if (!override) return { ...base };
  return {
    ...base,
    ...override,
    id: override.id ?? base.id,
    enabledSlots: override.enabledSlots ?? base.enabledSlots,
    chromeComponents: override.chromeComponents ?? base.chromeComponents,
    windowInsets: override.windowInsets ?? base.windowInsets,
    features: { ...base.features, ...override.features },
  };
}

/** 解析 extends 鏈，將父模式設定合併至子模式 */
function resolveExtends(
  def: SystemUiModeDefinition,
  modes: Map<SystemUiModeId, SystemUiModeDefinition>,
  visiting = new Set<SystemUiModeId>(),
): SystemUiModeDefinition {
  if (!def.extends) return def;

  const parent = modes.get(def.extends);
  if (!parent || visiting.has(def.extends)) return def;

  visiting.add(def.extends);
  const resolvedParent = parent.extends
    ? resolveExtends(parent, modes, visiting)
    : parent;
  visiting.delete(def.extends);

  return mergeMode(resolvedParent, { ...def, extends: undefined });
}

function resolveModes(
  overrides?: Partial<Record<SystemUiModeId, Partial<SystemUiModeDefinition>>>,
  customModes?: Record<string, SystemUiModeDefinition>,
): Map<SystemUiModeId, SystemUiModeDefinition> {
  const result = new Map<SystemUiModeId, SystemUiModeDefinition>();

  for (const [id, def] of Object.entries(BUILTIN_MODES)) {
    result.set(id, mergeMode(def, overrides?.[id]));
  }

  if (customModes) {
    for (const [id, def] of Object.entries(customModes)) {
      result.set(id, { ...def, id });
    }
  }

  // 第二輪：解析 extends 繼承
  for (const [id, def] of result) {
    if (def.extends) {
      result.set(id, resolveExtends(def, result));
    }
  }

  return result;
}

export { BUILTIN_MODES, mergeMode, resolveExtends, resolveModes };
