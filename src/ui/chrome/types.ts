import type { Kernel, ServiceMap } from '../../kernel/Kernel';
import type { DesktopShell } from '../DesktopShell';
import type { ShellChromeSlot, SystemUiModeDefinition, SystemUiModeId } from '../modes/types';

/** Chrome 元件掛載時可用的上下文 */
export interface ShellChromeContext {
  shell: DesktopShell;
  slot: HTMLElement;
  mode: SystemUiModeId;
  modeDefinition: SystemUiModeDefinition;
  locale: string;
  t: (key: string, pack?: string) => string;
  /** 解析 Kernel 服務（供 Chrome 接入 SystemMonitor、EventBus 等） */
  resolve: <K extends keyof ServiceMap>(key: K) => ServiceMap[K];
  kernel: Kernel;
}

/** 可插拔的 Shell Chrome 元件介面 */
export interface ShellChromeComponent {
  id: string;
  slot: ShellChromeSlot;
  order?: number;
  mount(context: ShellChromeContext): HTMLElement | void;
  unmount?(): void;
  update?(context: ShellChromeContext): void;
}
