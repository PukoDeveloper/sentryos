# Manifest 格式

應用程式透過 `manifest.json` 描述套件資訊與包含的應用程式。系統支援兩種格式。

---

## PackageManifest（推薦格式）

```json
{
  "name": "my-package",
  "description": "套件說明",
  "author": "Author Name",
  "apps": [
    {
      "id": "my-app",
      "name": "My App",
      "version": "1.0.0",
      "main": "main.js",
      "type": "Window",
      "icon": "icon.svg",
      "permissions": ["window.create", "file.read.app"],
      "maxInstances": 0,
      "autoStart": false,
      "hidden": false,
      "engine": "quickjs",
      "commands": [
        {
          "name": "mycommand",
          "description": "執行某個功能",
          "usage": "mycommand [args]"
        }
      ]
    }
  ]
}
```

### 欄位說明

**套件層級：**

| 欄位 | 型別 | 必填 | 說明 |
|------|------|------|------|
| `name` | string | ✓ | 套件名稱 |
| `version` | string | | 套件版本號（選填，僅供參考） |
| `description` | string | | 套件說明 |
| `author` | string | | 作者 |
| `apps` | AppEntry[] | ✓ | 包含的應用程式列表 |

**應用程式層級：**

| 欄位 | 型別 | 必填 | 預設值 | 說明 |
|------|------|------|--------|------|
| `id` | string | ✓ | | 應用程式 ID（manifest 內唯一） |
| `name` | string | ✓ | | 顯示名稱 |
| `version` | string | | `'1.0.0'` | 應用程式版本號 |
| `main` | string | ✓ | | 主程式檔案路徑 |
| `type` | AppType | | `'Window'` | 應用程式類型 |
| `icon` | string | | | 圖示檔案路徑 |
| `permissions` | string[] | | `[]` | 應用程式權限列表 |
| `optionalPermissions` | string[] | | `[]` | 可在執行時個別向使用者申請的具體權限，不會在啟動時授予 |
| `maxInstances` | number | | 不限 | 最大實例數（1 = 單例） |
| `autoStart` | boolean | | Service/Library: true | 是否自動啟動 |
| `hidden` | boolean | | `false` | 隱藏於啟動選單 |
| `engine` | string | | `'quickjs'` | Runtime 引擎識別字串 |
| `entryFormat` | `'text'` \| `'binary'` | | `'text'` | 入口格式；binary 需要 runtime 支援 |
| `libraryVariants` | Record&lt;string, string&gt; | | | 僅 Library：其他引擎識別字串至相對來源路徑的對應 |
| `commands` | Command[] | | | 靜態宣告命令（Library 用） |

例如 Library 的 `main` 為 `math.js` 時可宣告
`"libraryVariants": { "lua": "math.lua" }`。系統會在註冊前讀取所有版本；
任一檔案載入失敗時不會註冊部分版本。

---

## LegacyManifest（舊格式，向下相容）

```json
{
  "name": "Legacy App",
  "version": "1.0.0",
  "main": "main.js",
  "description": "說明",
  "author": "Author",
  "icon": "icon.svg",
  "type": "Window",
  "permissions": ["window.create"],
  "maxInstances": 0
}
```

舊格式會自動轉換為單一 app 的 `RegisteredApplication`。

---

## AppType

```typescript
type AppType = 'Service' | 'Window' | 'Console' | 'Library';
```

- **Window**：有視窗的圖形應用程式
- **Service**：背景服務（自動啟動）
- **Console**：主控台應用程式
- **Library**：程式庫（自動啟動，可宣告命令）

---

## 權限

每個 app 自行宣告所需權限，不再從套件層級繼承。

若 app 未定義 `permissions`，預設為空陣列 `[]`。

`optionalPermissions` 最多可宣告 64 個權限識別字，不支援萬用字元；權限前綴仍涵蓋下層範圍；
識別字最長 200 字元，由小寫命名空間及點分隔的英數、底線或連字號組成；
既有 `permissions` 的啟動審查與授權行為不變。可選權限須透過
[`OS.permissions.request()`](./host-api.md#執行時權限) 在使用時申請，
允許僅對目前程序有效，程序結束後不保留。
