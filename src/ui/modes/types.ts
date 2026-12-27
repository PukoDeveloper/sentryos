import type { TaskbarMode } from '../DesktopShell';

/** 系統 UI 模式識別碼（可透過 customModes 擴充） */
export type SystemUiModeId =
  | 'browser'
  | 'desktop'
  | 'laptop'
  | 'mobile-native'
  | (string & {});

/** Shell 上的 Chrome 插槽位置 */
export type ShellChromeSlot =
  | 'status-bar'
  | 'chrome-top'
  | 'taskbar'
  | 'chrome-bottom'
  | 'system-tray'
  | 'chrome-side';

/** 視窗層的版面留白（為 status bar、taskbar 等預留空間） */
export interface ShellLayoutInsets {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

/** 單一 UI 模式的完整定義 */
export interface SystemUiModeDefinition {
  id: SystemUiModeId;
  label: string;
  description?: string;
  /** 繼承內建或已註冊模式（customModes / registerMode 時可只覆寫差異欄位） */
  extends?: SystemUiModeId;
  /** 套用至 .desktop-shell 的 CSS class */
  rootClass: string;
  /** 啟用的插槽 */
  enabledSlots: ShellChromeSlot[];
  /** 要掛載的 Chrome 元件 ID（依序；taskbar 由 DesktopShell 內建管理） */
  chromeComponents: string[];
  /** 此模式的預設工作列樣式 */
  defaultTaskbarMode?: TaskbarMode;
  /** 視窗層留白 */
  windowInsets?: ShellLayoutInsets;
  /** 是否顯示開始選單 */
  startMenu?: boolean;
  /** 模式專屬功能旗標，供後續擴充（如 systemControls、batteryIndicator） */
  features?: Record<string, boolean>;
}

/** 開機前可設定的 UI 配置（寫入 SystemBootstrapConfig.ui） */
export interface SystemUiConfig {
  /** 開機預設模式 */
  defaultMode?: SystemUiModeId;
  /** 覆寫或擴充內建模式的部分欄位 */
  modeOverrides?: Partial<Record<SystemUiModeId, Partial<SystemUiModeDefinition>>>;
  /** 完全自訂的模式（插件或部署端可註冊） */
  customModes?: Record<string, SystemUiModeDefinition>;
}
