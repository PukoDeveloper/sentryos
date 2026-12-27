import { createStoredProject, exportProject, fileStructureError, listProjects, projectPath, readProject, validFilePath, validateProject } from './project.js';

var loaded = OS.env.loadLibrary('stdlib/UI Utils');
if (!loaded.success) throw new Error('無法載入 UI：' + loaded.error);
UI.useNativeComponents();

var state = { id: '', project: null, saved: '', dirty: false, tab: 'source', file: '', openFiles: [], newPath: '', status: '', exported: '',
  search: '', searchedFor: '', searchResults: [], searchTruncated: false, revision: 0, searchRevision: 0 };
var studio;
var installRequest = '';
var uninstallRequest = '';

function message(text) {
  state.status = text;
  if (studio) studio.rerender();
}

function canSwitch() {
  if (!state.dirty) return true;
  message('目前有未儲存的修改；請先儲存或選擇「放棄修改」。');
  return false;
}

function useProject(project) {
  state.project = project;
  state.id = project.id;
  state.saved = JSON.stringify(project);
  state.dirty = false;
  state.exported = '';
  state.tab = 'source';
  state.file = Object.prototype.hasOwnProperty.call(project.files, 'main.js') ? 'main.js' : 'manifest.json';
  state.openFiles = [state.file];
  state.searchResults = [];
  state.searchTruncated = false;
  state.revision++;
}

function openFile(path) {
  if (state.openFiles.indexOf(path) === -1) state.openFiles.push(path);
  state.file = path;
  state.tab = 'source';
}

function closeFile(path) {
  var index = state.openFiles.indexOf(path);
  if (index === -1) return;
  state.openFiles.splice(index, 1);
  if (state.file === path) state.file = state.openFiles[Math.min(index, state.openFiles.length - 1)] || '';
  studio.rerender();
}

function validDestination(path, excluded) {
  if (!validFilePath(path)) { message('檔案路徑無效。'); return false; }
  var paths = Object.keys(state.project.files).filter(function (existing) { return existing !== excluded; });
  if (paths.length >= 256 || paths.some(function (existing) {
    var left = existing.toLowerCase(), right = path.toLowerCase();
    return left === right || left.indexOf(right + '/') === 0 || right.indexOf(left + '/') === 0;
  }) || (state.project.version === 3 && state.project.directories.some(function (directory) {
    var left = directory.toLowerCase(), right = path.toLowerCase();
    return left === right || left.indexOf(right + '/') === 0;
  }))) { message('檔案已存在、路徑衝突或檔案數量已達上限。'); return false; }
  return true;
}

function addDirectory() {
  if (!state.project) { message('請先建立或開啟專案。'); return; }
  var path = state.newPath.trim();
  if (!validFilePath(path)) { message('資料夾路徑無效。'); return; }
  var lower = path.toLowerCase();
  var directories = state.project.version === 3 ? state.project.directories : [];
  var conflict = Object.keys(state.project.files).some(function (file) {
    var existing = file.toLowerCase();
    return lower === existing || lower.indexOf(existing + '/') === 0 || existing.indexOf(lower + '/') === 0;
  }) || directories.some(function (directory) {
    var existing = directory.toLowerCase();
    return lower === existing || existing.indexOf(lower + '/') === 0;
  });
  if (conflict || directories.length >= 256) { message('資料夾已存在、路徑衝突或數量已達上限。'); return; }
  if (state.project.version !== 3) {
    if (Object.prototype.hasOwnProperty.call(state.project, 'directories')) {
      message('舊版專案含有未識別的 directories 欄位，無法安全升級。');
      return;
    }
    state.project.version = 3;
    state.project.directories = [];
  }
  state.project.directories.push(path);
  state.newPath = '';
  state.dirty = true;
  state.revision++;
  state.exported = '';
  message('已新增資料夾；請儲存專案。');
}

