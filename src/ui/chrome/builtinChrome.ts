import type { ShellChromeComponent, ShellChromeContext } from './types';
import type { ShellChromeSlot } from '../modes/types';

/** 佔位用頂部狀態列（手機原生模式），後續可替換為完整實作 */
function createStatusBarChrome(): ShellChromeComponent {
  let root: HTMLDivElement | null = null;
  let clockTimer: number | null = null;

  return {
    id: 'status-bar',
    slot: 'status-bar' as ShellChromeSlot,
    order: 0,
    mount(ctx: ShellChromeContext) {
      root = document.createElement('div');
      root.className = 'shell-chrome-status-bar';
      root.dataset.chromeId = 'status-bar';
      root.innerHTML = `
        <span class="shell-chrome-status-bar-time"></span>
        <span class="shell-chrome-status-bar-icons">
          <span class="shell-chrome-status-bar-signal" aria-hidden="true">📶</span>
          <span class="shell-chrome-status-bar-wifi" aria-hidden="true">📡</span>
          <span class="shell-chrome-status-bar-battery" aria-hidden="true">🔋</span>
        </span>
      `;
      const timeEl = root.querySelector('.shell-chrome-status-bar-time');
      if (timeEl) {
        const update = () => {
          timeEl.textContent = new Date().toLocaleTimeString(ctx.locale, {
            hour: '2-digit',
            minute: '2-digit',
          });
        };
        update();
        clockTimer = window.setInterval(update, 30_000);
      }
      ctx.slot.appendChild(root);
      return root;
    },
    unmount() {
      if (clockTimer !== null) {
        window.clearInterval(clockTimer);
        clockTimer = null;
      }
      root = null;
    },
  };
}

/** 佔位用電池指示器（筆電模式），掛載於工作列系統匣 */
function createBatteryIndicatorChrome(): ShellChromeComponent {
  let root: HTMLDivElement | null = null;

  return {
    id: 'battery-indicator',
    slot: 'taskbar',
    order: 5,
    mount(_ctx: ShellChromeContext) {
      root = document.createElement('div');
      root.className = 'shell-chrome-battery';
      root.dataset.chromeId = 'battery-indicator';
      root.innerHTML = `
        <span class="shell-chrome-battery-icon" aria-hidden="true">🔋</span>
        <span class="shell-chrome-battery-level">100%</span>
      `;
      return root;
    },
    unmount() {
      root = null;
    },
  };
}

/** 電源按鈕（桌面/筆電模式，掛載於工作列系統匣、時鐘左側） */
function createPowerButtonChrome(): ShellChromeComponent {
  let root: HTMLButtonElement | null = null;

  return {
    id: 'power-button',
    slot: 'taskbar',
    order: 20,
    mount(ctx: ShellChromeContext) {
      root = document.createElement('button');
      root.type = 'button';
      root.className = 'shell-chrome-power-btn';
      root.dataset.chromeId = 'power-button';
      root.title = '電源';
      root.setAttribute('aria-label', '電源');
      root.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M8 1v5M5.5 2.5a5.5 5.5 0 1 0 5 0"/>
        </svg>
      `;
      root.addEventListener('click', () => {
        ctx.resolve('systemAlert').show({
          code: 'SYSTEM_ERROR',
          title: '電源',
          body: '電源選單功能即將推出',
        });
      });
      return root;
    },
    unmount() {
      root = null;
    },
  };
}

/**
 * 工作列系統匣擴充圖示（掛載至 taskbar 右側 tray，插入內建時鐘左側）。
 * 時鐘由 DesktopShell 管理，此元件僅提供額外圖示插槽。
 */
function createSystemTrayChrome(): ShellChromeComponent {
  let root: HTMLDivElement | null = null;

  return {
    id: 'system-tray',
    slot: 'taskbar',
    order: 0,
    mount(_ctx: ShellChromeContext) {
      root = document.createElement('div');
      root.className = 'shell-chrome-tray-icons';
      root.dataset.chromeId = 'system-tray';
      root.innerHTML = `
        <span class="shell-chrome-tray-icon shell-chrome-tray-network" title="網路" aria-hidden="true">🌐</span>
        <span class="shell-chrome-tray-icon shell-chrome-tray-volume" title="音量" aria-hidden="true">🔊</span>
      `;
      return root;
    },
    unmount() {
      root = null;
    },
  };
}

/** 工作列由 DesktopShell 直接管理，此元件僅作為註冊佔位 */
function createTaskbarChromePlaceholder(): ShellChromeComponent {
  return {
    id: 'taskbar',
    slot: 'taskbar',
    order: 0,
    mount(_ctx: ShellChromeContext) {},
  };
}

function registerBuiltinChromeComponents(registry: { register(c: ShellChromeComponent): void }): void {
  registry.register(createStatusBarChrome());
  registry.register(createBatteryIndicatorChrome());
  registry.register(createPowerButtonChrome());
  registry.register(createSystemTrayChrome());
  registry.register(createTaskbarChromePlaceholder());
}

export {
  createStatusBarChrome,
  createBatteryIndicatorChrome,
  createPowerButtonChrome,
  createSystemTrayChrome,
  registerBuiltinChromeComponents,
};
