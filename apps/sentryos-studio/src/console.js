import { createStoredProject, exportProject, listProjects, readProject, validateProject } from './project.js';

function print(text) {
  var result = OS.console.writeLine(text);
  if (!result.success) throw new Error('Console error: ' + result.error);
}

function help() {
  print('SentryOS Studio CLI: new <id> | list | check <id> | export <id> | help');
  print('export 會輸出 JSON 並嘗試寫入系統剪貼簿；主機端使用 sentryos-studio unpack。');
}

globalThis.onConsoleInput = function (line) {
  var parts = String(line).trim().split(/\s+/);
  var command = parts[0].toLowerCase();
  var id = parts[1];
  try {
    if (!command || command === 'help') return help();
    if (command === 'list' && parts.length === 1) return print(listProjects().join('\n') || '（沒有專案）');
    if (parts.length !== 2 || !id) return print('用法錯誤；輸入 help 查看命令。');
    if (command === 'new') {
      createStoredProject(id);
      return print('已建立 ' + id + '；持久化錯誤會由系統通知。');
    }
    if (command === 'check') {
      var errors = validateProject(readProject(id));
      return print(errors.length ? '檢查失敗：' + errors.join('；') : '專案格式正確；程式語法與權限仍須部署測試。');
    }
    if (command === 'export') {
      var data = exportProject(readProject(id));
      var copied = OS.clipboard.write(data);
      if (!copied.success) print('無法寫入系統剪貼簿：' + copied.error);
      else print('已寫入系統剪貼簿；瀏覽器可能阻擋原生剪貼簿。');
      return print(data);
    }
    print('未知命令：' + command);
  } catch (error) {
    print('錯誤：' + String(error.message || error));
  }
};

help();