function deleteDirectory(path) {
  if (!state.project || state.project.version !== 3) return;
  var lower = path.toLowerCase() + '/';
  if (Object.keys(state.project.files).some(function (file) { return file.toLowerCase().indexOf(lower) === 0; }) ||
      state.project.directories.some(function (directory) { return directory.toLowerCase().indexOf(lower) === 0; })) {
    message('資料夾不是空的；請先移除其中內容。');
    return;
  }
  var index = state.project.directories.indexOf(path);
  if (index === -1) return;
  state.project.directories.splice(index, 1);
  state.dirty = true;
  state.revision++;
  state.exported = '';
  message('已移除空資料夾；請儲存專案。');
}

function renameDirectory(path) {
  if (!state.project || state.project.version !== 3 || state.project.directories.indexOf(path) === -1) return;
  var destination = state.newPath.trim();
  if (!validFilePath(destination)) { message('資料夾路徑無效。'); return; }
  var sourceLower = path.toLowerCase(), targetLower = destination.toLowerCase();
  if (destination === path || targetLower.indexOf(sourceLower + '/') === 0 ||
      sourceLower.indexOf(targetLower + '/') === 0) {
    message('資料夾目的路徑無效或與原路徑重疊。');
    return;
  }
  function inside(value) { return value === path || value.indexOf(path + '/') === 0; }
  var paths = Object.keys(state.project.files);
  if (paths.concat(state.project.directories).some(function (value) {
    var lower = value.toLowerCase();
    return (lower === sourceLower || lower.indexOf(sourceLower + '/') === 0) && !inside(value);
  })) {
    message('資料夾內容的路徑大小寫不一致；請先修正後再重新命名。');
    return;
  }
  var conflict = paths.filter(function (file) { return !inside(file); }).some(function (file) {
    var lower = file.toLowerCase();
    return lower === targetLower || lower.indexOf(targetLower + '/') === 0 || targetLower.indexOf(lower + '/') === 0;
  }) || state.project.directories.filter(function (directory) { return !inside(directory); }).some(function (directory) {
    var lower = directory.toLowerCase();
    return lower === targetLower || lower.indexOf(targetLower + '/') === 0;
  });
  if (conflict) { message('目的資料夾已存在或路徑衝突。'); return; }
  function moved(value) { return inside(value) ? destination + value.slice(path.length) : value; }
  var files = {};
  var duplicate = false;
  paths.forEach(function (file) {
    var nextPath = moved(file);
    if (Object.prototype.hasOwnProperty.call(files, nextPath)) { duplicate = true; return; }
    Object.defineProperty(files, nextPath, {
      value: state.project.files[file], writable: true, enumerable: true, configurable: true,
    });
  });
  if (duplicate) { message('目的資料夾已存在或路徑衝突。'); return; }
  var directories = state.project.directories.map(moved);
  var error = fileStructureError(files, directories);
  if (error) { message(error); return; }
  state.project.files = files;
  state.project.directories = directories;
  state.file = moved(state.file);
  state.openFiles = state.openFiles.map(moved);
  state.newPath = '';
  state.dirty = true;
  state.revision++;
  state.exported = '';
  message('已重新命名資料夾；請檢查 import 路徑並儲存專案。');
}

function addFile() {
  if (!state.project) { message('請先建立或開啟專案。'); return; }
  var path = state.newPath.trim();
  if (!validDestination(path)) return;
  Object.defineProperty(state.project.files, path, { value: '', writable: true, enumerable: true, configurable: true });
  openFile(path);
  state.newPath = '';
  state.dirty = true;
  state.revision++;
  state.exported = '';
  message('已新增檔案；請儲存專案。');
}

function renameFile() {
  if (!state.project || !state.file || state.tab === 'export') return;
  if (state.file === 'manifest.json' || state.file === 'main.js') {
    message('不能重新命名 manifest.json 或 main.js。');
    return;
  }
  var path = state.newPath.trim();
  if (!validDestination(path, state.file)) return;
  Object.defineProperty(state.project.files, path, {
    value: state.project.files[state.file], writable: true, enumerable: true, configurable: true,
  });
  if (path !== state.file) delete state.project.files[state.file];
  state.openFiles[state.openFiles.indexOf(state.file)] = path;
  state.file = path;
  state.newPath = '';
  state.dirty = true;
  state.revision++;
  state.exported = '';
  message('已重新命名；請檢查 import 路徑並儲存專案。');
}

