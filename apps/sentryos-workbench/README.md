# SentryOS Studio 工作台原型

此套件建置固定版本的 Eclipse Theia 瀏覽器工作台，與現有 Studio 分開部署。
它是整合原型：Studio 可以在明確確認後傳送目前已儲存的專案唯讀快照，
但尚未連接即時專案儲存、權限或安裝 API。工作台使用自己的瀏覽器儲存空間，
不會自動同步 Studio 專案。

```powershell
npm ci --prefix apps\sentryos-workbench
npm run build --prefix apps\sentryos-workbench
npm start --prefix apps\sentryos-workbench
```

使用 `http://127.0.0.1:3000/` 開啟。內建服務僅供本機開發，不提供驗證或隔離；
不要將其公開到網路。瀏覽器端到端測試需先建置，並使用根專案的 Playwright：

```powershell
$env:PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm test --prefix apps\sentryos-workbench
```

若已安裝 Playwright 的 Chromium，可省略環境變數。測試使用臨時本機連接埠，
檢查不同來源的沙箱 iframe、工作台啟動、編輯與縮放；它不會存取使用者的工作區。

## 內嵌安全限制

Theia 原型需要 `allow-same-origin` 才能使用瀏覽器儲存；僅使用不同來源的 iframe
**不足以保護宿主**。如果 iframe 導覽至 SentryOS 來源上的可執行頁面，該頁面可能
取得宿主的同源存取權。測試中的模擬宿主在所有 HTML 回應設定
`Content-Security-Policy: frame-ancestors 'none'`，並驗證此導覽遭拒。
這項保護必須由實際 SentryOS 部署的伺服器對該來源的所有可執行文件提供；
本原型的獨立開發伺服器**不會**替其他服務設定這些標頭。若 SentryOS 有既有
內嵌需求，需另行設計相容的隔離來源與安全政策，不可直接移除此保護。
在部署政策、橋接權限及關閉清理完成驗證前，不應把此原型嵌入正式環境。

本機驗證時，可在啟動根專案 Vite 開發或預覽伺服器前設定
`$env:SENTRYOS_WORKBENCH_HOST = '1'`，使 Vite 回傳
`Content-Security-Policy: frame-ancestors 'none'` 與 `X-Frame-Options: DENY`。
此選項會阻止 SentryOS 本身被內嵌，預設關閉；它不是完整的工作台整合，
也不會修改 production 靜態檔或其他伺服器。正式部署及同來源上由其他服務或
代理直接回傳的文件，仍須由部署者設定並驗證相同保護。

## 可選的 Studio 內嵌

只有在確認以上宿主防護適用於整個 SentryOS 來源後，才可由部署者啟用此受信任
主機插件。插件以宿主權限運作，應審查來源及工作台服務；不要連接不受信任的服務。
以下在專案根目錄執行：

```powershell
npm run build:plugin --prefix apps\sentryos-workbench
New-Item -ItemType Directory -Force public\plugins | Out-Null
Copy-Item apps\sentryos-workbench\dist-plugin\workbench.js public\plugins\workbench.js
Copy-Item apps\sentryos-workbench\workbench.config.example.json public\workbench.config.json
```

調整 `public/workbench.config.json` 中的 `url` 指向工作台，並在
`public/plugins.json` 的現有陣列中加入 `"/plugins/workbench.js"`，不要移除原有項目。
`hostFramingProtectionConfirmed` 是部署者對宿主防護的明確聲明，插件無法驗證整個
部署是否確實受保護；不要在未配置防護時設為 `true`。URL 必須是不同於 SentryOS
的 HTTPS 來源，或本機 loopback HTTP 來源，不得包含帳密、查詢字串或片段。
重啟後，在 Studio 選擇「開啟工作台」。若未啟用插件，按鈕會顯示提示，不影響原編輯器。

要瀏覽專案，先儲存專案，選擇「分享唯讀快照」，確認所顯示的工作台來源及分享內容。
Theia 中會開啟檔案總管，顯示該次分享的檔案及資料夾；舊版專案會先由 Studio 升級
為記憶體中的新版格式。每次分享都是獨立的唯讀快照，不會反映之後的修改，也不能
將工作台中的修改寫回；快照上限為 256 個文字檔、256 個明確建立的資料夾及
5 MiB JSON，包含空資料夾。Studio 的儲存成功目前僅表示寫入記憶體，持久化錯誤另由
系統通知。工作台服務、工作台來源上的其他程式及工作台擴充可讀取分享的全部內容；
不要分享機密到不信任的來源。工作台可能保留瀏覽器資料，關閉視窗不保證清除。
Theia 若詢問工作區信任，請自行審查；選擇不信任仍可唯讀瀏覽。
專案訊息只傳給已設定來源的該 iframe，並在關閉、程序終止或插件卸載時停止傳送。
每次傳送前都以 Studio 程序重新檢查儲存讀取權限，並確認內容仍與使用者核准的快照
一致；若權限遭拒或專案已變更，工作台會顯示錯誤，需關閉後重新分享。已傳送的
資料無法透過撤銷權限從工作台收回。
同一個 SentryOS 執行個體的程序修改或刪除該專案後，工作台會提示快照已過期；
另一個同來源瀏覽器分頁持久化該專案的變更時也會警告。跨分頁警告不會同步資料，
本分頁仍可能保有舊資料，且多個分頁可能互相覆蓋；發生警告時應先備份並檢查衝突，
不要僅重新分享就假設資料已更新。

工作台視窗每次關閉時都會確認，因為宿主目前無法判斷工作台內是否有未儲存內容；
取消可保留視窗。瀏覽器離開頁面時也會盡力警告，但強制終止、插件卸載、
瀏覽器崩潰或瀏覽器抑制警告仍可能丟失資料；請先儲存或備份。
除已確認的快照外，此插件不提供 SentryOS 儲存或 Host API 給工作台。

此版本不包含後端、終端機、動態 Open VSX 擴充、Git、雙向專案同步或 QuickJS
除錯。未來整合時須使用獨立來源與明確授權的橋接，不可將 SentryOS 宿主權限
直接交給工作台或擴充。請另行遵守 Theia 及其依賴的授權。
