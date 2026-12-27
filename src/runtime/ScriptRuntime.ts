// ── ScriptRuntime ─────────────────────────────────────────────
// QuickJS-emscripten 引擎的 Runtime 實作。
// 繼承 BaseRuntime（包含所有引擎無關的公用邏輯），
// 本類別只負責 QuickJS 特有的沙箱建立、程式碼執行、API 注入與資源釋放。

import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten';
import type { Kernel } from '../kernel/Kernel';
import { DEFAULT_EXECUTION_TIMEOUT_MS, Permissions } from '../kernel/constants';
import { getQuickJSInstance } from './QuickJsInit';
import { BaseRuntime } from './BaseRuntime';
import type { IRuntime } from './IRuntime';
import type {
    RuntimeResult,
    ProcessView,
    HostApiValue,
    HostApiFunction,
    RuntimeMemoryUsage,
} from './types';
import type { RuntimeProcess, RuntimeTimer, ResponseType } from './quickjsTypes';

class ScriptRuntime extends BaseRuntime implements IRuntime {
    private readonly deadlines = new WeakMap<RuntimeProcess, Array<{ deadline: number; interrupted: boolean }>>();
    private readonly limits: { executionTimeoutMs: number; memoryLimitBytes: number; maxStackBytes: number };

    constructor(kernel: Kernel, limits: { executionTimeoutMs?: number; memoryLimitBytes?: number; maxStackBytes?: number } = {}) {
        super(kernel);
        this.limits = {
            executionTimeoutMs: limits.executionTimeoutMs ?? DEFAULT_EXECUTION_TIMEOUT_MS,
            memoryLimitBytes: limits.memoryLimitBytes ?? 64 * 1024 * 1024,
            maxStackBytes: limits.maxStackBytes ?? 1024 * 1024,
        };
        for (const [name, value] of Object.entries(this.limits)) {
            if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`Invalid QuickJS limit: ${name}`);
        }
    }

    protected override invokeHandler(pid: number, handlerName: string, ...args: unknown[]): RuntimeResult<unknown> {
        const safeArgs = JSON.stringify(args);
        const safeHandler = JSON.stringify(handlerName);
        const code = `(function(){var _h=${safeHandler};if(typeof globalThis[_h]==='function'){return globalThis[_h].apply(null,${safeArgs})}})()`;
        return this.execute(pid, code);
    }

    private withExecutionBudget<T>(process: RuntimeProcess, callback: () => T, timeoutMs = this.limits.executionTimeoutMs): T {
        if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw new RangeError('Invalid QuickJS execution timeout');
        const deadlines = this.deadlines.get(process) ?? [];
        const deadline = Math.min(deadlines[deadlines.length - 1]?.deadline ?? Infinity, Date.now() + timeoutMs);
        const budget = { deadline, interrupted: false };
        const interruptFor = (entry: typeof budget) => {
            return () => {
                if (Date.now() < entry.deadline) return false;
                if (!entry.interrupted) {
                    console.error('[Runtime] QuickJS execution budget exceeded');
                    this.monitor?.recordDiagnostic('ExecutionBudgetExceeded', process.pid);
                }
                entry.interrupted = true;
                return true;
            };
        };
        deadlines.push(budget);
        this.deadlines.set(process, deadlines);
        process.runtime.setInterruptHandler(interruptFor(budget));
        try {
            return callback();
        } finally {
            deadlines.pop();
            const previous = deadlines[deadlines.length - 1];
            if (previous === undefined) {
                process.runtime.removeInterruptHandler();
                this.deadlines.delete(process);
            } else {
                process.runtime.setInterruptHandler(interruptFor(previous));
            }
        }
    }

    // ── IRuntime: 程式碼執行 ─────────────────────────────────

    execute(pid: number, code: string, timeoutMs = this.limits.executionTimeoutMs, entryPath?: string): RuntimeResult<unknown> {
        const proc = this.getProcess(pid);
        if (!proc) return { success: false, error: 'ProcessNotFound' };
        if (proc.status !== 'running') return { success: false, error: 'ProcessNotRunning' };

        const runtimeProcess = this.ensureRuntimeProcess(proc);
        if (entryPath !== undefined) {
            this.configureModuleLoading(runtimeProcess, entryPath, pid);
        }

        return this.withExecutionBudget(runtimeProcess, () => {
            const startTime = performance.now();
            const result = runtimeProcess.context.evalCode(code);
            const duration = performance.now() - startTime;
            this.monitor?.recordExecution(pid, duration);

            if (result.error) {
                this.monitor?.recordDiagnostic('GuestError', pid);
                const err = runtimeProcess.context.dump(result.error);
                result.error.dispose();
                return { success: false, error: 'RuntimeError', data: err };
            }
            const value = runtimeProcess.context.dump(result.value);
            if (result.value.alive) result.value.dispose();
            return { success: true, data: value };
        }, timeoutMs);
    }

    async prepareModules(pid: number, code: string, entryPath: string): Promise<RuntimeResult<string>> {
        const proc = this.getProcess(pid);
        if (!proc) return { success: false, error: 'ProcessNotFound' };
        if (proc.status !== 'running') return { success: false, error: 'ProcessNotRunning' };

        const runtimeProcess = this.ensureRuntimeProcess(proc);
        this.configureModuleLoading(runtimeProcess, entryPath, pid);
        const catalog = this.kernel.get('catalogApps');
        const application = catalog.find(app => app.appId === proc.appDefId);
        const trustedCore = application?.verifiedCoreSource !== undefined;
        const localFiles = application?.entryPath === entryPath ? application.localFiles : undefined;
        const visited = new Set<string>();
        const visitedLibraries = new Set<string>();
        const loadedLibraries = new Map<string, string>();
        const queue: Array<{ code: string; directory?: string }> = [{ code }];

        while (queue.length > 0) {
            const source = queue.pop()!;
            for (const moduleName of this.getModuleSpecifiers(source.code)) {
                if (trustedCore) {
                    console.error(`[Runtime] Core application module is not trusted: ${moduleName}`);
                    return { success: false, error: 'RuntimeError' };
                }
                if (moduleName.startsWith('@')) {
                    if (!this.kernel.resolve('permissions').has(proc.processAppId, Permissions.ENV_LOAD_LIBRARY)) continue;
                    const libraryId = moduleName.slice(1);
                    if (visitedLibraries.has(libraryId)) continue;
                    visitedLibraries.add(libraryId);
                    const libraryCode = this.environmentManager.getLibraryCode(libraryId);
                    if (libraryCode !== undefined) {
                        loadedLibraries.set(libraryId, libraryCode);
                        queue.push({ code: libraryCode });
                    }
                    continue;
                }
                const resolved = this.resolveModulePath(entryPath, moduleName, source.directory);
                if ('error' in resolved || visited.has(resolved.path)) continue;
                visited.add(resolved.path);

                let moduleSource: { code: string; type: ResponseType } | null = null;
                if (localFiles) {
                    try {
                        const base = new URL(entryPath);
                        const path = decodeURIComponent(new URL(resolved.path).pathname.slice(base.pathname.length));
                        if (Object.prototype.hasOwnProperty.call(localFiles, path)) {
                            const moduleCode = localFiles[path];
                            const type: ResponseType = /\.json$/i.test(path) ? 'json' : /\.m?js$/i.test(path) ? 'javascript' : 'text';
                            moduleSource = { code: moduleCode, type };
                            if (type === 'javascript') queue.push({ code: moduleCode, directory: new URL('.', resolved.path).href });
                        }
                    } catch (error) {
                        console.error('[Runtime] Invalid local module path:', error);
                    }
                } else {
                    try {
                        const response = await fetch(resolved.path);
                        if (response.ok) {
                            const moduleCode = await response.text();
                            moduleSource = {
                                code: moduleCode,
                                type: this.getResponseType(response.headers.get('Content-Type') ?? ''),
                            };
                            if (moduleSource.type === 'javascript') queue.push({ code: moduleCode, directory: new URL('.', resolved.path).href });
                        }
                    } catch {
                        // The loader reports a clear error if the application uses a failed preload.
                    }
                }
                runtimeProcess.moduleSources.set(resolved.path, moduleSource);
            }
        }

        const modules = Array.from(runtimeProcess.moduleSources.entries())
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([path, source]) => [path, source?.type ?? null, source?.code ?? null]);
        const libraries = Array.from(loadedLibraries.entries()).sort(([left], [right]) => left.localeCompare(right));
        return { success: true, data: JSON.stringify([modules, libraries]) };
    }

    /** 在已存在的程序上下文中執行代碼（不重新注入 API），用於載入程式庫 */
    evaluateInContext(pid: number, code: string): RuntimeResult<unknown> {
        const runtimeProcess = this.processStates.get(pid) as RuntimeProcess | undefined;
        if (!runtimeProcess) return { success: false, error: 'ProcessNotFound' };

        return this.execute(pid, code);
    }

    // ── IRuntime: 程序生命週期 ───────────────────────────────

    destroyProcessRuntime(pid: number): void {
        this.clearDeferredHandlers(pid);
        const runtimeProcess = this.processStates.get(pid) as RuntimeProcess | undefined;
        if (!runtimeProcess) return;
        this.processStates.delete(pid);
        const proc = this.getProcess(pid);
        if (proc) {
            for (const [eventName, listener] of runtimeProcess.eventSubscriptions) {
                this.eventBus.off(proc.processAppId, eventName, listener);
            }
        }
        // 釋放模組快取中的 QuickJS handle
        for (const handle of runtimeProcess.moduleCache.values()) {
            try { handle.dispose(); } catch { /* already disposed */ }
        }
        runtimeProcess.moduleCache.clear();
        for (const promise of runtimeProcess.pendingPromises) promise.dispose();
        runtimeProcess.pendingPromises.clear();
        runtimeProcess.pendingSettlements.length = 0;
        // 清理所有 host-side timers
        for (const hostId of runtimeProcess.timers) {
            window.clearTimeout(hostId);
            window.clearInterval(hostId);
        }
        runtimeProcess.timers.clear();
        runtimeProcess.timerMap.clear();
        runtimeProcess.timerStates.clear();
        // 釋放 timer callback handles，避免 GC assertion 錯誤
        for (const cb of runtimeProcess.timerCallbacks.values()) {
            try { cb.dispose(); } catch { /* already disposed */ }
        }
        runtimeProcess.timerCallbacks.clear();
        try { runtimeProcess.context.dispose(); } catch (err) { console.warn('[Runtime] context.dispose failed:', err); }
        try { runtimeProcess.runtime.dispose(); } catch (err) { console.warn('[Runtime] runtime.dispose failed:', err); }
    }

    destroyAll(): void {
        for (const pid of Array.from(this.processStates.keys())) {
            this.destroyProcessRuntime(pid);
        }
    }

    suspendProcess(pid: number): RuntimeResult<void> {
        const state = this.processStates.get(pid) as RuntimeProcess | undefined;
        if (!state) return { success: false, error: 'ProcessNotFound' };
        if (this.deadlines.has(state)) return { success: false, error: 'ProcessBusy' };
        for (const timer of state.timerStates.values()) {
            if (timer.hostId === null) continue;
            window.clearTimeout(timer.hostId);
            state.timers.delete(timer.hostId);
            timer.hostId = null;
            timer.remaining = Math.max(0, timer.dueAt - performance.now());
        }
        return { success: true };
    }

    resumeProcess(pid: number): RuntimeResult<void> {
        const state = this.processStates.get(pid) as RuntimeProcess | undefined;
        if (!state) return { success: false, error: 'ProcessNotFound' };
        for (const timer of state.timerStates.values()) {
            if (timer.hostId === null) timer.schedule(timer.remaining);
        }
        while (state.pendingSettlements.length && this.getProcess(pid)?.status === 'running'
            && this.processStates.get(pid) === state) {
            state.pendingSettlements.shift()!();
        }
        this.drainDeferredHandlers(pid);
        return { success: true };
    }

    // ── 記憶體使用量 ────────────────────────────────────────

    getMemoryUsage(): RuntimeMemoryUsage {
        let totalModuleCache = 0;
        let totalTimers = 0;
        let estimatedBytes = 0;
        const engineMemory: Record<string, number> = {};

        for (const [pid, state] of this.processStates) {
            const rp = state as RuntimeProcess;
            totalModuleCache += rp.moduleCache.size;
            totalTimers += rp.timerStates.size;

            // 使用 QuickJS dumpMemoryUsage 取得引擎堆資訊
            try {
                const dump = rp.runtime.dumpMemoryUsage();
                const memUsed = this.parseMemoryUsedFromDump(dump);
                if (memUsed > 0) {
                    engineMemory[`pid_${pid}_heap`] = memUsed;
                    estimatedBytes += memUsed;
                }
            } catch { /* runtime may already be disposed */ }
        }

        engineMemory['moduleCacheEntries'] = totalModuleCache;
        engineMemory['activeTimers'] = totalTimers;

        return {
            engineName: 'quickjs',
            activeProcesses: this.processStates.size,
            totalModuleCacheEntries: totalModuleCache,
            totalTimers,
            engineMemory,
            estimatedBytes,
        };
    }

    private parseMemoryUsedFromDump(dump: string): number {
        // QuickJS dumpMemoryUsage 格式包含 "memory_used_size: 12345" 行
        const match = dump.match(/memory_used_size:\s*(\d+)/);
        return match ? parseInt(match[1], 10) : 0;
    }

    // ── QuickJS Runtime 管理 ─────────────────────────────────

    private ensureRuntimeProcess(proc: ProcessView): RuntimeProcess {
        const existing = this.processStates.get(proc.pid) as RuntimeProcess | undefined;
        if (existing) return existing;
        const QuickJS = getQuickJSInstance();
        const runtime = QuickJS.newRuntime();
        runtime.setMemoryLimit(this.limits.memoryLimitBytes);
        runtime.setMaxStackSize(this.limits.maxStackBytes);
        const context = runtime.newContext();
        const runtimeProcess: RuntimeProcess = {
            pid: proc.pid,
            runtime,
            context,
            inbox: [],
            eventSubscriptions: new Map(),
            moduleCache: new Map(),
            moduleSources: new Map(),
            pendingPromises: new Set(),
            pendingSettlements: [],
            entryPath: null,
            timers: new Set(),
            timerMap: new Map(),
            timerCallbacks: new Map(),
            timerStates: new Map(),
            timerNextId: 1,
        };
        this.processStates.set(proc.pid, runtimeProcess);
        try {
            this.injectApis(context, proc);
        } catch (err) {
            this.processStates.delete(proc.pid);
            try { context.dispose(); } catch { /* noop */ }
            try { runtime.dispose(); } catch { /* noop */ }
            throw err;
        }
        return runtimeProcess;
    }

    // ── API 注入 / 編排 ──────────────────────────────────────

    private injectApis(context: QuickJSContext, process: ProcessView): void {
        const runtimeProcess = this.processStates.get(process.pid) as RuntimeProcess | undefined;
        const global = context.global;
        const osApi = context.newObject();
        const surface = this.buildApiSurface(process);

        for (const [name, value] of Object.entries(surface)) {
            const handle = this.toHandle(context, value, runtimeProcess, process.pid);
            context.setProp(osApi, name, handle);
            handle.dispose();
        }

        context.setProp(global, 'OS', osApi);
        osApi.dispose();

        // 注入 timer 函式
        if (runtimeProcess) {
            this.injectTimerFunctions(context, global, process.pid, runtimeProcess);
        }

        global.dispose();
    }

    // ── imports() 機制 ───────────────────────────────────────

    private configureModuleLoading(runtimeProcess: RuntimeProcess, entryPath: string, pid: number): void {
        runtimeProcess.entryPath = entryPath;
        if (runtimeProcess.importsInjected) return;

        const global = runtimeProcess.context.global;
        try {
            this.injectImportCommand(runtimeProcess.context, runtimeProcess, pid);
            this.injectImportsFunction(runtimeProcess.context, global, runtimeProcess);
            runtimeProcess.importsInjected = true;
        } finally {
            global.dispose();
        }
    }

    private getModuleSpecifiers(code: string): string[] {
        const matches = code.matchAll(
            /\b(?:import|export)\s+(?:[^'";]*?\s+from\s*)?['"]([^'"]+)['"]|\b(?:import|imports)\s*\(\s*['"]([^'"]+)['"]/g
        );
        return Array.from(matches, match => match[1] ?? match[2]);
    }

    /** 注入 import 預設模組載入方法 */
    private injectImportCommand(context: QuickJSContext, runtimeProcess: RuntimeProcess, pid: number): void {
        runtimeProcess.runtime.setModuleLoader((moduleName: unknown) => {

            const throwImportError = (msg: string) => {
                const err = context.newError(msg);
                return { error: err };
            };

            if (typeof moduleName !== 'string') {
                return throwImportError('Module name must be a string');
            }

            // ── Library imports (@-prefix) ────────────────────────────────
            // import '@packageName/libName' → look up the registered library code
            if (typeof moduleName === 'string' && moduleName.startsWith('@')) {
                const process = this.getProcess(pid);
                if (!process || !this.kernel.resolve('permissions').has(process.processAppId, Permissions.ENV_LOAD_LIBRARY)) {
                    return throwImportError('PermissionDenied: env.library.load');
                }
                const libraryId = moduleName.slice(1);
                const code = this.environmentManager.getLibraryCode(libraryId);
                if (code === undefined) {
                    return throwImportError(`Library '${moduleName}' is not registered`);
                }
                return code;
            }

            const entryPath = runtimeProcess.entryPath;
            if (!entryPath) {
                return throwImportError('imports() is not available in this context');
            }

            const resolved = this.resolveModulePath(entryPath, moduleName);
            if ('error' in resolved) {
                return throwImportError(`imports('${moduleName}'): ${resolved.error}`);
            }
            const resolvedPath = resolved.path;

            if (runtimeProcess.moduleCache.has(resolvedPath)) {
                const cached = runtimeProcess.moduleCache.get(resolvedPath) as QuickJSHandle;
                // QuickJS supports returning a pre-evaluated module handle from the loader,
                // but the TypeScript types only model string source code. The cast is safe at runtime.
                return cached.dup() as unknown as string;
            }

            const moduleSource = runtimeProcess.moduleSources.get(resolvedPath);
            if (!moduleSource) {
                return throwImportError(`imports('${moduleName}'): module not found at '${resolvedPath}'`);
            }
            const { code, type } = moduleSource;
            if (type === 'javascript') {
                return code;
            }
            else if (type === 'json') {
                try {
                    return Object.entries(JSON.parse(code)).map(([k, v]: [string, unknown]) => {
                        return "export const " + k + " = " + JSON.stringify(v) + ";";
                    }).join("\n") + "\nexport default " + code + ";";
                } catch {
                    return throwImportError(`imports('${moduleName}'): invalid JSON at '${resolvedPath}'`);
                }
            }
            else {
                return "const code = " + JSON.stringify(code) + "; export default code;";
            }
        });
    }

    /**
     * 注入 imports() 全域函式，讓應用程式可以載入同一套件中的其他檔案。
     * 使用 CommonJS-like 的 module.exports 慣例。
     */
    private injectImportsFunction(context: QuickJSContext, global: QuickJSHandle, runtimeProcess: RuntimeProcess): void {
        const self = this;

        const throwImportError = (msg: string) => {
            const err = context.newError(msg);
            return { error: err };
        };

        const importsFn = context.newFunction('imports', (...args: any[]) => {
            if (args.length === 0) {
                return throwImportError('imports() requires a module path argument');
            }

            const modulePath = context.dump(args[0]);
            if (typeof modulePath !== 'string' || modulePath.length === 0) {
                return throwImportError('imports() argument must be a non-empty string');
            }

            const entryPath = runtimeProcess.entryPath;
            if (!entryPath) {
                return throwImportError('imports() is not available in this context');
            }

            // 解析並驗證路徑
            const resolved = self.resolveModulePath(entryPath, modulePath);
            if ('error' in resolved) {
                return throwImportError(`imports('${modulePath}'): ${resolved.error}`);
            }
            const resolvedPath = resolved.path;

            if (runtimeProcess.moduleCache.has(resolvedPath)) {
                const cached = runtimeProcess.moduleCache.get(resolvedPath) as QuickJSHandle;
                return cached.dup();
            }

            const moduleSource = runtimeProcess.moduleSources.get(resolvedPath);
            if (!moduleSource) {
                return throwImportError(`imports('${modulePath}'): module not found at '${resolvedPath}'`);
            }
            const { code } = moduleSource;

            // 以 CommonJS-like IIFE 包裝，提供 module.exports / exports
            const wrapped =
                '(function(){var module={exports:{}};var exports=module.exports;\n' +
                code +
                '\n;return module.exports;})()';

            const result = context.evalCode(wrapped);
            if (result.error) {
                const err = context.dump(result.error);
                result.error.dispose();
                const detail = typeof err === 'object' && err?.message ? err.message : String(err);
                return throwImportError(`imports('${modulePath}'): ${detail}`);
            }

            // 快取 QuickJS handle（保持存活），回傳複本給呼叫端
            runtimeProcess.moduleCache.set(resolvedPath, result.value);
            return result.value.dup();
        });

        context.setProp(global, 'imports', importsFn);
        importsFn.dispose();
    }

    // ── Timer 注入 ───────────────────────────────────────────

    /**
     * 注入 setTimeout / setInterval / clearTimeout / clearInterval。
     * 回呼在 host-side 觸發後透過 context.callFunction 呼叫 QuickJS 函式。
     */
    private injectTimerFunctions(context: QuickJSContext, global: QuickJSHandle, pid: number, runtimeProcess: RuntimeProcess): void {
        const self = this;

        const makeTimerFn = (repeat: boolean) =>
            context.newFunction(repeat ? 'setInterval' : 'setTimeout', (...args: any[]) => {
                if (args.length === 0) return context.undefined;
                const callbackHandle = args[0];
                if (context.typeof(callbackHandle) !== 'function') {
                    return context.undefined;
                }
                const requestedDelay = Number(args.length > 1 ? (context.dump(args[1]) ?? 0) : 0);
                const delay = Number.isFinite(requestedDelay) ? Math.min(2147483647, Math.max(0, requestedDelay)) : 0;

                const callbackDup = callbackHandle.dup();
                // 回收已釋放的 guest ID，避免 ID 無限遞增
                let guestId: number;
                if (runtimeProcess.timerFreeIds && runtimeProcess.timerFreeIds.length > 0) {
                    guestId = runtimeProcess.timerFreeIds.pop()!;
                } else {
                    guestId = runtimeProcess.timerNextId++;
                }

                const dispose = () => {
                    if (timer.hostId !== null) {
                        window.clearTimeout(timer.hostId);
                        runtimeProcess.timers.delete(timer.hostId);
                    }
                    runtimeProcess.timerMap.delete(guestId);
                    runtimeProcess.timerStates.delete(guestId);
                    runtimeProcess.timerCallbacks.delete(guestId);
                    if (!runtimeProcess.timerFreeIds) runtimeProcess.timerFreeIds = [];
                    runtimeProcess.timerFreeIds.push(guestId);
                    if (callbackDup.alive) callbackDup.dispose();
                };
                const timer: RuntimeTimer = {
                    hostId: null,
                    dueAt: 0,
                    remaining: delay,
                    schedule: wait => {
                        timer.remaining = wait;
                        timer.dueAt = performance.now() + wait;
                        const hostId = window.setTimeout(fire, wait);
                        timer.hostId = hostId;
                        runtimeProcess.timers.add(hostId);
                        runtimeProcess.timerMap.set(guestId, hostId);
                    },
                };
                const fire = () => {
                    if (timer.hostId !== null) runtimeProcess.timers.delete(timer.hostId);
                    timer.hostId = null;
                    runtimeProcess.timerMap.delete(guestId);
                    if (self.processStates.get(pid) !== runtimeProcess) return;
                    if (self.getProcess(pid)?.status !== 'running') {
                        timer.remaining = 0;
                        return;
                    }
                    try {
                        self.withExecutionBudget(runtimeProcess, () => {
                            const result = context.callFunction(callbackDup, context.undefined);
                            if (result.error) {
                                self.monitor?.recordDiagnostic('GuestError', pid);
                                console.error('[Runtime] timer callback failed:', context.dump(result.error));
                                result.error.dispose();
                            } else {
                                result.value.dispose();
                            }
                            const jobs = context.runtime.executePendingJobs();
                            if (jobs.error) {
                                self.monitor?.recordDiagnostic('GuestError', pid);
                                console.error('[Runtime] timer promise jobs failed:', jobs.error.context.dump(jobs.error));
                            }
                            jobs.dispose();
                        });
                    } catch (err) {
                        console.warn('[Runtime] timer callback error (context may be disposed):', err);
                        if (runtimeProcess.timerStates.has(guestId)) dispose();
                        return;
                    }
                    if (runtimeProcess.timerStates.get(guestId) !== timer) return;
                    if (!repeat) {
                        dispose();
                    } else if (self.getProcess(pid)?.status === 'running') {
                        timer.schedule(delay);
                    } else {
                        timer.remaining = delay;
                    }
                };
                runtimeProcess.timerStates.set(guestId, timer);
                runtimeProcess.timerCallbacks.set(guestId, callbackDup);
                timer.schedule(delay);

                return context.newNumber(guestId);
            });

        const makeClearFn = (name: string) =>
            context.newFunction(name, (...args: any[]) => {
                if (args.length === 0) return context.undefined;
                const guestId = context.dump(args[0]);
                if (typeof guestId !== 'number') return context.undefined;
                const timer = runtimeProcess.timerStates.get(guestId);
                if (timer) {
                    if (timer.hostId !== null) {
                        window.clearTimeout(timer.hostId);
                        runtimeProcess.timers.delete(timer.hostId);
                    }
                    runtimeProcess.timerMap.delete(guestId);
                    runtimeProcess.timerStates.delete(guestId);
                    const cb = runtimeProcess.timerCallbacks.get(guestId);
                    if (cb) { try { cb.dispose(); } catch { /* noop */ } }
                    runtimeProcess.timerCallbacks.delete(guestId);
                    if (!runtimeProcess.timerFreeIds) runtimeProcess.timerFreeIds = [];
                    runtimeProcess.timerFreeIds.push(guestId);
                }
                return context.undefined;
            });

        const setTimeoutFn = makeTimerFn(false);
        const setIntervalFn = makeTimerFn(true);
        const clearTimeoutFn = makeClearFn('clearTimeout');
        const clearIntervalFn = makeClearFn('clearInterval');

        context.setProp(global, 'setTimeout', setTimeoutFn);
        context.setProp(global, 'setInterval', setIntervalFn);
        context.setProp(global, 'clearTimeout', clearTimeoutFn);
        context.setProp(global, 'clearInterval', clearIntervalFn);

        setTimeoutFn.dispose();
        setIntervalFn.dispose();
        clearTimeoutFn.dispose();
        clearIntervalFn.dispose();
    }

    /**
     * 將相對模組路徑解析為絕對 URL，並驗證不會逃離套件目錄。
     * entryPath 可為本機相對路徑或遠端絕對 URL；modulePath 必須是相對路徑。
     */
    private resolveModulePath(entryPath: string, modulePath: string, directory?: string): { path: string } | { error: string } {
        // 拒絕絕對路徑（modulePath 必須是相對路徑）
        if (modulePath.startsWith('/') || modulePath.startsWith('\\')) {
            return { error: 'absolute paths are not allowed' };
        }
        // 拒絕含有 protocol 的路徑
        if (/^[a-z]+:/i.test(modulePath)) {
            return { error: 'protocol paths are not allowed' };
        }

        try {
            // 遠端應用程式的 entryPath 是絕對 URL；本機應用程式是相對路徑。
            const isRemote = /^(?:https?|sentryos-local):\/\//i.test(entryPath);
            const normalizedEntry = entryPath.endsWith('/') ? entryPath : entryPath + '/';
            const base = isRemote
                ? new URL(normalizedEntry)
                : new URL(normalizedEntry, globalThis.location.origin);
            const reference = directory ? new URL(directory, base) : base;
            if (reference.protocol !== base.protocol || reference.host !== base.host || !reference.href.startsWith(base.href)) {
                return { error: 'module directory is outside the application package' };
            }
            const resolved = new URL(modulePath, reference);

            // 解析後的 origin 必須與應用程式的 entryPath origin 相同（不允許跳至第三方 origin）
            if (resolved.origin !== base.origin || resolved.protocol !== base.protocol || resolved.host !== base.host) {
                return { error: 'cross-origin imports are not allowed' };
            }

            const resolvedHref = resolved.href;
            const boundary = base.href;

            // 安全性：解析後的路徑必須在套件目錄內，禁止跨應用程式存取
            if (!resolvedHref.startsWith(boundary)) {
                return { error: `cannot access files outside the application package ('${boundary}')` };
            }

            return { path: resolvedHref };
        } catch {
            return { error: 'invalid module path' };
        }
    }

    private getResponseType(text: string): ResponseType {
        if (/json/i.test(text)) return 'json';
        if (/javascript/i.test(text)) return 'javascript';
        return 'text';
    }

    // ── 型別轉換（JS 值 → QuickJS Handle）──────────────────

    private toHandle(
        context: QuickJSContext,
        value: HostApiValue,
        runtimeProcess?: RuntimeProcess,
        pid?: number,
    ): QuickJSHandle {
        if (value === null) return context.null;
        if (value === undefined) return context.undefined;
        if (typeof value === 'boolean') return value ? context.true : context.false;
        if (typeof value === 'number') return context.newNumber(value);
        if (typeof value === 'string') return context.newString(value);

        if (typeof value === 'function') {
            return context.newFunction('hostApiFn', (...args: any[]) => {
                const jsArgs = args.map((arg) => context.dump(arg));
                const out = (value as HostApiFunction)(...jsArgs);
                if (out instanceof Promise) {
                    if (!runtimeProcess || pid === undefined) {
                        throw new Error('Cannot bridge a Promise without an active runtime process');
                    }
                    return this.toQuickJSPromise(context, out, runtimeProcess, pid);
                }
                return this.toHandle(context, this.normalizeReturnValue(out), runtimeProcess, pid);
            });
        }

        if (Array.isArray(value)) {
            const arr = context.newArray();
            value.forEach((item, index) => {
                const itemHandle = this.toHandle(context, item, runtimeProcess, pid);
                context.setProp(arr, index, itemHandle);
                itemHandle.dispose();
            });
            return arr;
        }

        const obj = context.newObject();
        for (const [k, v] of Object.entries(value)) {
            const child = this.toHandle(context, v as HostApiValue, runtimeProcess, pid);
            context.setProp(obj, k, child);
            child.dispose();
        }
        return obj;
    }

    private toQuickJSPromise(
        context: QuickJSContext,
        promise: Promise<unknown>,
        runtimeProcess: RuntimeProcess,
        pid: number,
    ): QuickJSHandle {
        if (runtimeProcess.pendingPromises.size >= 256) {
            void promise.catch(error => console.warn('[Runtime] Unbridged host promise rejected:', error));
            throw new Error('Too many pending host promises');
        }
        const deferred = context.newPromise();
        runtimeProcess.pendingPromises.add(deferred);

        const settle = (value: unknown, rejected: boolean): void => {
            if (!deferred.alive || this.processStates.get(pid) !== runtimeProcess) {
                deferred.dispose();
                runtimeProcess.pendingPromises.delete(deferred);
                return;
            }
            if (this.getProcess(pid)?.status === 'suspended') {
                runtimeProcess.pendingSettlements.push(() => settle(value, rejected));
                return;
            }

            let resultHandle: QuickJSHandle;
            try {
                resultHandle = rejected
                    ? context.newError(value instanceof Error ? value.message : String(value))
                    : this.toHandle(context, this.normalizeReturnValue(value), runtimeProcess, pid);
                if (rejected) deferred.reject(resultHandle);
                else deferred.resolve(resultHandle);
                resultHandle.dispose();
            } catch (error) {
                const errorHandle = context.newError(error instanceof Error ? error.message : String(error));
                deferred.reject(errorHandle);
                errorHandle.dispose();
            }

            runtimeProcess.pendingPromises.delete(deferred);
            this.withExecutionBudget(runtimeProcess, () => {
                const jobs = runtimeProcess.runtime.executePendingJobs();
                if (jobs.error) {
                    this.monitor?.recordDiagnostic('GuestError', pid);
                    console.error('[Runtime] Failed to execute pending QuickJS promise jobs', jobs.error.context.dump(jobs.error));
                }
                jobs.dispose();
            });
        };

        void promise.then(
            value => settle(value, false),
            error => settle(error, true),
        );
        return deferred.handle;
    }
}

export { ScriptRuntime };