function deleteFile() {
  if (!state.project || !state.file || state.tab === 'export') return;
  if (state.file === 'manifest.json') { message('不能刪除 manifest.json。'); return; }
  delete state.project.files[state.file];
  state.openFiles.splice(state.openFiles.indexOf(state.file), 1);
  openFile('manifest.json');
  state.dirty = true;
  state.revision++;
  state.exported = '';
  message('已移除檔案；儲存前可選擇「放棄修改」。');
}

function act(action) {
  try { action(); } catch (error) { message(String(error.message || error)); }
}

function create() {
  if (!canSwitch()) return;
  act(function () {
    useProject(createStoredProject(state.id.trim()));
    message('專案已寫入系統儲存；持久化錯誤會由系統通知。');
  });
}

function open() {
  if (!canSwitch()) return;
  act(function () {
    useProject(readProject(state.id.trim()));
    message('已開啟專案。');
  });
}

function assertSavedProject() {
  if (JSON.stringify(readProject(state.project.id)) !== state.saved) {
    throw new Error('專案已被其他程序修改；請先另行備份內容，避免覆寫。');
  }
}

function save() {
  if (!state.project) { message('請先建立或開啟專案。'); return; }
  act(function () {
    assertSavedProject();
    var result = OS.storage.writeFile(projectPath(state.project.id), state.project, { overwrite: true });
    if (!result.success) throw new Error('儲存失敗：' + result.error);
    state.saved = JSON.stringify(state.project);
    state.dirty = false;
    message('已寫入系統儲存；持久化錯誤會由系統通知。');
  });
}

function check() {
  if (!state.project) { message('請先建立或開啟專案。'); return; }
  var errors = validateProject(state.project);
  if (errors.length) { message('檢查失敗：' + errors.join('；')); return; }
  if (state.dirty) { message('專案格式正確；請儲存後檢查本機安裝相容性。'); return; }
  act(function () {
    assertSavedProject();
    var result = OS.system.inspectLocalApplication(projectPath(state.project.id));
    message(result.success ? '可辨識本機應用程式：' + result.data.app.id + '；程式語法與權限仍須測試。'
      : '本機應用程式檢查失敗：' + result.error);
  });
}

function searchProject() {
  if (!state.project) { message('請先建立或開啟專案。'); return; }
  if (!state.search || /[\r\n]/.test(state.search)) {
    state.searchResults = [];
    state.searchTruncated = false;
    message('請輸入單行搜尋文字。');
    return;
  }
  var results = [];
  var truncated = false;
  var paths = Object.keys(state.project.files).sort();
  for (var p = 0; p < paths.length && !truncated; p++) {
    var contents = state.project.files[paths[p]];
    var from = 0, line = 1;
    while (from < contents.length) {
      var match = contents.indexOf(state.search, from);
      if (match === -1) break;
      var start = from;
      var newline = contents.indexOf('\n', start);
      while (newline !== -1 && newline < match) {
        start = newline + 1;
        line++;
        newline = contents.indexOf('\n', start);
      }
      if (results.length === 100) { truncated = true; break; }
      var end = newline === -1 ? contents.length : newline;
      var previewStart = Math.max(start, match - 40);
      var previewEnd = Math.min(end, previewStart + 120);
      var preview = (previewStart > start ? '…' : '') + contents.slice(previewStart, previewEnd).trim() + (previewEnd < end ? '…' : '');
      results.push({ path: paths[p], line: line, preview: preview });
      if (newline === -1) break;
      from = newline + 1;
      line++;
    }
  }
  state.searchResults = results;
  state.searchTruncated = truncated;
  state.searchRevision = state.revision;
  state.searchedFor = state.search;
  message('找到 ' + results.length + ' 行' + (truncated ? '（僅顯示前 100 行）' : '') + '。');
}

