# ScriptRuntime

QuickJS 預設限制每個程序的執行時間（300 ms）、記憶體（64 MiB）和堆疊（1 MiB）。
系統部署者可在 `SystemBootstrapConfig.quickjs` 設定
`executionTimeoutMs`、`memoryLimitBytes` 和 `maxStackBytes`，值須為正整數。

QuickJS 程序暫停時保留計時器剩餘時間，恢復後不補發錯過的週期回呼。UI、事件及 IPC 回呼會排隊，最多 256 個；超出時回報或記錄 `InboxFull`。非同步 Host Promise 最多允許 256 個尚未完成的請求，暫停期間已完成的結果在恢復後處理。終止程序會釋放這些佇列。其他語言執行期必須實作暫停能力，否則會明確回傳不支援。
這些限制適用於原生 QuickJS；其他 runtime 插件必須自行實作資源限制。

**檔案**：`src/runtime/ScriptRuntime.ts`（繼承 `BaseRuntime`，型別定義：`src/runtime/types.ts`）

基於 QuickJS-emscripten 的沙箱執行引擎。繼承 `BaseRuntime` 取得共用邏輯（IPC、事件訂閱、API 表面建構）。負責建立 QuickJS Runtime/Context、注入 OS API、Timer 函式、模組載入（`imports()`）以及程序資源釋放。

> Host API 的註冊與管理已移至 [RuntimeRegistry](runtime-registry.md)。`ScriptRuntime` 透過 `BaseRuntime.buildApiSurface()` 自動合併內建 API 與中央 API。

---

## API

| 方法 | 簽章 | 說明 |
|------|------|------|
| `execute()` | `(pid, code, timeoutMs?, entryPath?) → RuntimeResult<unknown>` | 在指定程序中執行程式碼 |
| `evaluateInContext()` | `(pid, code) → RuntimeResult<unknown>` | 在已有上下文中執行代碼（不重新注入 API），用於載入程式庫 |
| `destroyProcessRuntime()` | `(pid) → void` | 銷毀單一程序的 QuickJS runtime/context 並清理所有 timer |
| `destroyAll()` | `() → void` | 銷毀所有程序 |

---

## execute()

```typescript
execute(pid: number, code: string, timeoutMs?: number, entryPath?: string): RuntimeResult<unknown>
```

- `timeoutMs`：預設為設定值或 300ms，超時後透過 QuickJS 中斷處理器停止執行
- `entryPath`：首次指定時注入 `imports()` 全域函式與 ESModule loader
- 執行時間由 `SystemMonitor.recordExecution()` 記錄

---

## Timer 系統

注入四個全域函式：`setTimeout`、`setInterval`、`clearTimeout`、`clearInterval`。

### ID 回收機制

Timer guest ID（回傳給沙箱應用程式的 ID）使用 `timerFreeIds` 陣列回收。當 setTimeout 單次觸發完成或呼叫 clearTimeout/clearInterval 時，guest ID 會被推入 `timerFreeIds` 供後續重複使用，避免 ID 無限遞增。

```
新 Timer → 檢查 timerFreeIds.pop() → 有空閒 ID 則復用
                                     → 無空閒 ID 則 timerNextId++
```

### 清理流程

程序銷毀時（`destroyProcessRuntime`）：
1. 清除所有 host-side timers（`window.clearTimeout` / `window.clearInterval`）
2. 清空 `timerMap`
3. Dispose 所有 `timerCallbacks` 中的 QuickJS handle
4. Dispose context 與 runtime

---

## 模組載入（imports）

### import 語法（ESModule-like）

透過 QuickJS 的 `setModuleLoader` 實作：

```javascript
import { foo } from '@packageName/libName';  // @-prefix → 載入已註冊程式庫
import { bar } from './relative/path.js';    // 相對路徑 → 從 entryPath 解析
```

- `@` 前綴：從 `EnvironmentManager.getLibraryCode()` 取得已註冊程式庫
- 相對路徑：基於 `entryPath` 解析，支援 `.js`（直接執行）、`.json`（轉為 export）、其他格式（export default 字串）
- 相對模組在應用程式執行前以非同步 `fetch` 預載；請使用字串常量作為 `import` / `imports()` 路徑，執行期計算出的模組路徑不會同步發出網路請求。

`OS.network.request()` 回傳 QuickJS Promise，可使用 `.then()` 或 `async` / `await`；程序結束時未完成的 host 請求 Promise 會被清理。
Lua runtime 透過 Wasmoon 的 Promise 介面使用 `:next(function(result) ... end)` 和
`:catch(function(error) ... end)`；同步執行的主執行緒不可使用 `:await()`。

Library 的主來源依 manifest 的 `engine` 註冊（省略時為 `quickjs`），
`libraryVariants` 可在同一項目中為其他引擎指定來源檔案。
其他 runtime 需提供同名、對應引擎的 Library 版本，否則
`OS.env.loadLibrary()` 回傳 `LibraryNotSupportedForRuntime`，不會嘗試解析其他語言。
透過模組載入器匯入系統 Library 同樣需要 `env.library.load` 權限。
QuickJS 的 `loadLibrary()` 支援具名宣告；`import`、具名匯出別名、`export default` 與 re-export
應使用模組載入器，不支援時回傳 `UnsupportedModuleSyntax`。

manifest 可設定 `"entryFormat": "binary"`，使用支援 `executeBinary()` 的 runtime
接收原始位元組；省略時為文字。RISC-V 的 Host API syscall 對非同步呼叫回傳
`{ success: true, data: { pending: true, requestId } }`。以 syscall 7 呼叫
`__async.poll` 並傳入 `[requestId]` 取得結果；等待期間可使用 syscall 10 讓出執行，
稍後自動繼續。RISC-V 事件與 IPC 透過 `receive` 佇列讀取，不執行 JavaScript 回呼。
這些 RISC-V ABI 需要相應版本的外部 runtime 插件；`public/plugins/*.js` 由外部安裝，
不屬於此儲存庫的版本控制。內建 stdlib 目前只有 QuickJS 版本。

### imports() 函式（CommonJS-like）

```javascript
const module = imports('./path/to/module.js');
```

以 IIFE 包裝提供 `module.exports` / `exports`，回傳值會被快取於 `moduleCache`（QuickJS handle 生命週期與程序綁定）。

---

## RuntimeProcess 狀態

```typescript
type RuntimeProcess = BaseProcessState & {
  runtime: QuickJSRuntime;
  context: QuickJSContext;
  moduleCache: Map<string, QuickJSHandle>;  // 已載入模組路徑 → 匯出值
  importsInjected?: boolean;
  timers: Set<number>;                       // host-side timer ID 集合
  timerMap: Map<number, number>;             // guest ID → host timer ID
  timerCallbacks: Map<number, QuickJSHandle>; // guest ID → callback handle
  timerNextId: number;
  timerFreeIds?: number[];                   // 已回收可復用的 guest ID
};
```

---

## 錯誤類型

| 錯誤 | 說明 |
|------|------|
| `ProcessNotFound` | pid 不存在 |
| `ProcessNotRunning` | 程序狀態非 running |
| `RuntimeError` | QuickJS 執行時錯誤（data 包含錯誤資訊） |
| `PermissionDenied` | 權限不足 |
| `InvalidTarget` | 無效目標 |
