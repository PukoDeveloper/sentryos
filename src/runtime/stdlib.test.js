import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

describe('stdlib UI', () => {
  it('opts into native controls and routes form events to existing callbacks', () => {
    const changed = vi.fn();
    const submitted = vi.fn();
    let tree;
    const context = {
      changed, submitted,
      OS: { ui: {
        createWindow: () => ({ success: true, data: 'window' }),
        initialize: (_id, nodes) => { tree = nodes; },
        native: (component, options) => ({ type: 'native', component, ...options }),
        panel: (children, style, id, events) => ({ type: 'panel', children, style, id, events }),
        stack: (children, style) => ({ type: 'stack', children, style }),
      } },
    };
    runInNewContext(readFileSync(join('public', 'apps', 'stdlib', 'ui.js'), 'utf8'), context);
    runInNewContext(`
      UI.useNativeComponents();
      UI.createApp({ render: function(s, a) { return [
        UI.input({ id:'input', app:a, value:'old', onChange:changed, onSubmit:submitted }),
        UI.select({ id:'select', app:a, value:'a', options:[{value:'a', label:'A'}], onChange:changed }),
        UI.checkbox({ id:'check', app:a, checked:true, onChange:changed }),
        UI.button('Save', { id:'button', app:a, onClick:function(){changed('clicked')} }),
        UI.card([UI.badge('Ready')]), UI.separator(),
        UI.card([], { id:'interactive-card', onClick:function(){changed('card')} })
      ]; } });
      onWindowEvent({windowId:'window', controlId:'input', type:'sl-input', value:'new'});
      onWindowEvent({windowId:'window', controlId:'input', type:'submit', value:'new'});
      onWindowEvent({windowId:'window', controlId:'select', type:'sl-change', value:'a'});
      onWindowEvent({windowId:'window', controlId:'check', type:'sl-change', value:true});
      onWindowEvent({windowId:'window', controlId:'button', type:'click'});
    `, context);
    expect(tree.map(node => node.component || node.type)).toEqual(['input', 'select', 'checkbox', 'button', 'card', 'divider', 'panel']);
    expect(tree[0].events).toEqual(['sl-input', 'submit']);
    expect(tree[1].children[0].attributes.value).toBe('a');
    expect(tree[2].attributes.checked).toBe(true);
    expect(tree[4].children[0].component).toBe('badge');
    expect(changed.mock.calls.map(call => call[0])).toEqual(['new', 'a', true, 'clicked']);
    expect(changed.mock.calls.slice(0, 3).map(call => call[1].type)).toEqual(['change', 'change', 'change']);
    expect(submitted.mock.calls[0][0]).toBe('new');
  });

  it('routes identical control IDs to the correct window and declares textarea focus events', () => {
    let nextWindow = 0;
    const clicked = vi.fn();
    const nodes = [];
    const context = {
      clicked,
      OS: { ui: {
        createWindow: () => ({ success: true, data: `window-${++nextWindow}` }),
        initialize: (_id, tree) => nodes.push(tree),
        button: (_text, _style, id) => ({ id }),
        textarea: (_value, _placeholder, _rows, _style, id) => ({ id }),
      } },
    };
    runInNewContext(readFileSync(join('public', 'apps', 'stdlib', 'ui.js'), 'utf8'), context);
    runInNewContext(`
      UI.createApp({ render: function(s, a) { return UI.button('one', {app:a, onClick:function(){clicked('one')}}); } });
      UI.createApp({ render: function(s, a) { return [
        UI.button('two', {app:a, onClick:function(){clicked('two')}}),
        UI.textarea({app:a, onFocus:function(){}, onBlur:function(){}})
      ]; } });
      onWindowEvent({windowId:'window-2', controlId:'__ui_0', type:'click'});
    `, context);
    expect(clicked).toHaveBeenCalledWith('two');
    expect(clicked).not.toHaveBeenCalledWith('one');
    expect(nodes[1][1].events).toEqual(['focus', 'blur']);
  });
});
