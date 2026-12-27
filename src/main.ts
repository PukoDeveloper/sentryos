import '@shoelace-style/shoelace/dist/shoelace.js';
import '@shoelace-style/shoelace/dist/themes/light.css';
import '@shoelace-style/shoelace/dist/themes/dark.css';
import './style.css';
import { bootstrapSystem } from './bootstrap/systemBootstrap';
import { bios } from './ui/Bios';
import { OS_VERSION } from './kernel/constants';
import type { SystemBootstrapConfig } from './kernel/systemConfig';

document.addEventListener('contextmenu', (e) => e.preventDefault());

const systemBootstrapConfig: SystemBootstrapConfig = {
  system: {
    name: 'SentryOS',
    version: OS_VERSION,
  },
  storage: {
    totalCapacity: 16 * 1024 * 1024,
    tierCapacities: {
      sys: 4 * 1024 * 1024,
      app: 6 * 1024 * 1024,
      user: 4 * 1024 * 1024,
      cache: 2 * 1024 * 1024,
    },
    tiers: {
      sys: {
        capacity: 4 * 1024 * 1024,
        tags: ['system', 'sys', 'core'],
        access: {
          user: { read: false, write: false, delete: false, list: false },
          plugin: { read: true, write: true, delete: false, list: true },
        },
      },
      app: {
        capacity: 6 * 1024 * 1024,
        tags: ['app', 'default'],
        access: {
          user: { read: true, write: true, delete: true, list: true },
          plugin: { read: true, write: true, delete: true, list: true },
        },
      },
      user: {
        capacity: 4 * 1024 * 1024,
        tags: ['user', 'personal'],
        access: {
          user: { read: true, write: true, delete: true, list: true },
          plugin: { read: true, write: false, delete: false, list: true },
        },
      },
      cache: {
        capacity: 2 * 1024 * 1024,
        tags: ['cache', 'temporary'],
        access: {
          user: { read: true, write: true, delete: true, list: true },
          plugin: { read: true, write: true, delete: true, list: true },
        },
      },
      plugin: {
        capacity: 2 * 1024 * 1024,
        tags: ['plugin', 'extension'],
        access: {
          user: { read: true, write: false, delete: false, list: true },
          plugin: { read: true, write: true, delete: true, list: true },
        },
      },
    },
  },
  remoteApps: {
    enabled: true,
    autoLoadOnBoot: true,
    allowCrossOrigin: false,
    manifestUrlsKey: 'remote-app-urls',
    settingsKey: 'remote-app-settings',
    defaultUrls: [],
  },
  permissions: {
    userDefaultPermissions: undefined,
    pluginPermissions: ['*'],
    appTypePermissions: {
      window: ['window.create'],
      console: ['console.write', 'console.read'],
      service: ['service.publish-health'],
      library: ['env.library.load'],
      plugin: ['*'],
    },
  },
  ui: {
    // 開機預設 UI 模式：'browser' | 'desktop' | 'laptop' | 'mobile-native' | 自訂 ID
    defaultMode: 'desktop',
    // 覆寫內建模式的部分設定（例如調整 windowInsets）
    // modeOverrides: { 'mobile-native': { windowInsets: { top: 32, bottom: 60 } } },
    // 完全自訂模式（可 extends 繼承內建模式）
    // customModes: {
    //   kiosk: {
    //     id: 'kiosk',
    //     extends: 'desktop',
    //     label: 'Kiosk 模式',
    //     rootClass: 'is-mode-kiosk',
    //     enabledSlots: ['taskbar'],
    //     chromeComponents: ['taskbar'],
    //     startMenu: false,
    //   },
    // },
  },
};

bootstrapSystem(systemBootstrapConfig).catch((error) => {
  console.error('[BOOT] [CRITICAL] Fatal boot error', error);
  const details = error instanceof Error
    ? [`${error.message}`, ...(error.stack?.split('\n').slice(1, 6).map(l => `  ${l.trim()}`) ?? [])]
    : [String(error)];
  bios.showErrorScreen('系統啟動時發生未預期的嚴重錯誤', details, [
    { label: '重新啟動系統', handler: () => location.reload() },
  ]);
});
