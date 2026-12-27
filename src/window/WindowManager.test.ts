// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { WindowManager } from './WindowManager';
import { uiComponentRegistry } from './UiComponentRegistry';
import type { WindowUiEvent, WindowUiNode } from './types';

describe('window UI scroll restoration', () => {
    let manager: WindowManager | undefined;
    afterEach(() => {
        manager?.destroy();
        document.body.replaceChildren();
    });

    it('honors owner-scoped close guards but permits forced process cleanup', () => {
        const host = document.createElement('div');
        manager = new WindowManager(host, () => {});
        const first = manager.createWindow(
            { processAppId: 'owner', appDefId: 'app', appName: 'App' },
            { title: 'App', width: 400, height: 300 },
        ).data!;
        expect(manager.registerCloseGuard('other', first, () => false).success).toBe(false);
        const guard = manager.registerCloseGuard('owner', first, () => false);
        expect(guard.success).toBe(true);
        expect(manager.closeWindow('owner', first)).toEqual({ success: false, error: 'CloseCancelled' });
        expect(manager.getWindowsByProcess('owner')).toContain(first);
        guard.data!();
        expect(manager.closeWindow('owner', first).success).toBe(true);
        const second = manager.createWindow(
            { processAppId: 'owner', appDefId: 'app', appName: 'App' },
            { title: 'App', width: 400, height: 300 },
        ).data!;
        manager.registerCloseGuard('owner', second, () => false);
        expect(manager.closeWindow('owner', second, true).success).toBe(true);
    });

    describe('native UI components', () => {
        let manager: WindowManager | undefined;
        afterEach(() => {
            manager?.destroy();
            document.body.replaceChildren();
        });

        it('renders, patches, appends and removes components without losing parent events', () => {
            const host = document.createElement('div');
            document.body.appendChild(host);
            const events: WindowUiEvent[] = [];
            manager = new WindowManager(host, event => events.push(event));
            const windowId = manager.createWindow(
                { processAppId: 'owner', appDefId: 'app', appName: 'App' },
                { title: 'App', width: 400, height: 300 },
            ).data!;
            const native = uiComponentRegistry.getApiBuilders().get('native')!;
            expect(native('button', { id: 'old', text: 'Old' })).toMatchObject({ type: 'native', component: 'button', id: 'old' });
            const tree: WindowUiNode[] = [{ type: 'native', component: 'card', id: 'card', events: ['click'], children: [
                { type: 'native', component: 'button', id: 'old', text: 'Old', attributes: { slot: 'header', variant: 'primary' }, events: ['click'] },
            ] }];
            expect(manager.initializeUi('owner', windowId, tree).success).toBe(true);
            const card = host.querySelector('sl-card')!;
            const old = host.querySelector('sl-button')!;
            expect(old.getAttribute('slot')).toBe('header');
            expect(old.textContent).toBe('Old');
            expect(manager.updateUi('other', windowId, 'old', { text: 'No' }).success).toBe(false);
            expect(() => manager!.updateUi('owner', windowId, 'card', {
                attributes: { src: 'https://example.test/a' }, children: [],
            })).toThrow('Unsupported native UI attribute');
            expect(manager.updateUi('owner', windowId, 'old', { text: 'Still present' }).success).toBe(true);
            expect(manager.updateUi('owner', windowId, 'card', { children: [
                { type: 'native', component: 'badge', id: 'new', text: 'New' },
            ] }).success).toBe(true);
            old.click();
            card.click();
            expect(events.map(event => event.controlId)).toEqual(['card']);
            expect(manager.updateUi('owner', windowId, 'old', { text: 'Missing' }).success).toBe(false);
            expect(manager.appendUiNode('owner', windowId, 'card', [
                { type: 'native', component: 'button', id: 'added', text: 'Added', events: ['click'] },
            ]).success).toBe(true);
            const added = host.querySelector('sl-button')!;
            expect(manager.removeUiNode('owner', windowId, 'added').success).toBe(true);
            added.click();
            expect(events).toHaveLength(1);
        });

        it('serializes native input values and custom event details', () => {
            const host = document.createElement('div');
            document.body.appendChild(host);
            const events: WindowUiEvent[] = [];
            manager = new WindowManager(host, event => events.push(event));
            const windowId = manager.createWindow(
                { processAppId: 'app', appDefId: 'app', appName: 'App' },
                { title: 'App', width: 400, height: 300 },
            ).data!;
            manager.initializeUi('app', windowId, [{
                type: 'native', component: 'input', id: 'input',
                attributes: { label: 'Name' }, events: ['sl-input'],
            }]);
            const input = host.querySelector<HTMLElement & { value: string }>('sl-input')!;
            input.value = 'hello';
            input.dispatchEvent(new CustomEvent('sl-input', { detail: { name: 'test', nested: {} } }));
            expect(events).toHaveLength(1);
            expect(events[0]).toMatchObject({ processAppId: 'app', windowId, controlId: 'input', type: 'sl-input', value: 'hello', detail: { name: 'test' } });
            expect(manager.updateUi('app', windowId, 'input', { value: 'changed', attributes: { disabled: true } }).success).toBe(true);
            expect(input.value).toBe('changed');
            expect(input.hasAttribute('disabled')).toBe(true);
        });

        it('dispatches native input submissions without submitting IME composition', () => {
            const host = document.createElement('div');
            const events: WindowUiEvent[] = [];
            manager = new WindowManager(host, event => events.push(event));
            const windowId = manager.createWindow(
                { processAppId: 'app', appDefId: 'app', appName: 'App' },
                { title: 'App', width: 400, height: 300 },
            ).data!;
            manager.initializeUi('app', windowId, [{
                type: 'native', component: 'input', id: 'command', events: ['submit'],
            }]);
            const input = host.querySelector<HTMLElement & { value: string }>('sl-input')!;
            input.value = 'hello';
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }));
            expect(events).toHaveLength(0);
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
            expect(events).toMatchObject([{ type: 'submit', value: 'hello' }]);
        });

        it('passes pointer coordinates for native context menus', () => {
            const host = document.createElement('div');
            const events: WindowUiEvent[] = [];
            manager = new WindowManager(host, event => events.push(event));
            const windowId = manager.createWindow(
                { processAppId: 'app', appDefId: 'app', appName: 'App' },
                { title: 'App', width: 400, height: 300 },
            ).data!;
            manager.initializeUi('app', windowId, [{
                type: 'native', component: 'button', id: 'button', events: ['contextmenu'],
            }]);
            host.querySelector('sl-button')!.dispatchEvent(new MouseEvent('contextmenu', { clientX: 42, clientY: 73 }));
            expect(events).toMatchObject([{ type: 'contextmenu', x: 42, y: 73 }]);
        });

        it('applies and patches compatibility styles on native controls', () => {
            const host = document.createElement('div');
            manager = new WindowManager(host, () => {});
            const windowId = manager.createWindow(
                { processAppId: 'app', appDefId: 'app', appName: 'App' },
                { title: 'App', width: 400, height: 300 },
            ).data!;
            manager.initializeUi('app', windowId, [{
                type: 'native', component: 'button', id: 'button', compat: true,
                style: { background: 'red', padding: '4px', className: 'custom' },
            }]);
            const button = host.querySelector<HTMLElement>('sl-button')!;
            expect(button.classList.contains('custom')).toBe(true);
            expect(button.classList.contains('sentry-compat-control')).toBe(true);
            expect(button.style.getPropertyValue('--sentry-control-background')).toBe('red');
            expect(button.style.getPropertyValue('--sentry-control-padding')).toBe('4px');
            manager.updateUi('app', windowId, 'button', { style: { background: 'blue' } });
            expect(button.style.getPropertyValue('--sentry-control-background')).toBe('blue');
        });

        it('keeps console output and command submission when using a native input', () => {
            const host = document.createElement('div');
            const submitted: string[] = [];
            manager = new WindowManager(host, () => {});
            const consoleWindow = manager.createConsoleWindow(
                { processAppId: 'console', appDefId: 'console', appName: 'Console' },
                'Console',
                command => submitted.push(command),
            );
            const input = host.querySelector<HTMLElement & { value: string }>('sl-input.console-input')!;
            const output = host.querySelector('.console-output')!;
            consoleWindow.appendLine('\u001b[31mred\u001b[0m');
            expect(output.textContent).toContain('red');
            input.value = 'help';
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true }));
            expect(submitted).toEqual([]);
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
            expect(submitted).toEqual(['help']);
            expect(input.value).toBe('');
            expect(output.textContent).toContain('> help');
            consoleWindow.clear();
            expect(output.textContent).toBe('');
        });

        it('rejects unsafe components, attributes, and input types', () => {
            const host = document.createElement('div');
            manager = new WindowManager(host, () => {});
            const windowId = manager.createWindow(
                { processAppId: 'app', appDefId: 'app', appName: 'App' },
                { title: 'App', width: 400, height: 300 },
            ).data!;
            const initialize = (node: WindowUiNode) => manager!.initializeUi('app', windowId, [node]);
            expect(() => initialize({ type: 'native', component: 'include' })).toThrow('Unsupported native UI component');
            expect(() => initialize({ type: 'native', component: 'dialog' })).toThrow('Unsupported native UI component');
            expect(() => initialize({ type: 'native', component: 'avatar', attributes: { image: 'https://example.test/a' } })).toThrow('Unsupported native UI attribute');
            expect(() => initialize({ type: 'native', component: 'button', attributes: { onclick: 'alert(1)' } })).toThrow('Unsupported native UI attribute');
            expect(() => initialize({ type: 'native', component: 'input', attributes: { type: 'file' } })).toThrow('Unsupported native UI input type');
        });
    });

    it('preserves window and nested scroll positions with and without control IDs', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        manager = new WindowManager(host, () => {});
        const windowId = manager.createWindow(
            { processAppId: 'app', appDefId: 'app', appName: 'App' },
            { title: 'App', width: 400, height: 300 },
        ).data!;
        const tree: WindowUiNode[] = [{
            type: 'panel', id: 'container', children: [{
                type: 'panel', children: [{ type: 'panel', id: 'inner', children: [] }],
            }],
        }];
        expect(manager.initializeUi('app', windowId, tree, { preserveScroll: true }).success).toBe(true);
        const content = host.querySelector<HTMLElement>('.window-content')!;
        const anchor = content.firstElementChild as HTMLElement;
        const anonymous = anchor.firstElementChild as HTMLElement;
        const inner = anonymous.firstElementChild as HTMLElement;
        content.scrollTop = 10;
        anchor.scrollTop = 20;
        anonymous.scrollTop = 30;
        anonymous.scrollLeft = 40;
        inner.scrollTop = 50;

        manager.initializeUi('app', windowId, tree, { preserveScroll: true });

        const newAnchor = content.firstElementChild as HTMLElement;
        const newAnonymous = newAnchor.firstElementChild as HTMLElement;
        const newInner = newAnonymous.firstElementChild as HTMLElement;
        expect([content.scrollTop, newAnchor.scrollTop, newAnonymous.scrollTop, newAnonymous.scrollLeft, newInner.scrollTop])
            .toEqual([10, 20, 30, 40, 50]);

        manager.initializeUi('app', windowId, tree);
        expect((content.firstElementChild!.firstElementChild as HTMLElement).scrollTop).toBe(0);
    });

    it('does not restore an anonymous scroll position onto a different component', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        manager = new WindowManager(host, () => {});
        const windowId = manager.createWindow(
            { processAppId: 'app', appDefId: 'app', appName: 'App' },
            { title: 'App', width: 400, height: 300 },
        ).data!;
        manager.initializeUi('app', windowId, [{ type: 'panel', children: [{ type: 'panel', children: [] }] }]);
        const content = host.querySelector<HTMLElement>('.window-content')!;
        (content.firstElementChild!.firstElementChild as HTMLElement).scrollTop = 60;
        manager.initializeUi('app', windowId, [{ type: 'panel', children: [{ type: 'label', text: 'different' }] }], { preserveScroll: true });
        expect((content.firstElementChild!.firstElementChild as HTMLElement).scrollTop).toBe(0);
    });

    it('does not restore scroll onto an ID reused for another component type', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        manager = new WindowManager(host, () => {});
        const windowId = manager.createWindow(
            { processAppId: 'app', appDefId: 'app', appName: 'App' },
            { title: 'App', width: 400, height: 300 },
        ).data!;
        manager.initializeUi('app', windowId, [{ type: 'panel', id: 'target', children: [] }]);
        const content = host.querySelector<HTMLElement>('.window-content')!;
        (content.firstElementChild as HTMLElement).scrollTop = 60;
        manager.initializeUi('app', windowId, [{ type: 'label', id: 'target', text: 'different' }], { preserveScroll: true });
        expect((content.firstElementChild as HTMLElement).scrollTop).toBe(0);
    });
});
