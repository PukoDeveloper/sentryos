var _loadResult = OS.env.loadLibrary('stdlib/UI Utils');
if (!_loadResult.success) {
  throw new Error('Failed to load UI library: ' + (_loadResult.error || 'Unknown'));
}
UI.useNativeComponents();

var state = {
  urls: [],
  newUrl: '',
  allowCrossOrigin: false,
  saving: false,
};

var STORAGE_KEY = 'remote-app-urls';
var SETTINGS_KEY = 'remote-app-settings';

function loadState() {
  var urlsResult = OS.storage.readFile('sys:' + STORAGE_KEY);
  if (urlsResult.success && Array.isArray(urlsResult.data && urlsResult.data.data)) {
    state.urls = urlsResult.data.data.slice();
  } else {
    state.urls = [];
  }

  var settingsResult = OS.storage.readFile('sys:' + SETTINGS_KEY);
  if (settingsResult.success && settingsResult.data && settingsResult.data.data && typeof settingsResult.data.data === 'object') {
    state.allowCrossOrigin = !!settingsResult.data.data.allowCrossOrigin;
  }
}

function saveState() {
  state.saving = true;
  var urlsResult = OS.storage.writeFile('sys:' + STORAGE_KEY, state.urls, { overwrite: true });
  var settingsResult = OS.storage.writeFile('sys:' + SETTINGS_KEY, { allowCrossOrigin: state.allowCrossOrigin }, { overwrite: true });
  state.saving = false;
  if (!urlsResult.success || !settingsResult.success) {
    OS.notification.notify('儲存失敗', (urlsResult.error || settingsResult.error || '未知錯誤'), 'error');
    return false;
  }
  OS.notification.notify('已儲存', '遠端應用來源已更新', 'info');
  return true;
}

function addUrl() {
  var raw = (state.newUrl || '').trim();
  if (!raw) return;
  if (state.urls.indexOf(raw) >= 0) return;
  state.urls.push(raw);
  state.newUrl = '';
  saveState();
}

function removeUrl(index) {
  state.urls.splice(index, 1);
  saveState();
}

var app = UI.createApp({
  title: '遠端 App 管理',
  width: 640,
  height: 500,
  resizable: true,
  state: state,
  render: function (s, self) {
    loadState();
    return renderMain(s, self);
  },
});

function renderMain(s, self) {
  var rows = [
    UI.text('管理要在開機時自動載入的遠端應用 manifest URL。', {
      fontSize: '12px',
      color: 'rgba(216,232,255,0.7)',
      marginBottom: '10px',
    }),
    UI.row([
      UI.text('允許非同網域載入', { fontSize: '12px', color: 'rgba(216,232,255,0.75)' }),
      UI.checkbox({
        checked: s.allowCrossOrigin,
        onChange: function (val) {
          state.allowCrossOrigin = !!val;
          saveState();
          self.rerender();
        },
      }),
    ], { alignItems: 'center', gap: '8px', marginBottom: '10px' }),
    UI.row([
      UI.input({
        value: s.newUrl,
        placeholder: 'https://example.com/app/manifest.json',
        style: {
          padding: '8px 10px',
          borderRadius: '6px',
          fontSize: '12px',
          background: 'rgba(255,255,255,0.06)',
          color: '#d8e8ff',
          border: '1px solid rgba(255,255,255,0.12)',
          flex: '1',
        },
        onChange: function (val) { state.newUrl = val; },
      }),
      UI.button('新增', {
        onClick: function () {
          addUrl();
          self.rerender();
        },
        style: {
          padding: '8px 12px',
          borderRadius: '6px',
          fontSize: '12px',
          background: 'rgba(103,184,255,0.16)',
          color: '#67b8ff',
        },
      }),
    ], { gap: '8px', marginBottom: '12px' }),
  ];

  if (!s.urls.length) {
    rows.push(UI.text('目前沒有任何遠端應用來源。', {
      fontSize: '12px',
      color: 'rgba(216,232,255,0.4)',
      padding: '12px 0',
    }));
  } else {
    var items = [];
    for (var i = 0; i < s.urls.length; i++) {
      (function (index, url) {
        items.push(UI.row([
          UI.text(url, { fontSize: '12px', color: '#d8e8ff', flex: '1', wordBreak: 'break-all' }),
          UI.button('移除', {
            onClick: function () {
              removeUrl(index);
              self.rerender();
            },
            style: {
              padding: '6px 10px',
              borderRadius: '6px',
              fontSize: '11px',
              background: 'rgba(255,85,85,0.14)',
              color: '#ff5555',
            },
          }),
        ], { gap: '8px', padding: '8px 0', borderBottom: '1px solid rgba(255,255,255,0.06)' }));
      })(i, s.urls[i]);
    }
    rows.push(UI.column(items, { gap: '4px' }));
  }

  return UI.column(rows, { padding: '16px', flex: '1', overflow: 'auto' });
}
