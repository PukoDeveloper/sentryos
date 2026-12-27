import { initializeQuickJS } from '../runtime/QuickJsInit';
import { ScriptRuntime } from '../runtime/ScriptRuntime';
import { RuntimeRegistry } from '../runtime/RuntimeRegistry';
import { PermissionsManager } from '../permissions/PermissionsManager';
import { EventBus } from '../events/EventBus';
import { ApplicationManager, type Application } from '../application/ApplicationManager';
import { ProcessManager } from '../process/ProcessManager';
import { loadApplicationCatalog, loadRemoteApplicationCatalog, type RegisteredApplication, type OsRejectedApp } from '../application/ApplicationCatalog';
import { AppInstaller } from '../application/AppInstaller';
import { AppConsent } from '../application/AppConsent';
import { loadLocalApplications } from '../application/LocalApplicationInstaller';
import { WebFileSystemAdapter } from '../storage/FileSystem';
import { WindowManager } from '../window/WindowManager';
import { EnvironmentManager } from '../environment/EnvironmentManager';
import { DesktopShell } from '../ui/DesktopShell';
import { SystemUiModeManager } from '../ui/modes/SystemUiModeManager';
import { NotificationManager } from '../notification/NotificationManager';
import { SystemMonitor } from '../monitor/SystemMonitor';
import { SystemAlert } from '../notification/SystemAlert';
import { KernelConsole } from '../console/KernelConsole';
import { AllowlistNetworkManager } from '../network/AllowlistNetworkManager';
import { SystemRegistry } from '../registry/SystemRegistry';
import { DialogManager } from '../dialog/DialogManager';
import { ApplicationLauncher } from '../application/ApplicationLauncher';
import { ClipboardManager } from '../clipboard/ClipboardManager';
import { AudioManager } from '../audio/AudioManager';
import { Kernel } from '../kernel/Kernel';
import { registerAllHostApis } from '../api';
import { bios } from '../ui/Bios';
import { lockScreen } from '../ui/LockScreen';
import { AuthProvider } from '../auth/AuthProvider';
import { Events, USER_DEFAULT_PERMISSIONS, BUILTIN_KERNEL_CONSOLE, OS_VERSION } from '../kernel/constants';
import { PluginManager } from '../plugin/PluginManager';
import { LanguageManager } from '../language/LanguageManager';
import { desktopShellPack, systemAlertPack, bootstrapPack, kernelConsolePack, appInstallerPack, backupPack } from '../language/systemPacks';
import type { SystemBootstrapConfig } from '../kernel/systemConfig';

// ── Boot log buffer (for error screen) ──────────────────────────
const bootLog: string[] = [];
const originalLog = bios.log.bind(bios);
function bufferedLog(source: string, level: Parameters<typeof bios.log>[1], message: string): void {
  bootLog.push(`[${source}] [${level}] ${message}`);
  originalLog(source, level, message);
}

// ── System-level error: show BIOS error screen ──────────────────
function bootT(kernel: Kernel | undefined, key: string, fallback: string): string {
  try {
    if (kernel) {
      const lm = kernel.resolve('languageManager') as LanguageManager;
      return lm.t('bootstrap', key);
    }
  } catch { /* languageManager may not be available yet */ }
  return fallback;
}

function showSystemError(title: string, error?: unknown, kernel?: Kernel): void {
  const restartLabel = bootT(kernel, 'boot.btn.restart', '重新啟動系統');

  const details = [...bootLog];
  if (error instanceof Error) {
    details.push('', `[CRITICAL] ${error.message}`);
    if (error.stack) {
      for (const line of error.stack.split('\n').slice(1, 6)) {
        details.push(`  ${line.trim()}`);
      }
    }
  } else if (error !== undefined) {
    details.push('', `[CRITICAL] ${String(error)}`);
  }

  bios.destroyBootTerminal();
  bios.showErrorScreen(title, details, [
    { label: restartLabel, handler: () => location.reload() },
  ]);
}

