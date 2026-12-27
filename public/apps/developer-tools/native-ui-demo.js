var windowResult = OS.ui.createWindow({
  title: '原生 UI 元件示範',
  width: 520,
  height: 420,
  resizable: true
});
if (!windowResult.success) throw new Error('建立視窗失敗: ' + windowResult.error);
var windowId = windowResult.data;
var count = 0;

var uiResult = OS.ui.initialize(windowId, [
  OS.ui.native('card', {
    style: { display: 'block', margin: '16px' },
    children: [
      OS.ui.native('badge', { text: 'Shoelace', attributes: { slot: 'header', variant: 'primary', pill: true } }),
      OS.ui.native('input', {
        id: 'name', attributes: { label: '名稱', placeholder: '輸入文字' },
        events: ['sl-input'], style: { marginBottom: '16px' }
      }),
      OS.ui.native('button', {
        id: 'increment', text: '點擊計數', attributes: { variant: 'primary' }, events: ['click']
      }),
      OS.ui.native('badge', {
        id: 'count', text: '0', attributes: { variant: 'success', pill: true },
        style: { marginLeft: '12px' }
      }),
      OS.ui.native('divider'),
      OS.ui.native('tag', { id: 'preview', text: '尚未輸入文字' })
    ]
  })
]);
if (!uiResult.success) throw new Error('建立 UI 失敗: ' + uiResult.error);

globalThis.onWindowEvent = function (event) {
  if (event.windowId !== windowId) return;
  if (event.controlId === 'increment' && event.type === 'click') {
    count += 1;
    OS.ui.update(windowId, 'count', { text: String(count) });
  } else if (event.controlId === 'name' && event.type === 'sl-input') {
    OS.ui.update(windowId, 'preview', { text: event.value || '尚未輸入文字' });
  }
};
