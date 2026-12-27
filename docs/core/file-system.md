# FileSystem

**檔案**：`src/storage/FileSystem.ts`

分層儲存系統，以 `StorageTier` 區分不同用途的儲存區域，使用 `localStorage` 持久化。

---

## StorageTier

| Tier | 預設容量 | 用途 |
|------|---------|------|
| `sys` | 4 MiB | 系統設定 |
| `app` | 6 MiB | 應用程式資料 |
| `user` | 4 MiB | 使用者資料 |
| `cache` | 2 MiB | 快取 |

總容量預設為 16 MiB（定義於 `STORAGE_TOTAL_CAPACITY`）。

---

## API（FileSystemAdapter）

| 方法 | 簽章 | 說明 |
|------|------|------|
| `read()` | `(appId, tier, key) → StorageResult<StorageEntry>` | 讀取 |
| `write()` | `(appId, tier, key, data, options?) → StorageResult<StorageEntry>` | 寫入 |
| `delete()` | `(appId, tier, key) → StorageResult<string>` | 刪除 |
| `list()` | `(appId, tier?) → StorageResult<StorageEntry[]>` | 列出（可指定 tier 或全部） |
| `listByPrefix()` | `(appId, tier, prefix) → StorageResult<StorageEntry[]>` | 以 key 前綴列出 |
| `exists()` | `(appId, tier, key) → StorageResult<boolean>` | 檢查是否存在 |
| `usage()` | `(appId) → StorageResult<StorageUsage>` | 查詢使用量 |
| `configureCapacity()` | `(appId, tier, capacity) → StorageResult<number>` | 調整容量，需 `FILE_ADMIN_CONFIGURE` 權限 |
| `flush()` | `() → StorageResult<void>` | 嘗試持久化所有待處理的變更 |
| `retryPersistence()` | `() → StorageResult<void>` | 重新讀取受阻儲存區並重試待保存的變更 |
| `onDidChange()` | `(listener) → unsubscribe` | 宿主訂閱此執行個體成功的記憶體寫入／刪除，收到 tier、key 與操作 |

---

## WriteOptions

```typescript
interface WriteOptions {
  metadata?: Record<string, string | number | boolean | null>;
  overwrite?: boolean;       // 預設 true；false 時若已存在回傳 AlreadyExists
  ownerLabel?: string;       // 若提供，寫入時以此作為 ownerAppId（穩定的擁有者識別）
}
```

---

## StorageEntry

```typescript
interface StorageEntry<TData extends StorageData = StorageData> {
  key: string;
  tier: StorageTier;
  ownerAppId: string;
  data: TData;
  createdAt: number;
  updatedAt: number;
  metadata?: Record<string, string | number | boolean | null>;
}
```

---

## 權限模型

每個操作都需要對應的 tier 權限：
- `file.read.{tier}` / `file.write.{tier}` / `file.delete.{tier}` / `file.list.{tier}`
- `configureCapacity()` 需要 `file.admin.configure-capacity`
- `file.list-all` 僅允許列舉；若沒有該層的讀取權限，列舉結果的 `data` 為 `null`，也不能寫入或刪除。

權限由 `Permissions.fileAction(action, tier)` 產生。

---

## 錯誤類型

| 錯誤 | 說明 |
|------|------|
| `PermissionDenied` | 無對應 tier 的操作權限 |
| `NotFound` | key 不存在 |
| `AlreadyExists` | `overwrite: false` 時 key 已存在 |
| `CapacityExceeded` | 超過 tier 容量 |
| `InvalidTier` | 無效的 tier 名稱 |
| `InvalidKey` | key 為空或包含 `..` |
| `PersistenceFailed` | 瀏覽器儲存空間不可用或保存失敗 |
| `StorageCorrupted` | 儲存快照格式損壞，原始資料不會被覆蓋 |
| `UnknownError` | 其他錯誤 |

`write()` 成功只表示記憶體中的變更成功；需要確認寫入瀏覽器時應檢查 `flush()`。瀏覽器仍可能清除已保存的資料，無法保證永久保存。
`onDidChange()` 非同步通知同一執行個體的記憶體變更，也盡力通知其他同來源分頁
持久化的變更；無法判斷受影響的 key 時會使用 `null`。通知並不表示本分頁已同步，
也不能防止分頁間覆寫，且同一執行個體的通知並不表示持久化成功。
它是受信任宿主使用的介面，不是對應用程式公開的檔案監聽 API。

## 備份與還原

系統設定的「儲存空間」頁面可選擇匯出 `user`、`app` 或兩者；不匯出 `sys`、`cache`、登入狀態或權限同意紀錄。名稱或結構中包含已知密碼、金鑰或 token 欄位的項目會被排除；無法自動辨識任意檔案內容中的全部機密，請先檢查並妥善保管備份。備份上限為 64 MiB。

還原只接受指定版本的 `user`／`app` 資料，預先檢查格式、容量及衝突，顯示覆寫數量並要求確認。失敗時會嘗試回復原始資料；若瀏覽器持續拒絕寫入，回復也可能失敗，系統會明確回報。