// ── Bootstrap ───────────────────────────────────────────────────
async function bootstrapSystem(config: SystemBootstrapConfig = {}): Promise<void> {
  const pluginPermissions = config.permissions?.pluginPermissions ?? ['*'];
  const appTypePermissions = config.permissions?.appTypePermissions ?? {};

  bios.createBootTerminal();
  bios.init();
  bufferedLog('BOOT', 'INFO', 'Preparing core services');

  // 1. Initialize kernel & core services
  let kernel: Kernel;
  try {
    kernel = await initializeCore(config);
  } catch (err) {
    showSystemError('核心服務初始化失敗', err);
    return;
  }

  const desktopShell = kernel.resolve('desktopShell');
  const appManager = kernel.resolve('appManager');

  // 1.5. Destroy boot terminal and show lock screen before the desktop mounts
  bios.destroyBootTerminal();
  {
    const envManager = kernel.resolve('environmentManager');
    const networkManager = kernel.resolve('networkManager');
    const authProvider = new AuthProvider(envManager, networkManager);
    await authProvider.loadConfig();
    const authResult = await lockScreen.show(authProvider);
    if (!authProvider.endpoint) throw new Error('Authenticated without an authentication endpoint');
    kernel.set('loginUser', authResult.username);
    kernel.set('loginSubject', authResult.subject ?? null);
    kernel.set('loginEndpoint', authProvider.endpoint);
    kernel.set('userKey', authResult.userkey);
  }

  // 2. Load application catalog
  let catalogApps: RegisteredApplication[];
  let allRejectedApps: OsRejectedApp[] = [];
  try {
    const catalogResult = await loadApplicationCatalog();
    if (!catalogResult.success || !catalogResult.data) {
      showSystemError(bootT(kernel, 'boot.catalogLoadFailed', '應用程式目錄載入失敗'), catalogResult.error ?? 'UnknownError', kernel);
      return;
    }
    catalogApps = catalogResult.data.apps;
    allRejectedApps = catalogResult.data.rejected;
  } catch (err) {
    showSystemError(bootT(kernel, 'boot.catalogLoadFailed', '應用程式目錄載入失敗'), err, kernel);
    return;
  }

  // 2.5. Load remote apps from persisted URL list
  {
    const fileSystem = kernel.resolve('fileSystem');
    const systemAppId = kernel.get('systemAppId');
    const remoteConfig = config.remoteApps ?? {};
    const enabled = remoteConfig.enabled !== false;
    const autoLoad = remoteConfig.autoLoadOnBoot !== false;
    const settingsKey = remoteConfig.settingsKey ?? 'remote-app-settings';
    const urlsKey = remoteConfig.manifestUrlsKey ?? 'remote-app-urls';
    const defaultUrls = remoteConfig.defaultUrls ?? [];

    if (enabled && autoLoad) {
      const settingsResult = fileSystem.read(systemAppId, 'sys', settingsKey);
      const settings = settingsResult.success && settingsResult.data ? (settingsResult.data.data as { allowCrossOrigin?: boolean } | undefined) : undefined;
      const allowCrossOrigin = settings?.allowCrossOrigin ?? remoteConfig.allowCrossOrigin ?? false;
      const urlsResult = fileSystem.read(systemAppId, 'sys', urlsKey);
      const persistedUrls = urlsResult.success && urlsResult.data ? (urlsResult.data.data as string[] | undefined) ?? [] : [];
      const remoteUrls = (persistedUrls.length > 0 ? persistedUrls : defaultUrls).filter(Boolean);

      if (remoteUrls.length > 0) {
        try {
          const remoteResult = await loadRemoteApplicationCatalog(remoteUrls as string[], { allowCrossOrigin });
          if (remoteResult.success && remoteResult.data) {
            catalogApps = [...catalogApps, ...remoteResult.data.apps];
            allRejectedApps = [...allRejectedApps, ...remoteResult.data.rejected];
            bufferedLog('BOOT', 'INFO', `Remote apps loaded: ${remoteResult.data.apps.length} app(s)`);
          } else {
            bufferedLog('BOOT', 'WARN', `Remote app catalog load failed: ${remoteResult.error ?? 'UnknownError'}`);
          }
        } catch (err) {
          bufferedLog('BOOT', 'WARN', `Remote app catalog error: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
  }

  const localCatalog = loadLocalApplications(kernel);
  if (!localCatalog.success) {
    showSystemError('本機應用程式目錄載入失敗', localCatalog.error, kernel);
    return;
  }
  catalogApps.push(...localCatalog.apps);

  // 3. Register applications
  const { applications, iconMap } = registerApplications(appManager, catalogApps, appTypePermissions);

  const consolePermissions = config.permissions?.appTypePermissions?.console ?? [];

  // Register built-in kernel console as a native application
  appManager.registerBuiltin(BUILTIN_KERNEL_CONSOLE, {
    name: 'System Terminal',
    version: OS_VERSION,
    permissions: consolePermissions,
    maxInstances: 8,
  });

  const kernelConsoleEntry: RegisteredApplication = {
    name: 'System Terminal',
    version: OS_VERSION,
    permissions: consolePermissions,
    maxInstances: 8,
    appId: BUILTIN_KERNEL_CONSOLE,
    packageName: 'system',
    entryPath: '',
    mainPath: '',
    icon: '/default-app-icon.svg',
    runtimeType: 'Console',
    autoStart: false,
    hidden: false,
  };
  catalogApps.push(kernelConsoleEntry);
  applications.push({ ...kernelConsoleEntry });

  kernel.set('catalogApps', catalogApps);
  kernel.set('iconMap', iconMap);

  // 3.5  Populate system registry defaults
  populateDefaultRegistry(kernel, catalogApps);

  // 4. Mount desktop shell
  const mounted = desktopShell.mount(applications);
  if (!mounted) {
    showSystemError(bootT(kernel, 'boot.shellMountFailed', '桌面外殼掛載失敗'), 'Desktop shell mount failed — app container is unavailable', kernel);
    return;
  }

  // 4.5 Apply UI mode from boot config
  const uiModeManager = kernel.resolve('uiModeManager');
  uiModeManager.bindShell(desktopShell);
  const defaultModeId = uiModeManager.resolveDefaultModeId(config.ui);
  uiModeManager.applyMode(defaultModeId);
  bufferedLog('BOOT', 'INFO', `UI mode applied: ${defaultModeId}`);

  desktopShell.setApplications(catalogApps.filter(a => a.runtimeType !== 'Service' && a.runtimeType !== 'Library' && !a.hidden));

  // Register notification overlay
  const notifContainer = kernel.resolve('notificationManager').createContainer();
  desktopShell.registerOverlay({ id: 'notification-layer', element: notifContainer, order: 100 });

  // Register system alert overlay
  const systemAlert = kernel.resolve('systemAlert');
  const alertContainer = systemAlert.createContainer();
  desktopShell.registerOverlay({ id: 'system-alert-layer', element: alertContainer, order: 200 });
  kernel.resolve('fileSystem').onPersistenceError((tier, error) => {
    kernel.resolve('systemMonitor').recordDiagnostic(error);
    const language = kernel.resolve('languageManager');
    systemAlert.show({
      code: 'SYSTEM_ERROR',
      title: language.t('alert', 'alert.storage.title'),
      body: language.t('alert', error === 'StorageCorrupted' ? 'alert.storage.loadFailed' : 'alert.storage.saveFailed'),
      detail: tier,
      action: {
        label: language.t('alert', 'alert.storage.retry'),
        failure: language.t('alert', 'alert.storage.retryFailed'),
        run: () => {
          const result = kernel.resolve('fileSystem').retryPersistence();
          if (result.success) {
            systemAlert.show({
              code: 'SYSTEM_ERROR',
              level: 'warning',
              title: language.t('alert', 'alert.storage.title'),
              body: language.t('alert', 'alert.storage.retrySucceeded'),
            });
          }
          return result.success;
        },
      },
    });
  });

  // Register app installer overlay
  const appInstallerService = kernel.resolve('appInstaller');
  const installerContainer = appInstallerService.createContainer();
  desktopShell.registerOverlay({ id: 'app-installer-layer', element: installerContainer, order: 250 });

  // Show OS-incompatibility alerts if any apps were skipped during catalog loading
  if (allRejectedApps.length > 0) {
    const formatAppList = (apps: OsRejectedApp[]) =>
      apps.map(a => `• ${a.name} (${a.packageName})`).join('\n');
    const outdated = allRejectedApps.filter(a => a.reason === 'outdated');
    const requiresNewer = allRejectedApps.filter(a => a.reason === 'requiresNewerOs');
    if (outdated.length > 0) {
      systemAlert.show({ code: 'APP_OS_OUTDATED', detail: formatAppList(outdated) });
    }
    if (requiresNewer.length > 0) {
      systemAlert.show({ code: 'APP_OS_REQUIRES_NEWER', detail: formatAppList(requiresNewer) });
    }
  }

  const appConsent = new AppConsent(kernel);
  kernel.register('appConsent', appConsent);

  // 5. Create window manager
  const windowHost = desktopShell.getWindowHost();
  if (!windowHost) {
    showSystemError(bootT(kernel, 'boot.shellMountFailed', '桌面外殼掛載失敗'), 'Desktop shell has no window host element', kernel);
    return;
  }

  // Create the application launcher (resolves deps from kernel)
  const launcher = new ApplicationLauncher(kernel);
  kernel.register('applicationLauncher', launcher);

  const dialogManager = new DialogManager(kernel);
  kernel.register('dialogManager', dialogManager);

  const windowManager = new WindowManager(windowHost, (event) => {
    launcher.onWindowUiEvent(event);
  }, action => kernel.resolve('languageManager').t('desktop', `window.${action}`));
  kernel.register('windowManager', windowManager);

  // Wire floating taskbar mode to window manager (MUST register BEFORE restoring theme)
  desktopShell.onTaskbarModeChange((mode) => {
    const height = mode === 'docked' ? 96 : mode === 'fullwidth' ? 64 : 0;
    windowManager.setMaximizedTaskbarHeight(height);
  });

  // Reflow maximized windows when UI mode changes (insets / taskbar layout)
  uiModeManager.onModeChange(() => {
    const mode = desktopShell.getTaskbarMode();
    const height = mode === 'docked' ? 96 : mode === 'fullwidth' ? 64 : 0;
    windowManager.setMaximizedTaskbarHeight(height, true);
  });

  // Restore persisted theme settings (now that taskbar mode handler is registered)
  {
    const fs = kernel.resolve('fileSystem');
    const sysId = kernel.get('systemAppId');
    const savedTheme = fs.read(sysId, 'sys', 'system-theme');
    if (savedTheme.success && savedTheme.data) {
      desktopShell.applyTheme(savedTheme.data.data as Parameters<typeof desktopShell.applyTheme>[0]);
    }
  }

  // Restore persisted UI mode (overrides boot default if user previously saved a preference)
  {
    const fs = kernel.resolve('fileSystem');
    const sysId = kernel.get('systemAppId');
    const savedMode = fs.read(sysId, 'sys', 'system-ui-mode');
    if (savedMode.success && savedMode.data) {
      const modeId = (savedMode.data.data as { modeId?: string })?.modeId;
      if (modeId && uiModeManager.applyMode(modeId)) {
        bufferedLog('BOOT', 'INFO', `UI mode restored from settings: ${modeId}`);
      }
    }
  }

  const kernelConsole = new KernelConsole(kernel);
  kernel.register('kernelConsole', kernelConsole);

  const systemAppId = kernel.get('systemAppId');
  const processManager = kernel.resolve('processManager');
  const runtimeRegistry = kernel.resolve('runtimeRegistry');
  const eventBus = kernel.resolve('eventBus');
  const systemMonitor = kernel.resolve('systemMonitor');

  windowManager.setWindowChangeListener((event) => {
    const summaries = windowManager.getOpenWindowSummaries();
    desktopShell.syncOpenWindows(summaries);

    if (event.type === 'closed') {
      // 若 picker 程序的視窗關閉，自動取消對應的 dialog
      dialogManager.onPickerProcessTerminated(event.processAppId);

      const remainingWindows = windowManager.getWindowsByProcess(event.processAppId);
      if (remainingWindows.length === 0) {
        const proc = processManager.getByProcessAppId(event.processAppId);
        if (proc) {
          systemMonitor.recordProcessTerminate(proc.pid, proc.appDefId);
          runtimeRegistry.getForPid(proc.pid).destroyProcessRuntime(proc.pid);
          runtimeRegistry.unbindProcess(proc.pid, proc.processAppId);
          processManager.terminate(systemAppId, proc.pid);
          kernel.resolve('audioManager').stopAll(proc.processAppId);
          eventBus.emit(systemAppId, Events.PROCESS_STOPPED, {
            pid: proc.pid,
            appDefId: proc.appDefId,
            type: proc.type,
          });
        }
      }
    }

    if (event.type === 'resized' && event.bounds) {
      try {
        runtimeRegistry.getForProcessAppId(event.processAppId).dispatchUiEvent(event.processAppId, {
          eventId: '',
          windowId: event.windowId,
          processAppId: event.processAppId,
          type: 'resize',
          width: event.bounds.width,
          height: event.bounds.height,
        });
      } catch { /* process may be gone */ }
    }
  });

  // 6. Register all Host APIs via modular registrars
  registerAllHostApis(kernel);

  // 6.5. Wire runtime memory provider to system monitor
  systemMonitor.setRuntimeMemoryProvider(() => runtimeRegistry.getAllMemoryUsage());

  // 6.6. Start clipboard paste listener (bridges external browser clipboard into the system)
  kernel.resolve('clipboardManager').init();

  // 7. Wire desktop shell events
  desktopShell.onTaskbarWindowClick((windowId, processAppId) => {
    windowManager.focusWindow(processAppId, windowId);
  });

  let releaseLibraries!: () => void;
  const librariesReady = new Promise<void>(resolve => { releaseLibraries = resolve; });
  desktopShell.onLaunchRequest((app) => {
    void librariesReady.then(async () => {
      if (app.appId === BUILTIN_KERNEL_CONSOLE) {
        await launcher.launchKernelConsole(BUILTIN_KERNEL_CONSOLE, app.name, app.icon);
      } else {
        await launcher.launchApplication({ app, type: app.runtimeType });
      }
    }).catch(error => {
      console.error('[BOOT] Queued application launch failed:', error);
      systemAlert.show({ code: 'APP_LAUNCH_FAILED', detail: app.name });
    });
  });

  // 7.5 Wire keyboard events
  // 有焦點視窗時 → 直接 dispatch 給該程序的 onKeyboardEvent
  // 無焦點視窗時 → 透過 EventBus 廣播 keyboard 事件
  const handleKeyboardEvent = (e: KeyboardEvent) => {
    // 忽略輸入欄位中的按鍵，避免干擾正常文字輸入
    const tag = (e.target as HTMLElement)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement)?.isContentEditable) {
      return;
    }

    const keyEvent: Record<string, unknown> = {
      type: e.type,
      key: e.key,
      code: e.code,
      altKey: e.altKey,
      ctrlKey: e.ctrlKey,
      shiftKey: e.shiftKey,
      metaKey: e.metaKey,
      repeat: e.repeat,
    };

    const focusedProcessAppId = windowManager.getFocusedProcessAppId();
    if (focusedProcessAppId) {
      try {
        runtimeRegistry.getForProcessAppId(focusedProcessAppId).dispatchKeyboardEvent(focusedProcessAppId, keyEvent);
      } catch { /* process may be gone */ }
    } else {
      eventBus.emit(systemAppId, Events.KEYBOARD, keyEvent);
    }
  };
  document.addEventListener('keydown', handleKeyboardEvent);
  document.addEventListener('keyup', handleKeyboardEvent);

  // 8. Load plugins
  try {
    const pluginManager = new PluginManager(kernel, {
      defaultPermissions: pluginPermissions,
      appTypePermissions,
    });
    kernel.register('pluginManager', pluginManager);

    const pluginListRes = await fetch('/plugins.json');
    if (pluginListRes.ok) {
      const pluginPaths: unknown = await pluginListRes.json();
      if (!Array.isArray(pluginPaths) || !pluginPaths.every(path => typeof path === 'string')) {
        throw new Error('plugins.json must contain an array of plugin paths');
      }
      if (pluginPaths.length > 0) {
        const sources = pluginPaths.map(path => {
          try {
            const url = new URL(path, window.location.href);
            return `${url.origin}${url.pathname}`;
          } catch {
            return '[invalid URL]';
          }
        });
        const language = kernel.resolve('languageManager');
        const warning = language.t('bootstrap', 'boot.pluginTrust.body');
        bufferedLog('BOOT', 'WARN', `${warning} ${sources.join(', ')}`);
        kernel.resolve('notificationManager').notify({
          title: language.t('bootstrap', 'boot.pluginTrust.title'),
          body: `${warning}\n${sources.join('\n')}`,
          type: 'warning',
          duration: 0,
          source: 'SentryOS',
          bypassDoNotDisturb: true,
        });
      }
      const result = await pluginManager.loadPlugins(pluginPaths);
      for (const path of result.loaded) {
        bufferedLog('BOOT', 'INFO', `Plugin loaded: ${path}`);
      }
      for (const { path, error } of result.failed) {
        bufferedLog('BOOT', 'WARN', `Plugin failed: ${path} — ${error}`);
      }
    } else {
      bufferedLog('BOOT', 'INFO', 'No plugins.json found, skipping plugin loading');
    }
  } catch (err) {
    bufferedLog('BOOT', 'WARN', `Plugin loading error: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 9. Boot auto-start apps (Library → Service → Window/Console)
  // 自動啟動由系統發起，使用 systemAppId 繞過使用者權限限制
  const systemAppIdForBoot = kernel.get('systemAppId');
  const libraries = catalogApps.filter(a => a.runtimeType === 'Library');
  const autoStartApps = catalogApps.filter(a => a.runtimeType !== 'Library' && a.autoStart);

  for (const lib of libraries) {
    const result = await launcher.launchApplication({ app: lib, type: 'Library', callerAppId: systemAppIdForBoot });
    if (!result.success && result.error !== 'ConsentDenied') {
      bios.log('BOOT', 'ERROR', `Failed to preload library ${lib.name}: ${result.error ?? 'UnknownError'}`);
      systemAlert.show({ code: 'APP_LAUNCH_FAILED', detail: `${lib.name}: ${result.error ?? 'UnknownError'}` });
    }
  }
  releaseLibraries();
  for (const app of autoStartApps) {
    await launcher.launchApplication({ app, type: app.runtimeType, callerAppId: systemAppIdForBoot });
  }

  if (import.meta.env.DEV) {
    const { installAppHotReload } = await import('../development/appHotReload');
    installAppHotReload(kernel);
  }

  bios.destroyBootTerminal();
}

async function initializeCore(config: SystemBootstrapConfig = {}): Promise<Kernel> {
  await initializeQuickJS();
  bufferedLog('BOOT', 'INFO', 'QuickJS WASM runtime loaded');

  const kernel = new Kernel();

  const permissions = new PermissionsManager(kernel);
  const initResult = permissions.init();
  if (!initResult.success || typeof initResult.data !== 'string') {
    throw new Error('PermissionsManager initialization failed');
  }
  bufferedLog('BOOT', 'INFO', 'PermissionsManager initialized');
  kernel.register('permissions', permissions);

  const systemAppId = initResult.data;
  kernel.set('systemAppId', systemAppId);

  const resolvedSystemName = config.system?.name ?? 'SentryOS';
  const resolvedSystemVersion = config.system?.version ?? '1.0.0';
  kernel.set('systemRuntime', { name: resolvedSystemName, version: resolvedSystemVersion });
  kernel.set('systemConfig', config);

  const userDefaultPermissions = config.permissions?.userDefaultPermissions ?? USER_DEFAULT_PERMISSIONS;

  // 建立使用者權限實體（與系統分離，受 USER_DEFAULT_PERMISSIONS 約束）
  const userResult = permissions.createUser(systemAppId, userDefaultPermissions);
  if (!userResult.success || typeof userResult.data !== 'string') {
    throw new Error('User session creation failed');
  }
  kernel.set('userAppId', userResult.data);
  bufferedLog('BOOT', 'INFO', 'User session created');

  const eventBus = new EventBus(kernel);
  kernel.register('eventBus', eventBus);

  const appManager = new ApplicationManager();
  kernel.register('appManager', appManager);

  const processManager = new ProcessManager(kernel);
  kernel.register('processManager', processManager);

  const runtime = new ScriptRuntime(kernel, config.quickjs);
  kernel.register('runtime', runtime);

  const runtimeRegistry = new RuntimeRegistry();
  runtimeRegistry.register('quickjs', runtime);
  kernel.register('runtimeRegistry', runtimeRegistry);

  const fileSystem = new WebFileSystemAdapter(kernel, {
    totalCapacity: config.storage?.totalCapacity,
    tierCapacities: config.storage?.tierCapacities,
    tiers: config.storage?.tiers,
  });
  kernel.register('fileSystem', fileSystem);

  const environmentManager = new EnvironmentManager();
  kernel.register('environmentManager', environmentManager);

  const languageManager = new LanguageManager(kernel);
  kernel.register('languageManager', languageManager);

  // 註冊系統翻譯包
  languageManager.registerSystemPack('desktop', desktopShellPack);
  languageManager.registerSystemPack('alert', systemAlertPack);
  languageManager.registerSystemPack('bootstrap', bootstrapPack);
  languageManager.registerSystemPack('console', kernelConsolePack);
  languageManager.registerSystemPack('installer', appInstallerPack);
  languageManager.registerSystemPack('backup', backupPack);

  const notificationManager = new NotificationManager();
  kernel.register('notificationManager', notificationManager);

  const sysAlert = new SystemAlert(kernel);
  kernel.register('systemAlert', sysAlert);

  const appInstaller = new AppInstaller(kernel);
  kernel.register('appInstaller', appInstaller);

  const networkManager = new AllowlistNetworkManager();
  kernel.register('networkManager', networkManager);

  // Restore persisted network settings
  const netState = fileSystem.read(systemAppId, 'sys', 'network-settings');
  if (netState.success && netState.data) {
    networkManager.importState(netState.data.data as any);
  }

  const systemRegistry = new SystemRegistry(kernel);
  kernel.register('systemRegistry', systemRegistry);

  const clipboardManager = new ClipboardManager(kernel);
  kernel.register('clipboardManager', clipboardManager);

  const audioManager = new AudioManager();
  kernel.register('audioManager', audioManager);

  const desktopShell = new DesktopShell();
  kernel.register('desktopShell', desktopShell);

  const uiModeManager = new SystemUiModeManager();
  uiModeManager.configure(config.ui);
  uiModeManager.bindKernel(kernel);
  kernel.register('uiModeManager', uiModeManager);

  const bootStartTime = Date.now();
  kernel.set('bootStartTime', bootStartTime);

  const systemMonitor = new SystemMonitor(bootStartTime);
  kernel.register('systemMonitor', systemMonitor);

  bufferedLog('BOOT', 'INFO', 'All core services initialized');

  return kernel;
}

function registerApplications(
  appManager: ApplicationManager,
  apps: RegisteredApplication[],
  appTypePermissions: Partial<Record<'window' | 'console' | 'service' | 'library' | 'plugin', string[]>> = {}
): { applications: Application[]; iconMap: Map<string, string> } {
  const applications: Application[] = [];
  const iconMap = new Map<string, string>();
  const trustedDefaults: Partial<Record<'window' | 'console' | 'service' | 'library' | 'plugin', string[]>> = {
    window: ['window.create'],
    console: ['console.write', 'console.read'],
    service: ['service.publish-health'],
    library: ['env.library.load'],
  };
  const selected = new Map<string, RegisteredApplication>();
  for (const app of apps) {
    if (!app.manifestId || app.manifestId === BUILTIN_KERNEL_CONSOLE) continue;
    const previous = selected.get(app.manifestId);
    if (!previous || (previous.verifiedCoreSource === undefined && app.verifiedCoreSource !== undefined)) {
      selected.set(app.manifestId, app);
    }
  }
  for (let index = apps.length - 1; index >= 0; index--) {
    const app = apps[index];
    if (app.manifestId && (app.manifestId === BUILTIN_KERNEL_CONSOLE || selected.get(app.manifestId) !== app)) {
      console.warn(`[BOOT] Ignoring duplicate or reserved application ID: ${app.manifestId}`);
      apps.splice(index, 1);
    }
  }
  for (const app of apps) {
    const runtimeKey = app.runtimeType.toLowerCase() as keyof typeof appTypePermissions;
    const defaultPermissions = appTypePermissions[runtimeKey] ?? [];
    app.coreConsentExempt = app.verifiedCoreSource !== undefined
      && defaultPermissions.every(permission => trustedDefaults[runtimeKey]?.includes(permission));
    const mergedPermissions = Array.from(new Set([...(defaultPermissions ?? []), ...(app.permissions ?? [])]));

    const appId = appManager.register({
      name: app.name,
      version: app.version,
      permissions: mergedPermissions,
      maxInstances: app.maxInstances,
    }, app.manifestId);

    // Write appId back to the original RegisteredApplication so that
    // catalogApps, boot loops, and API lookups all reference the correct ID.
    app.appId = appId;

    applications.push({ ...app, appId });
    if (app.icon) {
      iconMap.set(appId, app.icon);
    }
  }
  return { applications, iconMap };
}

// ── Default registry population ────────────────────────────────

/** manifest id → system role 對照表 */
const ROLE_MAP: Record<string, string> = {
  'task-manager-app': 'task-manager',
  'file-manager-app': 'file-manager',
  'settings-app': 'settings',
  'text-manager-app': 'text-editor',
};

/** 預設檔案類型 → manifest id 對照表 */
const FILE_TYPE_MAP: Record<string, { handler: string; mime?: string }> = {
  '.txt': { handler: 'text-manager-app', mime: 'text/plain' },
  '.md': { handler: 'text-manager-app', mime: 'text/markdown' },
  '.json': { handler: 'text-manager-app', mime: 'application/json' },
  '.js': { handler: 'text-manager-app', mime: 'application/javascript' },
  '.ts': { handler: 'text-manager-app', mime: 'application/typescript' },
  '.css': { handler: 'text-manager-app', mime: 'text/css' },
  '.html': { handler: 'text-manager-app', mime: 'text/html' },
  '.xml': { handler: 'text-manager-app', mime: 'application/xml' },
  '.log': { handler: 'text-manager-app', mime: 'text/plain' },
  '.cfg': { handler: 'text-manager-app', mime: 'text/plain' },
  '.ini': { handler: 'text-manager-app', mime: 'text/plain' },
  '.yaml': { handler: 'text-manager-app', mime: 'text/yaml' },
  '.yml': { handler: 'text-manager-app', mime: 'text/yaml' },
  '.csv': { handler: 'text-manager-app', mime: 'text/csv' },
};

function populateDefaultRegistry(kernel: Kernel, catalogApps: RegisteredApplication[]): void {
  const registry = kernel.resolve('systemRegistry');
  const appManager = kernel.resolve('appManager');

  // 嘗試從 sys 層還原先前保存的設定
  const restored = registry.restore();

  if (restored) {
    // 檢查還原的 ID 是否仍然有效（舊版本可能存了開機時動態產生的 volatile ID）
    const roles = registry.getAllRoles();
    const hasStaleRoles = Object.values(roles).some(id => id !== BUILTIN_KERNEL_CONSOLE && !appManager.get(id));
    const hasStaleFileTypes = registry.getAllFileTypeHandlers().some(ft => !appManager.get(ft.appDefId));

    if (!hasStaleRoles && !hasStaleFileTypes) {
      // 所有 ID 皆有效，保留使用者自訂設定
      return;
    }
    // 包含失效的 volatile ID，清除後重新建立
  }

  // Terminal 特殊處理：使用 builtin id
  registry.setDefaultApp('terminal', BUILTIN_KERNEL_CONSOLE);

  // 現在 appDefId 即為 manifestId，可直接使用
  const knownManifestIds = new Set(catalogApps.map(a => a.manifestId).filter(Boolean));

  // 設定角色預設值
  for (const [manifestId, role] of Object.entries(ROLE_MAP)) {
    if (knownManifestIds.has(manifestId)) {
      registry.setDefaultApp(role, manifestId);
    }
  }

  // 設定檔案類型預設值
  for (const [ext, { handler, mime }] of Object.entries(FILE_TYPE_MAP)) {
    if (knownManifestIds.has(handler)) {
      registry.setFileTypeHandler(ext, handler, mime);
    }
  }

  // 持久化初始設定
  registry.persist();
}

export { bootstrapSystem };
