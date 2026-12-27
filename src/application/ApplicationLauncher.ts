import type { Kernel } from '../kernel/Kernel';
import type { RegisteredApplication } from './ApplicationCatalog';
import type { ConsoleWindowController, WindowUiEvent } from '../window/types';
import type { RuntimeResult } from '../runtime/types';
import { bios } from '../ui/Bios';
import { Events, type AppType } from '../kernel/constants';
import { DEFAULT_ENGINE } from '../runtime/RuntimeRegistry';

export interface LaunchContext {
  app: RegisteredApplication;
  type: AppType;
  /** 發起啟動請求的權限實體。省略時使用 userAppId（使用者發起）。 */
  callerAppId?: string;
  /** 啟動時傳入的檔案資訊，若存在則在腳本執行後以 onFileOpen 回呼傳遞。 */
  fileArgs?: Record<string, unknown>;
  parentPid?: number;
}

export class ApplicationLauncher {
  private readonly kernel: Kernel;
  private readonly consoleControllers = new Map<string, ConsoleWindowController>();

  constructor(kernel: Kernel) {
    this.kernel = kernel;
  }

  private get systemAppId() { return this.kernel.get('systemAppId'); }
  private get userAppId() { return this.kernel.get('userAppId'); }
  private get eventBus() { return this.kernel.resolve('eventBus'); }
  private get appManager() { return this.kernel.resolve('appManager'); }
  private get processManager() { return this.kernel.resolve('processManager'); }
  private get runtimeRegistry() { return this.kernel.resolve('runtimeRegistry'); }
  private get windowManager() { return this.kernel.resolve('windowManager'); }
  private get environmentManager() { return this.kernel.resolve('environmentManager'); }
  private get systemMonitor() { return this.kernel.resolve('systemMonitor'); }
  private get systemAlert() { return this.kernel.resolve('systemAlert'); }
  private get kernelConsole() { return this.kernel.resolve('kernelConsole'); }

  getConsoleControllers(): Map<string, ConsoleWindowController> {
    return this.consoleControllers;
  }

  terminateApplication(processAppId: string, reason: string): void {
    const proc = this.processManager.getByProcessAppId(processAppId);
    if (!proc) return;

    for (const childPid of Array.from(proc.children)) {
      const child = this.processManager.get(childPid);
      if (child) this.terminateApplication(child.processAppId, `Parent PID ${proc.pid} terminated`);
    }

    const appDef = this.appManager.get(proc.appDefId);
    const appName = appDef?.name ?? proc.appDefId;

    bios.log('PROC', 'INFO', `Terminating ${appName} (PID ${proc.pid}): ${reason}`);
    this.systemMonitor.recordProcessTerminate(proc.pid, proc.appDefId);

    // Clean up console controller if present
    this.consoleControllers.delete(processAppId);

    // Clean up kernel console session
    this.kernelConsole.closeSessionByProcess(processAppId);

    // Close all windows owned by this process
    const windowIds = this.windowManager.getWindowsByProcess(processAppId);
    for (const wid of windowIds) {
      try { this.windowManager.closeWindow(processAppId, wid, true); } catch (err) { console.warn('[Launcher] closeWindow failed (may already be gone):', err); }
    }
    this.windowManager.cleanupProcess(processAppId);

    // Destroy the process's runtime and remove tracking
    this.runtimeRegistry.getForPid(proc.pid).destroyProcessRuntime(proc.pid);
    this.runtimeRegistry.unbindProcess(proc.pid, processAppId);

    // Stop any audio still playing from this process
    if (this.kernel.has('audioManager')) {
      this.kernel.resolve('audioManager').stopAll(processAppId);
    }

    // Terminate process tree
    this.processManager.terminate(this.systemAppId, proc.pid);

    // Emit lifecycle event
    this.eventBus.emit(this.systemAppId, Events.PROCESS_STOPPED, {
      pid: proc.pid,
      appDefId: proc.appDefId,
      type: proc.type,
    });
  }

  focusExistingInstance(appDefId: string): void {
    const processes = this.processManager.getByApp(appDefId);
    for (const proc of processes) {
      const windowIds = this.windowManager.getWindowsByProcess(proc.processAppId);
      if (windowIds.length > 0) {
        this.windowManager.focusWindow(proc.processAppId, windowIds[0]);
        return;
      }
    }
  }

  /** 向已執行中的 app 派發 onFileOpen 回呼 */
  private dispatchFileOpenToApp(appDefId: string, fileArgs: Record<string, unknown>): void {
    const processes = this.processManager.getByApp(appDefId);
    for (const proc of processes) {
      if (proc.status === 'running' || proc.status === 'suspended') {
        this.runtimeRegistry.getForPid(proc.pid).dispatchFileOpen(proc.processAppId, fileArgs);
        return;
      }
    }
  }