function install() {
  if (!state.project) { message('請先建立或開啟專案。'); return; }
  if (state.dirty) { message('請先儲存專案，再安裝目前儲存的版本。'); return; }
  if (installRequest || uninstallRequest) { message('安裝或解除安裝請求仍在等待處理。'); return; }
  var errors = validateProject(state.project);
  if (errors.length) { message('檢查失敗：' + errors.join('；')); return; }
  act(function () {
    assertSavedProject();
    var result = OS.system.requestLocalInstall(projectPath(state.project.id));
    if (!result.success) { message('安裝請求失敗：' + result.error); return; }
    installRequest = result.data.requestId;
    message('等待使用者確認安裝與權限。');
  });
}

function uninstall() {
  if (!state.project) { message('請先建立或開啟專案。'); return; }
  if (state.dirty) { message('請先儲存專案，再解除安裝。'); return; }
  if (installRequest || uninstallRequest) { message('安裝或解除安裝請求仍在等待處理。'); return; }
  act(function () {
    assertSavedProject();
    var manifest = JSON.parse(state.project.files['manifest.json']);
    if (!manifest || !Array.isArray(manifest.apps) || manifest.apps.length !== 1 || typeof manifest.apps[0].id !== 'string') {
      throw new Error('manifest 必須包含單一應用程式 ID。');
    }
    var result = OS.system.requestLocalUninstall(manifest.apps[0].id);
    if (!result.success) throw new Error(result.error);
    uninstallRequest = result.data.requestId;
    message('等待使用者確認解除安裝。');
  });
}

globalThis.onDialogResult = function (result) {
  if (!result) return;
  if (result.requestId === installRequest && installRequest) {
    installRequest = '';
    message(result.installed ? (result.updated ? '已更新；可從應用程式清單啟動。' : '已安裝；可從應用程式清單啟動。')
      : result.error === 'Cancelled' ? '已取消安裝。' : '安裝失敗：' + result.error);
  } else if (result.requestId === uninstallRequest && uninstallRequest) {
    uninstallRequest = '';
    message(result.uninstalled ? '已解除安裝；專案與應用程式資料仍保留。'
      : result.error === 'Cancelled' ? '已取消解除安裝。' : '解除安裝失敗：' + result.error);
  }
};

function showExport() {
  if (!state.project) { message('請先建立或開啟專案。'); return; }
  act(function () {
    state.exported = exportProject(state.project);
    state.tab = 'export';
    message('可複製下方 JSON 到主機，使用 sentryos-studio unpack 匯出。');
  });
}

function copyExport() {
  if (!state.exported) { message('請先產生匯出內容。'); return; }
  var result = OS.clipboard.write(state.exported);
  message(result.success ? '已寫入系統剪貼簿；瀏覽器可能阻擋原生剪貼簿，亦可手動複製。' : '複製失敗：' + result.error);
}

function openWorkbench() {
  if (typeof OS.ui.sentryWorkbench !== 'function') {
    message('工作台插件尚未啟用；請參閱工作台部署說明。');
    return;
  }
  var windowResult = OS.ui.createWindow({ title: 'SentryOS Studio Workbench', width: 1100, height: 720 });
  if (!windowResult.success) { message('無法開啟工作台：' + windowResult.error); return; }
  var result = OS.ui.initialize(windowResult.data, [OS.ui.sentryWorkbench()]);
  message(result.success ? '已開啟獨立工作台；目前不會同步此專案。' : '無法載入工作台：' + result.error);
}

function shareWorkbench() {
  if (!state.project) { message('請先建立或開啟專案。'); return; }
  if (state.dirty) { message('請先儲存專案，再分享唯讀快照。'); return; }
  if (typeof OS.ui.sentryWorkbench !== 'function') {
    message('工作台插件尚未啟用；請參閱工作台部署說明。');
    return;
  }
  act(function () {
    assertSavedProject();
    var node = OS.ui.sentryWorkbench(state.project);
    if (node.cancelled) { message('已取消分享專案。'); return; }
    var windowResult = OS.ui.createWindow({ title: 'SentryOS Studio Workbench（唯讀快照）', width: 1100, height: 720 });
    if (!windowResult.success) throw new Error('無法開啟工作台：' + windowResult.error);
    var result = OS.ui.initialize(windowResult.data, [node]);
    message(result.success ? '已分享唯讀快照；工作台不會同步專案修改。' : '無法載入工作台：' + result.error);
  });
}

