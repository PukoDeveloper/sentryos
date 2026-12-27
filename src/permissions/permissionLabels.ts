type Labels = [string, string, string];

const labels: Record<string, Labels> = {
  '*': ['所有系統權限', 'All system permissions', 'すべてのシステム権限'],
  'permission.new-app': ['建立應用程式權限身分', 'Create application identities', 'アプリの権限 ID を作成'],
  'permission.remove-app': ['移除應用程式權限身分', 'Remove application identities', 'アプリの権限 ID を削除'],
  'permission.manage-permissions': ['管理權限', 'Manage permissions', '権限を管理'],
  'process.terminate': ['終止程序', 'Terminate processes', 'プロセスを終了'],
  'process.suspend': ['暫停程序', 'Suspend processes', 'プロセスを一時停止'],
  'process.resume': ['恢復程序', 'Resume processes', 'プロセスを再開'],
  'process.list': ['查看執行中的程序', 'View running processes', '実行中のプロセスを表示'],
  'process.ipc.send-parent': ['傳送訊息給父程序', 'Message the parent process', '親プロセスにメッセージを送信'],
  'process.ipc.send-child': ['傳送訊息給子程序', 'Message child processes', '子プロセスにメッセージを送信'],
  'file.read.user': ['讀取使用者檔案', 'Read user files', 'ユーザーファイルを読み取る'],
  'file.write.user': ['寫入使用者檔案', 'Write user files', 'ユーザーファイルを書き込む'],
  'file.delete.user': ['刪除使用者檔案', 'Delete user files', 'ユーザーファイルを削除'],
  'file.list.user': ['列出使用者檔案', 'List user files', 'ユーザーファイルを一覧表示'],
  'file.read.app': ['讀取 App 資料', 'Read app data', 'アプリデータを読み取る'],
  'file.write.app': ['寫入 App 資料', 'Write app data', 'アプリデータを書き込む'],
  'file.delete.app': ['刪除 App 資料', 'Delete app data', 'アプリデータを削除'],
  'file.list.app': ['列出 App 資料', 'List app data', 'アプリデータを一覧表示'],
  'file.read.sys': ['讀取系統儲存資料', 'Read system storage', 'システムストレージを読み取る'],
  'file.write.sys': ['寫入系統儲存資料', 'Write system storage', 'システムストレージを書き込む'],
  'file.delete.sys': ['刪除系統儲存資料', 'Delete system storage', 'システムストレージを削除'],
  'file.list.sys': ['列出系統儲存資料', 'List system storage', 'システムストレージを一覧表示'],
  'file.cross-app': ['存取其他 App 的資料', 'Access other apps’ data', '他のアプリのデータにアクセス'],
  'file.list-all': ['列出所有儲存資料', 'List all stored data', 'すべての保存データを一覧表示'],
  'file.admin.configure-capacity': ['管理儲存容量', 'Manage storage capacity', 'ストレージ容量を管理'],
  'storage.backup': ['備份與還原資料', 'Back up and restore data', 'データのバックアップと復元'],
  'storage.usage': ['查看儲存空間用量', 'View storage usage', 'ストレージ使用量を表示'],
  'window.create': ['建立視窗', 'Create windows', 'ウィンドウを作成'],
  'console.read': ['讀取主控台輸入', 'Read console input', 'コンソール入力を読み取る'],
  'console.write': ['寫入主控台輸出', 'Write console output', 'コンソールに出力'],
  'service.publish-health': ['發布服務狀態', 'Publish service health', 'サービス状態を公開'],
  'env.read': ['讀取環境變數', 'Read environment variables', '環境変数を読み取る'],
  'env.write': ['修改環境變數', 'Change environment variables', '環境変数を変更'],
  'env.autostart': ['管理自動啟動', 'Manage autostart', '自動起動を管理'],
  'env.library.load': ['載入函式庫', 'Load libraries', 'ライブラリを読み込む'],
  'shell.apps': ['列出應用程式', 'List applications', 'アプリを一覧表示'],
  'shell.launch': ['透過系統終端啟動 App', 'Launch apps through the shell', 'シェルからアプリを起動'],
  'shell.windows': ['查看系統視窗', 'View system windows', 'システムウィンドウを表示'],
  'shell.sysinfo': ['查看系統資訊', 'View system information', 'システム情報を表示'],
  'automation.block-user-input': ['在自動化期間暫時阻擋操作', 'Temporarily block interaction during automation', '自動化中の操作を一時的にブロック'],
  'notification.send': ['傳送通知', 'Send notifications', '通知を送信'],
  'monitor.read': ['查看系統監控資訊', 'View system diagnostics', 'システム診断情報を表示'],
  'settings.read': ['讀取系統設定', 'Read system settings', 'システム設定を読み取る'],
  'settings.write': ['修改系統設定', 'Change system settings', 'システム設定を変更'],
  'network.request': ['發送網路請求', 'Make network requests', 'ネットワーク要求を送信'],
  'network.status': ['查看網路狀態', 'View network status', 'ネットワーク状態を表示'],
  'network.manage': ['管理網路存取', 'Manage network access', 'ネットワークアクセスを管理'],
  'registry.read': ['讀取系統登錄', 'Read the system registry', 'システムレジストリを読み取る'],
  'registry.write': ['修改系統登錄', 'Change the system registry', 'システムレジストリを変更'],
  'dialog.open': ['開啟系統對話框', 'Open system dialogs', 'システムダイアログを開く'],
  'dialog.resolve': ['回覆系統對話框', 'Resolve system dialogs', 'システムダイアログに応答'],
  'clipboard.read': ['讀取剪貼簿', 'Read the clipboard', 'クリップボードを読み取る'],
  'clipboard.write': ['寫入剪貼簿', 'Write the clipboard', 'クリップボードに書き込む'],
  'audio.play': ['播放音訊', 'Play audio', '音声を再生'],
};

export function permissionLabel(permission: string, locale: string): string {
  const index = locale === 'en' ? 1 : locale === 'ja' ? 2 : 0;
  const exact = labels[permission];
  if (exact) return exact[index];
  if (permission.includes('*')) return ['符合此範圍的所有權限', 'All permissions matching this scope', 'この範囲に一致するすべての権限'][index];
  if (permission.startsWith('event.subscribe.')) return ['訂閱事件', 'Subscribe to event', 'イベントを購読'][index];
  if (permission.startsWith('event.emit.')) return ['發送事件', 'Emit event', 'イベントを送信'][index];
  if (permission.startsWith('process.launch.')) return ['啟動應用程式', 'Launch application', 'アプリを起動'][index];
  return ['未識別的權限', 'Unrecognized permission', '不明な権限'][index];
}