  async launchApplication(context: LaunchContext): Promise<{ success: boolean; pid?: number; error?: string }> {
    const { app, type, callerAppId, fileArgs, parentPid } = context;
    const caller = callerAppId ?? this.userAppId;
    if (!app.appId) {
      return { success: false, error: 'AppNotFound' };
    }
    const engine = app.engine ?? DEFAULT_ENGINE;
    const runtime = this.runtimeRegistry.get(engine);
    if (!runtime) {
      this.systemAlert.show({ code: 'APP_LAUNCH_FAILED', detail: `${app.name}: Runtime '${engine}' is unavailable` });
      return { success: false, error: 'RuntimeNotFound' };
    }

    if (app.localFiles && !this.kernel.get('catalogApps').includes(app)) {
      return { success: false, error: 'ApplicationChanged' };
    }

    let code: string | ArrayBuffer;
    let sourceUrl = app.mainPath;
    if (app.verifiedCoreSource !== undefined) {
      code = app.verifiedCoreSource;
    } else if (app.localFiles) {
      if (!Object.prototype.hasOwnProperty.call(app.localFiles, 'main.js')) {
        return { success: false, error: 'FetchFailed' };
      }
      code = app.localFiles['main.js'];
    } else {
      let source: Response;
      try {
        source = await fetch(app.mainPath, import.meta.env.DEV ? { cache: 'no-store' } : undefined);
      } catch (err) {
        bios.log('PROC', 'ERROR', `Failed to fetch main script: ${app.mainPath}`);
        this.systemAlert.show({ code: 'APP_FETCH_FAILED', detail: app.name });
        return { success: false, error: 'FetchFailed' };
      }

      if (!source.ok) {
        bios.log('PROC', 'ERROR', `HTTP ${source.status} fetching ${app.mainPath}`);
        this.systemAlert.show({ code: 'APP_FETCH_FAILED', detail: `${app.name} (HTTP ${source.status})` });
        return { success: false, error: 'FetchFailed' };
      }

      try {
        sourceUrl = source.url || app.mainPath;
        code = app.entryFormat === 'binary' ? await source.arrayBuffer() : await source.text();
      } catch (err) {
        this.systemAlert.show({ code: 'APP_LAUNCH_FAILED', detail: `${app.name}: source read failed` });
        return { success: false, error: 'FetchFailed' };
      }
    }

    try {
      if (!await this.kernel.resolve('appConsent').ensure(app, sourceUrl, {
        entry: code,
        dependencies: JSON.stringify([[], []]),
      }, caller === this.userAppId)) {
        this.systemMonitor.recordDiagnostic('ConsentDenied');
        return { success: false, error: 'ConsentDenied' };
      }
    } catch (error) {
      bios.log('PROC', 'ERROR', `Permission review failed for ${app.name}: ${String(error)}`);
      this.systemAlert.show({ code: 'APP_LAUNCH_FAILED', detail: `${app.name}: permission review failed` });
      return { success: false, error: 'ConsentUnavailable' };
    }

    if (app.localFiles && !this.kernel.get('catalogApps').includes(app)) {
      return { success: false, error: 'ApplicationChanged' };
    }

    const launch = this.processManager.launch(caller, app.appId, { type, parentPid });
    if (!launch.success || typeof launch.data !== 'number') {
      if (launch.error === 'MaxInstancesReached') {
        this.focusExistingInstance(app.appId);
        // Dispatch file-open to existing instance if fileArgs provided
        if (fileArgs) {
          this.dispatchFileOpenToApp(app.appId, fileArgs);
        }
      } else if (launch.error === 'PermissionDenied') {
        bios.log('PROC', 'ERROR', `Failed to launch ${app.name}: ${launch.error}`);
        this.systemAlert.show({ code: 'PERMISSION_DENIED', detail: `無法啟動「${app.name}」` });
      } else {
        bios.log('PROC', 'ERROR', `Failed to launch ${app.name}: ${launch.error ?? 'UnknownError'}`);
        this.systemAlert.show({ code: 'APP_LAUNCH_FAILED', detail: `${app.name}: ${launch.error ?? 'UnknownError'}` });
      }
      return { success: false, error: launch.error ?? 'UnknownError' };
    }

    const pid = launch.data;
    const proc = this.processManager.get(pid);
    if (!proc) {
      bios.log('PROC', 'ERROR', `Process not found after launch: PID ${pid}`);
      return { success: false, error: 'ProcessNotFound' };
    }

    this.runtimeRegistry.bindProcess(pid, proc.processAppId, engine);

    this.systemMonitor.recordProcessLaunch(proc.pid, proc.appDefId, proc.processAppId, proc.type);

    proc.sourceUrl = sourceUrl;
    if (!this.processManager.get(pid)) return { success: false, error: 'ProcessNotFound' };

    // Library type: cache source code, register manifest commands, no runtime execution needed
    if (type === 'Library') {
      if (typeof code !== 'string') {
        this.terminateApplication(proc.processAppId, 'Binary library sources are not supported');
        return { success: false, error: 'UnsupportedEntryFormat' };
      }
      const libraryId = app.packageName + '/' + app.name;
      const variants: Array<[string, string]> = [];
      try {
        for (const [variantEngine, path] of Object.entries(app.libraryVariants ?? {})) {
          const response = await fetch(path);
          if (!response.ok) throw new Error(`HTTP ${response.status}: ${path}`);
          variants.push([variantEngine, await response.text()]);
        }
      } catch (err) {
        this.terminateApplication(proc.processAppId, `Failed to fetch library variant: ${String(err)}`);
        return { success: false, error: 'FetchFailed' };
      }
      if (!this.processManager.get(pid)) return { success: false, error: 'ProcessNotFound' };
      try {
        if (!await this.kernel.resolve('appConsent').ensure(app, sourceUrl, {
          entry: code,
          dependencies: JSON.stringify(variants),
        }, caller === this.userAppId)) {
          this.terminateApplication(proc.processAppId, 'Library source consent denied');
          return { success: false, error: 'ConsentDenied' };
        }
      } catch (error) {
        this.terminateApplication(proc.processAppId, `Library permission review failed: ${String(error)}`);
        this.systemAlert.show({ code: 'APP_LAUNCH_FAILED', detail: `${app.name}: permission review failed` });
        return { success: false, error: 'ConsentUnavailable' };
      }
      this.environmentManager.registerLibrary(libraryId, code, engine);
      for (const [variantEngine, variantCode] of variants) {
        this.environmentManager.registerLibrary(libraryId, variantCode, variantEngine);
      }
      bios.log('BOOT', 'INFO', `Library registered: ${libraryId}`);

      // Register commands declared in manifest (no need to execute code)
      if (app.commands) {
        for (const cmd of app.commands) {
          this.environmentManager.registerCommand(cmd.name, {
            libraryId,
            description: cmd.description,
            usage: cmd.usage,
          });
        }
      }

      // Library doesn't need a live process — release immediately
      runtime.destroyProcessRuntime(pid);
      this.runtimeRegistry.unbindProcess(pid, proc.processAppId);
      this.processManager.terminate(this.systemAppId, pid);
      this.eventBus.emit(this.systemAppId, Events.PROCESS_STARTED, {
        pid: proc.pid,
        appDefId: proc.appDefId,
        type: proc.type,
      });
      return { success: true, pid };
    }

    if (typeof code !== 'string' && !runtime.executeBinary) {
      this.terminateApplication(proc.processAppId, `Runtime '${engine}' does not support binary entry points`);
      return { success: false, error: 'UnsupportedEntryFormat' };
    }

    if (typeof code === 'string' && runtime.prepareModules) {
      let prepared: RuntimeResult<string>;
      try {
        prepared = await runtime.prepareModules(pid, code, app.entryPath);
      } catch (err) {
        this.terminateApplication(proc.processAppId, `Module preparation failed: ${String(err)}`);
        return { success: false, error: 'RuntimeError' };
      }
      if (!this.processManager.get(pid)) return { success: false, error: 'ProcessNotFound' };
      if (!prepared.success) {
        const errorDetail = this.formatError(prepared.data ?? prepared.error);
        this.systemAlert.show({ code: 'APP_CRASHED', detail: app.name });
        this.terminateApplication(proc.processAppId, `Module preparation error: ${errorDetail}`);
        return { success: false, error: prepared.error ?? 'RuntimeError' };
      }
      try {
        if (!await this.kernel.resolve('appConsent').ensure(app, sourceUrl, {
          entry: code,
          dependencies: prepared.data ?? '',
        }, caller === this.userAppId)) {
          this.terminateApplication(proc.processAppId, 'Application dependency consent denied');
          return { success: false, error: 'ConsentDenied' };
        }
      } catch (error) {
        this.terminateApplication(proc.processAppId, `Dependency permission review failed: ${String(error)}`);
        this.systemAlert.show({ code: 'APP_LAUNCH_FAILED', detail: `${app.name}: permission review failed` });
        return { success: false, error: 'ConsentUnavailable' };
      }
    }

    // Console type: auto-create console window before running code
    if (type === 'Console') {
      const controller = this.windowManager.createConsoleWindow(
        {
          processAppId: proc.processAppId,
          appDefId: app.appId!,
          appName: app.name,
          icon: app.icon,
        },
        app.name,
        (line: string) => {
          try {
            this.runtimeRegistry.getForPid(pid).dispatchConsoleInput(proc.processAppId, line);
          } catch {
            // Runtime destroyed — ignore
          }
        }
      );
      this.consoleControllers.set(proc.processAppId, controller);
    }

    let executed: RuntimeResult<unknown>;
    try {
      executed = typeof code === 'string'
        ? runtime.execute(pid, code, undefined, app.entryPath)
        : runtime.executeBinary!(pid, code, undefined, app.entryPath);
    } catch (err) {
      this.terminateApplication(proc.processAppId, `Runtime execution failed: ${String(err)}`);
      return { success: false, error: 'RuntimeError' };
    }
    if (!executed.success) {
      const errorDetail = this.formatError(executed.data ?? executed.error);
      this.systemAlert.show({ code: 'APP_CRASHED', detail: app.name });
      this.terminateApplication(proc.processAppId, `Runtime error: ${errorDetail}`);
      return { success: false, error: executed.error ?? 'RuntimeError' };
    }

    // Dispatch file-open callback if launched with file arguments
    if (fileArgs) {
      runtime.dispatchFileOpen(proc.processAppId, fileArgs);
    }

    // Emit lifecycle event
    this.eventBus.emit(this.systemAppId, Events.PROCESS_STARTED, {
      pid: proc.pid,
      appDefId: proc.appDefId,
      type: proc.type,
    });
    return { success: true, pid };
  }

