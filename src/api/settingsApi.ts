import type { Kernel } from '../kernel/Kernel';
import type { ThemeSettings, TaskbarMode } from '../ui/DesktopShell';
import { Permissions, Events, BUILTIN_KERNEL_CONSOLE } from '../kernel/constants';

const VALID_TASKBAR_MODES = ['docked', 'fullwidth', 'floating-compact'] as const;

const COLOR_TOKEN_KEYS: (keyof ThemeSettings)[] = [
  'colorSurface', 'colorSurfaceAlt', 'colorSurfaceInput', 'colorSurfaceHover',
  'colorBorder', 'colorBorderFocus',
  'colorText', 'colorTextSecondary',
  'colorAccent', 'colorAccentGlow',
  'colorShadow', 'colorShadowHeavy',
  'colorTaskbar', 'colorTaskbarBorder',
];

function sanitizeTheme(theme: Record<string, unknown>): ThemeSettings {
  const safe: ThemeSettings = {};
  if (typeof theme.wallpaper === 'string') {
    const wp = theme.wallpaper.trim();
    // Block dangerous URI schemes (javascript:, vbscript:, etc.)
    if (/^[a-z]+:/i.test(wp) && !/^https?:\/\/|^data:image\//.test(wp)) {
      // Not a valid URL — only allow if it looks like a CSS value (gradient, color, etc.)
      if (!/^(linear-gradient|radial-gradient|conic-gradient|rgb|hsl|#|none|transparent)/i.test(wp)) {
        // Reject suspicious schemes
      } else {
        safe.wallpaper = wp;
      }
    } else {
      safe.wallpaper = wp;
    }
  }
  if (typeof theme.tint === 'string') safe.tint = theme.tint;
  if (typeof theme.accentPrimary === 'string') safe.accentPrimary = theme.accentPrimary;
  if (typeof theme.accentSecondary === 'string') safe.accentSecondary = theme.accentSecondary;
  if (theme.accentMode === 'dark' || theme.accentMode === 'light') safe.accentMode = theme.accentMode;
  if (typeof theme.taskbarOpacity === 'number') safe.taskbarOpacity = theme.taskbarOpacity;
  if (typeof theme.taskbarMode === 'string' && (VALID_TASKBAR_MODES as readonly string[]).includes(theme.taskbarMode)) safe.taskbarMode = theme.taskbarMode as TaskbarMode;
  if (typeof theme.startMenuWidth === 'number') safe.startMenuWidth = theme.startMenuWidth;
  if (typeof theme.startMenuHeight === 'number') safe.startMenuHeight = theme.startMenuHeight;
  if (typeof theme.startMenuGroupByPackage === 'boolean') safe.startMenuGroupByPackage = theme.startMenuGroupByPackage;
  for (const key of COLOR_TOKEN_KEYS) {
    if (typeof theme[key] === 'string') {
      (safe as any)[key] = theme[key];
    }
  }
  return safe;
}

const SETTINGS_KEY = 'system-theme';
const UI_MODE_SETTINGS_KEY = 'system-ui-mode';
const NOTIFICATION_SETTINGS_KEY = 'notification-settings';
const LANGUAGE_SETTINGS_KEY = 'system-language';
const SETTINGS_TIER = 'sys' as const;

export function registerSettingsApi(kernel: Kernel): void {
  const runtimeRegistry = kernel.resolve('runtimeRegistry');
  const permissions = kernel.resolve('permissions');
  const desktopShell = kernel.resolve('desktopShell');
  const uiModeManager = kernel.resolve('uiModeManager');
  const fileSystem = kernel.resolve('fileSystem');
  const processManager = kernel.resolve('processManager');
  const windowManager = kernel.resolve('windowManager');
  const environmentManager = kernel.resolve('environmentManager');
  const notificationManager = kernel.resolve('notificationManager');
  const languageManager = kernel.resolve('languageManager');
  const eventBus = kernel.resolve('eventBus');
  const systemAppId = kernel.get('systemAppId');
  const catalogApps = kernel.get('catalogApps');
  const bootStartTime = kernel.get('bootStartTime');

  function applyAndEmitTheme(safe: ThemeSettings): void {
    desktopShell.applyTheme(safe);
    eventBus.emit(systemAppId, Events.THEME_CHANGED, safe);
  }

  runtimeRegistry.registerApi('settingsApi', ({ process }) => ({
    getTheme: () => {
      if (!permissions.has(process.processAppId, Permissions.SETTINGS_READ)) {
        return { success: false, error: 'PermissionDenied' };
      }
      return { success: true, data: desktopShell.getTheme() };
    },
    applyTheme: (theme: Record<string, unknown>) => {
      if (!permissions.has(process.processAppId, Permissions.SETTINGS_WRITE)) {
        return { success: false, error: 'PermissionDenied' };
      }
      applyAndEmitTheme(sanitizeTheme(theme));
      return { success: true, data: null };
    },
    saveTheme: (theme: Record<string, unknown>) => {
      if (!permissions.has(process.processAppId, Permissions.SETTINGS_WRITE)) {
        return { success: false, error: 'PermissionDenied' };
      }
      const safe = sanitizeTheme(theme);
      applyAndEmitTheme(safe);
      return fileSystem.write(systemAppId, SETTINGS_TIER, SETTINGS_KEY, safe);
    },
    loadSavedTheme: () => {
      if (!permissions.has(process.processAppId, Permissions.SETTINGS_READ)) {
        return { success: false, error: 'PermissionDenied' };
      }
      const result = fileSystem.read(systemAppId, SETTINGS_TIER, SETTINGS_KEY);
      if (result.success && result.data) {
        return { success: true, data: result.data.data };
      }
      return { success: true, data: null };
    },

    // ── UI Mode ──────────────────────────────────────────────
    getUiMode: () => {
      if (!permissions.has(process.processAppId, Permissions.SETTINGS_READ)) {
        return { success: false, error: 'PermissionDenied' };
      }
      const current = uiModeManager.getCurrentMode();
      return { success: true, data: current ? { id: current.id, label: current.label } : null };
    },
    getAvailableUiModes: () => {
      if (!permissions.has(process.processAppId, Permissions.SETTINGS_READ)) {
        return { success: false, error: 'PermissionDenied' };
      }
      return {
        success: true,
        data: uiModeManager.getAvailableModes().map(m => ({
          id: m.id,
          label: m.label,
          description: m.description,
        })),
      };
    },
    applyUiMode: (modeId: string) => {
      if (!permissions.has(process.processAppId, Permissions.SETTINGS_WRITE)) {
        return { success: false, error: 'PermissionDenied' };
      }
      const applied = uiModeManager.applyMode(modeId);
      if (!applied) return { success: false, error: 'InvalidMode' };
      const mode = uiModeManager.getCurrentMode();
      eventBus.emit(systemAppId, Events.UI_MODE_CHANGED, mode);
      return { success: true, data: mode ? { id: mode.id, label: mode.label } : null };
    },
    saveUiMode: (modeId: string) => {
      if (!permissions.has(process.processAppId, Permissions.SETTINGS_WRITE)) {
        return { success: false, error: 'PermissionDenied' };
      }
      const applied = uiModeManager.applyMode(modeId);
      if (!applied) return { success: false, error: 'InvalidMode' };
      const mode = uiModeManager.getCurrentMode();
      eventBus.emit(systemAppId, Events.UI_MODE_CHANGED, mode);
      fileSystem.write(systemAppId, SETTINGS_TIER, UI_MODE_SETTINGS_KEY, { modeId }, { overwrite: true });
      return { success: true, data: mode ? { id: mode.id, label: mode.label } : null };
    },
    loadSavedUiMode: () => {
      if (!permissions.has(process.processAppId, Permissions.SETTINGS_READ)) {
        return { success: false, error: 'PermissionDenied' };
      }
      const result = fileSystem.read(systemAppId, SETTINGS_TIER, UI_MODE_SETTINGS_KEY);
      if (result.success && result.data) {
        return { success: true, data: result.data.data };
      }
      return { success: true, data: null };
    },
    sysinfo: () => {
      if (!permissions.has(process.processAppId, Permissions.SETTINGS_READ)) {
        return { success: false, error: 'PermissionDenied' };
      }
      const allProcs = processManager.getAllProcesses();
      const running = allProcs.filter(p => p.status === 'running').length;
      const windows = windowManager.getOpenWindowSummaries().length;
      const libs = environmentManager.getLibraryIds();
      const cmds = environmentManager.getAllCommands();
      const uptimeMs = Date.now() - bootStartTime;
      const uptimeSec = Math.floor(uptimeMs / 1000);
      const uptimeMin = Math.floor(uptimeSec / 60);
      const uptimeH = Math.floor(uptimeMin / 60);
      return {
        success: true,
        data: {
          uptime: uptimeH > 0
            ? `${uptimeH}h ${uptimeMin % 60}m ${uptimeSec % 60}s`
            : uptimeMin > 0
              ? `${uptimeMin}m ${uptimeSec % 60}s`
              : `${uptimeSec}s`,
          processes: { total: allProcs.length, running },
          windows,
          libraries: libs.length,
          commands: cmds.length,
          apps: catalogApps.length,
        },
      };
    },

    // ── Notification Settings ────────────────────────────────
    getNotificationSettings: () => {
      if (!permissions.has(process.processAppId, Permissions.SETTINGS_READ)) {
        return { success: false, error: 'PermissionDenied' };
      }
      return {
        success: true,
        data: {
          doNotDisturb: notificationManager.doNotDisturb,
          defaultDuration: notificationManager.defaultDuration,
          maxVisible: notificationManager.maxVisible,
        },
      };
    },
    setNotificationSettings: (settings: Record<string, unknown>) => {
      if (!permissions.has(process.processAppId, Permissions.SETTINGS_WRITE)) {
        return { success: false, error: 'PermissionDenied' };
      }
      if (typeof settings.doNotDisturb === 'boolean') {
        notificationManager.doNotDisturb = settings.doNotDisturb;
      }
      if (typeof settings.defaultDuration === 'number') {
        notificationManager.defaultDuration = settings.defaultDuration;
      }
      if (typeof settings.maxVisible === 'number') {
        notificationManager.maxVisible = settings.maxVisible;
      }
      // persist
      const current = {
        doNotDisturb: notificationManager.doNotDisturb,
        defaultDuration: notificationManager.defaultDuration,
        maxVisible: notificationManager.maxVisible,
      };
      fileSystem.write(systemAppId, SETTINGS_TIER, NOTIFICATION_SETTINGS_KEY, current, { overwrite: true });
      return { success: true, data: current };
    },

    // ── Application Catalog ──────────────────────────────────
    getApps: () => {
      if (!permissions.has(process.processAppId, Permissions.SETTINGS_READ)) {
        return { success: false, error: 'PermissionDenied' };
      }
      return {
        success: true,
        data: catalogApps.map(app => ({
          appId: app.appId,
          name: app.name,
          packageName: app.packageName,
          version: app.version,
          description: app.description || '',
          author: app.author || '',
          runtimeType: app.runtimeType,
          permissions: app.permissions,
          maxInstances: app.maxInstances ?? 0,
          autoStart: app.autoStart,
          consentRevocable: app.coreConsentExempt !== true && app.appId !== BUILTIN_KERNEL_CONSOLE && app.appId !== process.appDefId,
        })),
      };
    },
    revokeAppConsent: async (appId: unknown) => {
      if (!permissions.has(process.processAppId, Permissions.MANAGE_PERMISSIONS) ||
          !permissions.has(process.processAppId, Permissions.PROCESS_TERMINATE)) {
        return { success: false, error: 'PermissionDenied' };
      }
      if (typeof appId !== 'string') return { success: false, error: 'InvalidAppId' };
      const app = catalogApps.find(item => item.appId === appId);
      if (!app) return { success: false, error: 'AppNotFound' };
      if (app.coreConsentExempt || appId === BUILTIN_KERNEL_CONSOLE || appId === process.appDefId) {
        return { success: false, error: 'ProtectedApplication' };
      }
      const library = app.runtimeType === 'Library';
      const warning = languageManager.t('installer', library ? 'installer.revoke.library' : 'installer.revoke.app');
      if (!window.confirm(warning)) return { success: false, error: 'Cancelled' };
      const isRunning = () => {
        const current = processManager.get(process.pid);
        return current?.processAppId === process.processAppId && current.status === 'running'
          && permissions.has(process.processAppId, Permissions.MANAGE_PERMISSIONS)
          && permissions.has(process.processAppId, Permissions.PROCESS_TERMINATE);
      };
      try {
        await kernel.resolve('appConsent').revoke(app, isRunning);
      } catch (error) {
        if (error instanceof Error && error.message === 'ProcessNotRunning') {
          return { success: false, error: 'ProcessNotRunning' };
        }
        console.error('[Settings] Cannot revoke application consent:', error);
        return { success: false, error: 'ConsentUnavailable' };
      }
      const launcher = kernel.resolve('applicationLauncher');
      try {
        for (const target of processManager.getByApp(appId)) {
          launcher.terminateApplication(target.processAppId, 'Application consent revoked');
          if (processManager.get(target.pid)) return { success: false, error: 'TerminationFailed' };
        }
      } catch (error) {
        console.error('[Settings] Cannot stop application after consent revocation:', error);
        return { success: false, error: 'TerminationFailed' };
      }
      if (library) setTimeout(() => location.reload(), 0);
      return { success: true, data: { restartRequired: library } };
    },
    getAppProcesses: () => {
      if (!permissions.has(process.processAppId, Permissions.SETTINGS_READ)) {
        return { success: false, error: 'PermissionDenied' };
      }
      const allProcs = processManager.getAllProcesses();
      return {
        success: true,
        data: allProcs.map(p => ({
          pid: p.pid,
          appDefId: p.appDefId,
          type: p.type,
          status: p.status,
        })),
      };
    },

    // ── Language Settings ─────────────────────────────────────
    getLanguage: () => {
      if (!permissions.has(process.processAppId, Permissions.SETTINGS_READ)) {
        return { success: false, error: 'PermissionDenied' };
      }
      return {
        success: true,
        data: {
          current: languageManager.getCurrentLocale(),
          supported: languageManager.getSupportedLocales(),
        },
      };
    },
    setLanguage: (locale: unknown) => {
      if (!permissions.has(process.processAppId, Permissions.SETTINGS_WRITE)) {
        return { success: false, error: 'PermissionDenied' };
      }
      if (typeof locale !== 'string') {
        return { success: false, error: 'InvalidLocale' };
      }
      const changed = languageManager.setLocale(locale);
      if (!changed) {
        return { success: true, data: false };
      }
      // 同步桌面外殼語系
      desktopShell.setLocale(locale, (key: string) => languageManager.t('desktop', key));
      // 同步 Shell Chrome 翻譯（狀態列、系統匣等）
      uiModeManager.refreshChrome();
      windowManager.refreshWindowLabels();
      // 持久化語言設定
      fileSystem.write(systemAppId, SETTINGS_TIER, LANGUAGE_SETTINGS_KEY,
        languageManager.exportSettings(), { overwrite: true });
      return { success: true, data: true };
    },
  }), ['settings'], 'settings');

  // Load saved theme on boot
  const saved = fileSystem.read(systemAppId, SETTINGS_TIER, SETTINGS_KEY);
  if (saved.success && saved.data && typeof saved.data.data === 'object') {
    desktopShell.applyTheme(saved.data.data as ThemeSettings);
  }

  // Load saved notification settings on boot
  const notifSaved = fileSystem.read(systemAppId, SETTINGS_TIER, NOTIFICATION_SETTINGS_KEY);
  if (notifSaved.success && notifSaved.data && typeof notifSaved.data.data === 'object') {
    const ns = notifSaved.data.data as Record<string, unknown>;
    if (typeof ns.doNotDisturb === 'boolean') notificationManager.doNotDisturb = ns.doNotDisturb;
    if (typeof ns.defaultDuration === 'number') notificationManager.defaultDuration = ns.defaultDuration;
    if (typeof ns.maxVisible === 'number') notificationManager.maxVisible = ns.maxVisible;
  }

  // Load saved language settings on boot
  const langSaved = fileSystem.read(systemAppId, SETTINGS_TIER, LANGUAGE_SETTINGS_KEY);
  if (langSaved.success && langSaved.data && typeof langSaved.data.data === 'object') {
    languageManager.importSettings(langSaved.data.data as { locale?: string });
  }
  // Apply loaded language to desktop shell
  desktopShell.setLocale(languageManager.getCurrentLocale(), (key: string) => languageManager.t('desktop', key));
}
