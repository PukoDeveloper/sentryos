# SentryOS

一個在瀏覽器中運行的微型作業系統，使用 TypeScript + Vite 構建，透過 QuickJS WASM 執行應用程式。

![TypeScript](https://img.shields.io/badge/TypeScript-5.9-blue)
![Vite](https://img.shields.io/badge/Vite-7.x-646CFF)
![QuickJS](https://img.shields.io/badge/QuickJS-WASM-orange)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)

## AI 生成聲明

> 本專案的程式碼與文件大量使用 AI 輔助生成（GitHub Copilot）。所有內容均經過人工審查，但可能仍存在錯誤或不完善之處。使用前請自行評估。

## 特色

- **QuickJS WASM 沙箱** — QuickJS 應用程式各有獨立執行環境，並透過 Host API 與主機互動
- **細粒度權限系統** — 支援萬用字元匹配的階層式權限控制，應用程式只能存取被授權的 API
- **視窗管理系統** — 支援拖曳、縮放、最大化/最小化、Z-Index 管理、8 方向調整大小
- **程序生命週期** — 程序啟動、終止與父子程序關係；暫停／恢復仍有待完善
- **事件匯流排** — 權限門控的事件訂閱/發射機制，支援跨程序通訊 (IPC)
- **虛擬檔案系統** — 分層儲存空間（系統/應用/使用者/快取），含容量限制
- **桌面環境** — 工作列、開始選單、通知系統、開機動畫
- **系統監控** — 內建 SystemMonitor 追蹤事件、API 呼叫、權限檢查與效能數據
- **應用程式類型** — 支援 Window、Console、Service、Library 四種應用類型

## 支援狀態與信任

QuickJS 是系統原生支援的語言執行期；Lua、RISC-V 等語言插件屬實驗性擴充，必須另外安裝。隨附的 App 和插件不一定是官方支援或受信任的核心元件。

插件會在瀏覽器主機環境執行，甚至在 `setup()` 前匯入時就能執行程式碼；其宣告的權限不是主機沙箱。請只載入部署者信任的插件，並參閱[插件開發指南](./docs/plugin-development/guide.md)。

應用程式的高風險、未知及萬用字元權限須經使用者同意；拒絕會阻止啟動，但保留應用程式及資料，之後可重新啟動以再次審查。可在系統設定的應用程式詳情撤回同意；這會停止該 App 及其子程序，撤回 Library 則需重新啟動系統。授權依瀏覽器和登入身分保存，優先使用認證服務提供的穩定 `subject`；若沒有 `subject`，則使用認證端點與登入名稱，隔離程度取決於認證服務能否穩定且唯一地識別名稱。舊版權限快取不視為新授權。

系統以建置時產生的明確清單與內容雜湊識別核心 App 和原生函式庫，並信任系統建置及部署本身；這不是數位簽章，也不能防範控制部署或同源環境者。一般 App 無法透過系統儲存 API 讀寫同意紀錄，但受信任的主機插件和同源程式仍可繞過此限制。

為避免未驗證的程式繼承核心 App 權限，已驗證的核心 App 只能載入已驗證的核心函式庫；因此核心終端的 `load` 命令無法載入第三方函式庫。插件仍可作為受信任主機擴充進行自訂。

## 快速開始

### 環境需求

- Node.js 20.19+ or 22.12+
- npm

### 安裝與開發

```bash
# 安裝依賴
npm install

# 啟動開發伺服器
npm run dev

# 建置
npm run build

# 執行自動化測試
npm test

# 安裝 Chromium 並執行真實瀏覽器測試
npx playwright install chromium
npm run test:e2e

# 預覽建置結果
npm run preview
```

### 最小核心正式版

正式發布使用固定版本 **1.0.0**。執行 `npm run build:release` 會產生可部署的 `dist/` 靜態網站；該版本不打包任何內建 APP 或 Plugin，應用程式與插件目錄均為空。GitHub Actions 的建置 artifact 也使用此最小核心設定。

部署前，請在網站根目錄設定 `auth.config.json`，指向可用的 HTTPS 認證服務；未設定時登入會被拒絕。正式版不包含開發用測試登入或範例認證端點。

開發伺服器預設只監聽 `127.0.0.1`。當 `public/auth.config.json` 不存在時，
`npm run dev` 會自動啟動本機測試登入端點，並在終端機顯示臨時密碼。
登入名稱是 `developer`（可在登入畫面點選名稱旁的編輯按鈕），密碼每次重啟後都會變更。
此端點僅供本機開發，不能用於正式環境；已有 `public/auth.config.json` 時則使用該設定，不啟動測試端點。
瀏覽器測試使用此本機開發登入，執行時不可存在 `public/auth.config.json`；測試會啟動並關閉自己的開發伺服器。若要使用本機 Chromium，可設定 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`。
瀏覽器測試也輸出開發模式啟動時間、資源傳輸量和開關背景模糊時的截圖取樣時間。這是單機、未打包、含登入與截圖開銷的粗略診斷，不代表正式環境或單獨的 GPU 模糊成本；正式 bundle 大小以 `npm run build` 的輸出為準。

開發伺服器會在本機目錄中非核心 App 的 JS、Lua、RISC-V 組語入口檔變更時重新啟動其執行中的實例；亦可在瀏覽器開發工具執行 `window.__sentryosDevReload('app-id')`。重載會終止舊程序並清理視窗和計時器，未保存的記憶體狀態會遺失。它不適用於核心 App、Library、遠端 App、暫停中程序或具有父子程序的實例；manifest 或其他依賴變更時必須重新載入頁面，以重新執行完整審查。重載失敗會顯示錯誤，正式建置不包含此功能。

實驗性插件測試只在 `public/plugins/lua-runtime.js` 和 `public/plugins/riscv-runtime.js` 存在時執行。手動執行 CI 時可提供本儲存庫中受信任的 Actions run ID，下載名為 `sentryos-experimental-plugins`、根目錄包含這兩個檔案的 artifact 並執行插件整合測試。插件具主機權限，請勿執行不信任的 artifact。

桌面焦點位於非文字輸入區時，可用 `Alt+Shift+M` 最大化或還原焦點視窗、`Alt+Shift+N` 最小化、`Alt+Shift+W` 關閉，以及 `Alt+Shift+F` 將鍵盤焦點移入視窗。瀏覽器、作業系統或輸入法可能攔截快捷鍵；減少動態效果遵循系統的 `prefers-reduced-motion` 設定。

## 專案結構

```
sentryos/
├── index.html              # 入口 HTML
├── package.json
├── tsconfig.json
├── vite.config.ts
├── src/
│   ├── main.ts             # 應用程式入口
│   ├── style.css           # 全域樣式
│   ├── api/                # Host API 註冊層（13 個模組）
│   │   ├── index.ts        # 集中註冊入口
│   │   ├── consoleApi.ts   # Console 輸出
│   │   ├── dialogApi.ts    # 對話框
│   │   ├── envApi.ts       # 環境變數 / Library / 命令
│   │   ├── installApi.ts   # 應用程式安裝
│   │   ├── monitorApi.ts   # 系統監控統計
│   │   ├── networkApi.ts   # 網路請求
│   │   ├── notificationApi.ts # 通知系統
│   │   ├── registryApi.ts  # 系統登錄
│   │   ├── settingsApi.ts  # 系統設定
│   │   ├── shellApi.ts     # 系統指令
│   │   ├── storageApi.ts   # 儲存查詢
│   │   ├── systemApi.ts    # 程序終止
│   │   └── uiApi.ts        # 視窗 & UI tree
│   ├── application/        # 應用程式管理
│   │   ├── AppInstaller.ts        # 核心層安裝對話框
│   │   ├── ApplicationCatalog.ts  # Manifest 載入器
│   │   ├── ApplicationLauncher.ts # 集中啟動邏輯
│   │   └── ApplicationManager.ts  # 應用定義登錄簿
│   ├── auth/
│   │   └── AuthProvider.ts        # 使用者驗證
│   ├── bootstrap/
│   │   └── systemBootstrap.ts  # 系統初始化與 API 註冊
│   ├── console/
│   │   ├── AnsiParser.ts    # ANSI 控制碼解析
│   │   └── KernelConsole.ts # 核心層主控台
│   ├── dialog/
│   │   └── DialogManager.ts # 對話框管理
│   ├── environment/
│   │   └── EnvironmentManager.ts  # 環境變數、自動啟動、程式庫
│   ├── events/
│   │   └── EventBus.ts      # 權限門控事件匯流排
│   ├── kernel/              # 核心抽象
│   │   ├── Kernel.ts        # 服務定位容器
│   │   ├── constants.ts     # 權限字串、事件名稱、預設值
│   │   └── types.ts         # 共用型別定義
│   ├── language/
│   │   ├── LanguageManager.ts # 多語言 i18n 管理
│   │   └── systemPacks.ts   # 內建語言包
│   ├── monitor/
│   │   └── SystemMonitor.ts  # 系統監控追蹤器
│   ├── network/
│   │   ├── AllowlistNetworkManager.ts # 允許清單網路管理
│   │   └── NetworkAdapter.ts          # 網路介面卡抽象
│   ├── notification/
│   │   └── NotificationManager.ts # 全域通知系統
│   ├── permissions/
│   │   └── PermissionsManager.ts  # 萬用字元權限管理
│   ├── plugin/
│   │   ├── PluginContext.ts  # 插件執行上下文
│   │   └── PluginManager.ts  # 插件管理
│   ├── process/
│   │   ├── Process.ts       # 程序資料模型
│   │   └── ProcessManager.ts # 程序生命週期管理
│   ├── registry/
│   │   └── SystemRegistry.ts # 系統登錄表
│   ├── runtime/
│   │   ├── QuickJsInit.ts   # QuickJS WASM 初始化
│   │   ├── ScriptRuntime.ts # QuickJS 沙箱執行引擎
│   │   └── types.ts         # Runtime 型別定義
│   ├── storage/
│   │   └── FileSystem.ts    # 虛擬檔案系統
│   ├── ui/
│   │   ├── Bios.ts          # 開機日誌 & 錯誤畫面
│   │   └── DesktopShell.ts  # 工作列、開始選單、覆蓋層
│   └── window/
│       ├── WindowManager.ts # 視窗管理、拖曳、焦點
│       └── types.ts         # 視窗型別定義
├── public/
│   ├── app.json             # 應用程式目錄
│   ├── plugins.json         # 插件目錄
│   └── apps/                # 內建應用程式
│       ├── example/         # 範例應用
│       ├── stdlib/          # 標準函式庫
│       ├── terminal/        # 終端機
│       ├── task-manager/    # 工作管理員
│       ├── file-manager/    # 檔案管理器
│       ├── file-picker/     # 檔案選擇器
│       ├── text-manager/    # 文字編輯器
│       ├── utilities/       # 計算機、時鐘等實用工具
│       ├── settings/        # 系統設定
│       └── developer-tools/ # 開發者工具
└── docs/                    # 完整技術文件
```

## 架構概覽

```
┌─────────────────────────────────────────────┐
│                  Entry                       │
│                 main.ts                      │
├─────────────────────────────────────────────┤
│               Bootstrap                      │
│            systemBootstrap.ts                │
├─────────────────────────────────────────────┤
│          Kernel (Service Locator)            │
│         Kernel.ts │ constants │ types        │
├─────────────────────────────────────────────┤
│              Core Modules                    │
│  ScriptRuntime │ ProcessManager │ EventBus  │
│  Permissions   │ WindowManager  │ Storage   │
│  Environment   │ Notification   │ Monitor   │
│  ApplicationManager │ ApplicationLauncher    │
│  Network │ Registry │ Dialog │ AppInstaller  │
│  Auth │ Console │ Language │ Plugin         │
├─────────────────────────────────────────────┤
│                 API Layer                    │
│  ui │ system │ storage │ env │ console      │
│  shell │ notification │ monitor │ settings  │
│  network │ registry │ dialog │ install      │
├─────────────────────────────────────────────┤
│                   UI                         │
│          Bios │ DesktopShell                 │
├─────────────────────────────────────────────┤
│             Public Apps (沙箱)               │
│   example │ terminal │ task-manager │ stdlib │
│   file-manager │ file-picker │ text-manager  │
│   utilities │ settings │ developer-tools    │
└─────────────────────────────────────────────┘
```

應用程式透過 Host API（`OS.process`、`OS.event`、`OS.ui`、`OS.storage` 等）與系統互動，Host API 依權限設定進行檢查。

## 認證設定

正式環境登入需要在 `public/auth.config.json` 設定 HTTPS `AUTH_ENDPOINT`。伺服器需驗證使用者憑證，並回傳非空 `userkey`。未設定有效端點時系統會拒絕登入，不提供預設密碼或本機回退。只有開發伺服器提供的同源 loopback 測試端點允許使用 HTTP。範例格式見 [`public/auth.config.json.example`](./public/auth.config.json.example)；範例網址不是可用的認證服務。

## 開發應用程式

1. 建立 `public/apps/<name>/` 目錄
2. 新增 `manifest.json`：
   ```json
   {
     "name": "我的應用",
     "version": "1.0.0",
     "apps": [{
       "id": "my-app",
       "name": "我的應用",
       "main": "main.js",
       "type": "Window",
       "permissions": ["window.create", "event.subscribe.window.ui", "event.emit.window.ui"]
     }]
   }
   ```
3. 新增 `main.js`：
   ```javascript
   var win = ui.createWindow({ title: '我的應用', width: 400, height: 300 });
   ui.initialize(win.data, [
     ui.label('Hello, SentryOS!')
   ]);
   ```
4. 在 `public/app.json` 中加入 `"app/<name>"`

詳細說明請參閱 [開發指南](./docs/app-development/guide.md)。

## 可用的 Host API

| API | 說明 | 權限 |
|-----|------|------|
| `OS.pid` / `OS.spawnChild` | 程序資訊、子程序、終止 | 依操作而異 |
| `OS.subscribe` / `OS.emit` | 事件訂閱/發射 | `event.subscribe.*` / `event.emit.*` |
| `OS.sendToChild` / `OS.receive` | 跨程序通訊 | 依操作而異 |
| `OS.ui` | 視窗建立與 UI 元件 | `window.create` |
| `OS.system` | 系統級操作 | `process.terminate` |
| `OS.storage` | 儲存空間查詢 | `storage.usage` |
| `OS.env` | 環境變數、程式庫、命令註冊 | `env.read` / `env.write` / `env.library.load` |
| `OS.console` | Console 輸出 | `console.write` |
| `OS.shell` | 系統指令（程序/應用/視窗/sysinfo） | `process.list` / `shell.*` |
| `OS.notification` | 通知系統（發送/關閉） | `notification.send` |
| `OS.monitor` | 系統監控統計（事件/API/權限/程序） | `monitor.read` |
| `OS.settings` | 系統設定（桌布、主題、工作列等） | `settings.read` / `settings.write` |
| `OS.network` | 網路請求（受允許清單控管） | `network.request` |
| `OS.registry` | 系統登錄表讀寫 | `registry.read` / `registry.write` |
| `OS.dialog` | 對話框（開啟/關閉/回呼） | — |
| `OS.system.requestInstall` | 應用程式安裝（遠端 manifest） | — |

## 技術文件

完整架構與 API 文件位於 [`docs/`](./docs/) 目錄，包含：

- [架構總覽](./docs/architecture/overview.md)
- [核心元件文件](./docs/core/)
- [視窗系統](./docs/window-system/window-system.md)
- [Host API 參考](./docs/app-development/host-api.md)
- [Manifest 規格](./docs/app-development/manifest.md)
- [資料流圖](./docs/data-flow/data-flow.md)

授權、漏洞回報及程式碼可確認的資料處理說明：[LICENSE](./LICENSE)、[SECURITY.md](./SECURITY.md)、[PRIVACY.md](./PRIVACY.md)。

## 技術棧

- **TypeScript 5.9** — 型別安全的核心系統
- **Vite 7** — 開發伺服器與建置工具
- **QuickJS (quickjs-emscripten)** — WASM 沙箱執行應用程式 JavaScript
- **純 CSS** — 無框架依賴的桌面環境樣式