  onWindowUiEvent(event: WindowUiEvent): void {
    let result: RuntimeResult<unknown>;
    try {
      const payload: Record<string, unknown> = {
        eventId: event.eventId,
        windowId: event.windowId,
        processAppId: event.processAppId,
        type: event.type,
        controlId: event.controlId,
        value: event.value,
      };
      if (event.x !== undefined) payload.x = event.x;
      if (event.y !== undefined) payload.y = event.y;
      result = this.runtimeRegistry.getForProcessAppId(event.processAppId).dispatchUiEvent(event.processAppId, payload);
    } catch {
      // Runtime was destroyed (e.g. process terminated) — expected, ignore
      return;
    }
    if (!result.success && result.error === 'RuntimeError') {
      const errorDetail = this.formatError(result.data ?? 'Unknown runtime error');
      const proc = this.processManager.getByProcessAppId(event.processAppId);
      const appDef = proc ? this.appManager.get(proc.appDefId) : undefined;
      this.systemAlert.show({ code: 'APP_CRASHED', detail: appDef?.name ?? event.processAppId });
      this.terminateApplication(event.processAppId, `UI event handler crashed: ${errorDetail}`);
    }
  }

  private formatError(value: unknown): string {
    if (value === null || value === undefined) return 'Unknown error';
    if (typeof value === 'string') return value;
    try { return JSON.stringify(value); } catch { return String(value); }
  }

