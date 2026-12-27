// ── IRuntime ─────────────────────────────────────────────────
// 所有 Script Runtime 實作必須遵守的公開介面。
// 新增 Runtime 引擎（例如 Lua、Python）只需實作此介面，
// 即可透過 RuntimeRegistry 接入現有的應用程式生命週期管理。

import type { Message, RuntimeResult, RuntimeMemoryUsage } from './types';

interface IRuntime {
    // ── 程式碼執行 ──────────────────────────────────────────
    /** 在指定 PID 的沙箱中執行程式碼。第一次呼叫時以 entryPath 決定套件根目錄。 */
    execute(pid: number, code: string, timeoutMs?: number, entryPath?: string): RuntimeResult<unknown>;
    executeBinary?(pid: number, code: ArrayBuffer, timeoutMs?: number, entryPath?: string): RuntimeResult<unknown>;
    /** 在執行入口程式碼前非同步準備其模組依賴（若引擎支援）。 */
    prepareModules?(pid: number, code: string, entryPath: string): Promise<RuntimeResult<string>>;
    /** 在已存在的程序上下文中評估程式碼（不重新注入 API），用於載入程式庫。 */
    evaluateInContext(pid: number, code: string): RuntimeResult<unknown>;

    // ── 程序生命週期 ────────────────────────────────────────
    destroyProcessRuntime(pid: number): void;
    destroyAll(): void;
    /** Optional: freeze and resume all guest callbacks for a process. */
    suspendProcess?(pid: number): RuntimeResult<void>;
    resumeProcess?(pid: number): RuntimeResult<void>;

    // ── 記憶體使用量 ────────────────────────────────────────
    /** 回傳此 Runtime 引擎的記憶體使用量估算。 */
    getMemoryUsage(): RuntimeMemoryUsage;

    // ── 事件派發 ────────────────────────────────────────────
    dispatchUiEvent(processAppId: string, event: Record<string, unknown>): RuntimeResult<unknown>;
    dispatchConsoleInput(processAppId: string, line: string): RuntimeResult<unknown>;
    dispatchKeyboardEvent(processAppId: string, event: Record<string, unknown>): RuntimeResult<unknown>;
    dispatchFileOpen(processAppId: string, fileInfo: Record<string, unknown>): RuntimeResult<unknown>;
    dispatchDialogResult(processAppId: string, result: Record<string, unknown>): RuntimeResult<unknown>;
    /** Enqueue a message in the target runtime, if it supports IPC. */
    deliverMessage?(message: Message): RuntimeResult<boolean>;
}

export type { IRuntime };