studio = UI.createApp({
  title: 'SentryOS Studio',
  width: 850,
  height: 560,
  style: { background: '#1e1e1e', color: '#dddddd' },
  render: function (_state, self) {
    var project = state.project;
    var selectedFile = state.file;
    var text = state.tab === 'export' ? state.exported : (project && state.file ? project.files[state.file] : '');
    var fileButtons = project ? Object.keys(project.files).sort().map(function (path) {
      return UI.button(path, {
        id: path === 'main.js' ? 'studio-source' : path === 'manifest.json' ? 'studio-manifest' : 'studio-file-' + path,
        app: self,
        style: { width: '100%', background: path === state.file && state.tab !== 'export' ? '#373e47' : '#252526' },
        onClick: function () { openFile(path); self.rerender(); },
      });
    }) : [];
    var directoryButtons = project && project.version === 3 ? project.directories.slice().sort().map(function (path) {
      return UI.row([
        UI.button('重新命名資料夾 ' + path, {
          id: 'studio-rename-directory-' + path, app: self,
          onClick: function () { renameDirectory(path); },
        }),
        UI.button('移除資料夾 ' + path, {
          id: 'studio-directory-' + path, app: self,
          onClick: function () { deleteDirectory(path); },
        }),
      ], { gap: '4px', flexWrap: 'wrap' });
    }) : [];
    var fileTabs = state.openFiles.map(function (path) {
      return UI.row([
        UI.button(path, {
          id: 'studio-tab-' + path, app: self,
          style: { background: state.file === path && state.tab === 'source' ? '#1e1e1e' : '#2d2d2d' },
          onClick: function () { openFile(path); self.rerender(); },
        }),
        UI.button('關閉 ' + path, {
          id: 'studio-close-tab-' + path, app: self,
          onClick: function () { closeFile(path); },
        }),
      ], { gap: '0', flexShrink: '0' });
    });
    var searchButtons = state.searchResults.map(function (result, index) {
      return UI.button(result.path + ':' + result.line + ' ' + result.preview, {
        id: 'studio-search-result-' + index, app: self,
        style: { width: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        onClick: function () {
          if (state.revision !== state.searchRevision || state.search !== state.searchedFor) { message('搜尋結果已過期，請重新搜尋。'); return; }
          openFile(result.path);
          message('已開啟 ' + result.path + '，符合第 ' + result.line + ' 行；請在編輯器中定位。');
        },
      });
    });
    return UI.column([
      UI.row([
        UI.text('SentryOS Studio', { fontSize: '16px', fontWeight: 'bold', whiteSpace: 'nowrap' }),
        UI.input({ id: 'studio-id', app: self, value: state.id, placeholder: 'my-app', onChange: function (value) { state.id = value; }, style: { flex: '1' } }),
        UI.button('建立', { id: 'studio-create', app: self, onClick: create }),
        UI.button('開啟', { id: 'studio-open', app: self, onClick: open }),
        UI.button('列表', { id: 'studio-list', app: self, onClick: function () { act(function () { message('專案：' + (listProjects().join(', ') || '（無）')); }); } }),
      ], { gap: '6px', padding: '8px', alignItems: 'center', flexWrap: 'wrap', background: '#323233' }),
      UI.row([
        UI.button('儲存', { id: 'studio-save', app: self, onClick: save }),
        UI.button('檢查', { id: 'studio-check', app: self, onClick: check }),
        UI.button('開啟工作台', { id: 'studio-workbench', app: self, onClick: openWorkbench }),
        UI.button('分享唯讀快照', { id: 'studio-share-workbench', app: self, onClick: shareWorkbench }),
        UI.button('安裝／更新', { id: 'studio-install', app: self, onClick: install }),
        UI.button('解除安裝', { id: 'studio-uninstall', app: self, onClick: uninstall }),
        UI.button('匯出', { id: 'studio-export', app: self, onClick: showExport }),
        UI.button('複製', { id: 'studio-copy', app: self, onClick: copyExport }),
        UI.button('放棄修改', { id: 'studio-discard', app: self, onClick: function () {
          if (!project) return;
          act(function () { useProject(readProject(project.id)); message('已重新載入儲存中的版本。'); });
        } }),
      ], { gap: '6px', padding: '6px 8px', flexWrap: 'wrap', background: '#252526' }),
      UI.row([
        UI.column([
          UI.text('檔案總管', { fontSize: '12px', fontWeight: 'bold', color: '#c5c5c5' }),
          UI.text(project ? project.id : '尚未開啟專案', { fontSize: '12px', color: '#9da5b4' }),
          UI.column(fileButtons, { gap: '4px', overflowY: 'auto', maxHeight: '220px' }),
          UI.column(directoryButtons, { gap: '4px', overflowY: 'auto', maxHeight: '120px' }),
          UI.input({ id: 'studio-new-path', app: self, value: state.newPath, placeholder: 'src/module.js',
            onChange: function (value) { state.newPath = value; } }),
          UI.row([
            UI.button('新增檔案', { id: 'studio-add-file', app: self, onClick: addFile }),
            UI.button('新增資料夾', { id: 'studio-add-directory', app: self, onClick: addDirectory }),
            UI.button('重新命名', { id: 'studio-rename-file', app: self, onClick: renameFile }),
            UI.button('移除目前檔案', { id: 'studio-delete-file', app: self, onClick: deleteFile }),
          ], { gap: '4px', flexWrap: 'wrap' }),
          UI.text('搜尋專案', { fontSize: '12px', fontWeight: 'bold', color: '#c5c5c5' }),
          UI.input({ id: 'studio-search-query', app: self, value: state.search, placeholder: '區分大小寫的文字',
            onChange: function (value) { state.search = value; } }),
          UI.button('搜尋', { id: 'studio-search', app: self, onClick: searchProject }),
          UI.column(searchButtons, { gap: '4px', overflowY: 'auto', maxHeight: '120px' }, 'studio-search-results'),
          state.searchTruncated ? UI.text('僅顯示前 100 行', { fontSize: '12px' }) : UI.text(''),
        ], { width: '210px', minWidth: '180px', padding: '10px', gap: '8px', background: '#252526' }),
        UI.column([
          UI.row(fileTabs, { gap: '2px', flexWrap: 'nowrap', overflowX: 'auto', minWidth: '0', maxWidth: '100%', background: '#252526' }, 'studio-tabs'),
          UI.text(state.tab === 'export' ? '匯出 JSON' : (state.file || '尚未開啟檔案'),
            { padding: '8px 10px', fontSize: '12px', background: '#2d2d2d' }),
          state.tab === 'export' || !state.file ? OS.ui.native('textarea', {
            id: 'studio-editor',
            attributes: { value: text, rows: 20, label: state.tab === 'export' ? '匯出 JSON（可手動複製）' : '尚未開啟檔案', readonly: true },
            style: { flex: '1', minHeight: '240px', fontFamily: 'monospace' },
          }) : UI.textarea({
            id: 'studio-editor', app: self, value: text, rows: 20,
            label: state.file,
            onChange: function (value) {
              if (!project || state.project !== project || !selectedFile ||
                  !Object.prototype.hasOwnProperty.call(project.files, selectedFile)) return;
              project.files[selectedFile] = value;
              state.dirty = true;
              state.revision++;
              state.exported = '';
              self.patch('studio-status', { text: project.id + ' • 未儲存' });
            },
            style: { flex: '1', minHeight: '240px', fontFamily: 'monospace' },
          }),
        ], { flex: '1', minWidth: '240px', minHeight: '320px', gap: '0', background: '#1e1e1e' }),
      ], { flex: '1', minHeight: '0', gap: '0', flexWrap: 'wrap', overflowY: 'auto' }),
      UI.text((project ? project.id + (state.dirty ? ' • 未儲存' : '') : '尚未開啟專案') + '　' + state.status,
        { fontSize: '12px', padding: '5px 10px', background: '#007acc', color: '#ffffff' }, 'studio-status'),
    ], { gap: '0', height: '100%', overflowY: 'auto', background: '#1e1e1e', color: '#dddddd' });
  },
});
if (!studio) throw new Error('無法建立 Studio 視窗');