  // ── Kernel Console (native terminal) ────────────────────

  /**
   * 啟動內核原生終端機。
   * 不經過 QuickJS，命令直接在內核層以 userAppId 權限執行。
   */
  async launchKernelConsole(appDefId: string, appName: string, icon?: string): Promise<void> {
    const caller = this.userAppId;

    const launch = this.processManager.launch(caller, appDefId, { type: 'Console' });
    if (!launch.success || typeof launch.data !== 'number') {
      if (launch.error === 'MaxInstancesReached') {
        this.focusExistingInstance(appDefId);
      } else if (launch.error === 'PermissionDenied') {
        this.systemAlert.show({ code: 'PERMISSION_DENIED', detail: `無法啟動「${appName}」` });
      } else {
        this.systemAlert.show({ code: 'APP_LAUNCH_FAILED', detail: `${appName}: ${launch.error ?? 'UnknownError'}` });
      }
      return;
    }

    const pid = launch.data;
    const proc = this.processManager.get(pid);
    if (!proc) return;

    this.systemMonitor.recordProcessLaunch(proc.pid, proc.appDefId, proc.processAppId, proc.type);

    let sessionId: string;
    const controller = this.windowManager.createConsoleWindow(
      {
        processAppId: proc.processAppId,
        appDefId,
        appName,
        icon,
      },
      appName,
      (line: string) => {
        this.kernelConsole.handleInput(sessionId, line);
      }
    );
    this.consoleControllers.set(proc.processAppId, controller);

    sessionId = this.kernelConsole.openSession(proc.processAppId, pid, controller);

    this.eventBus.emit(this.systemAppId, Events.PROCESS_STARTED, {
      pid: proc.pid,
      appDefId: proc.appDefId,
      type: proc.type,
    });
  }
}
