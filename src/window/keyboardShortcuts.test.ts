// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { WindowManager } from './WindowManager';

describe('window keyboard shortcuts', () => {
    let manager: WindowManager | undefined;
    afterEach(() => {
        manager?.destroy();
        document.body.replaceChildren();
    });

    it('controls the focused window without intercepting text entry or blocked windows', () => {
        const desktop = document.createElement('div');
        desktop.className = 'desktop-shell';
        const host = document.createElement('div');
        desktop.appendChild(host);
        document.body.appendChild(desktop);
        let locale = 'en';
        manager = new WindowManager(host, () => {}, action => `${locale}:${action}`);
        const id = manager.createWindow(
            { processAppId: 'owner', appDefId: 'app', appName: 'App' },
            { title: 'App', width: 400, height: 300 },
        ).data!;
        const root = host.querySelector<HTMLElement>('.window-shell')!;
        expect(root.querySelector('[data-window-action="minimize"]')?.getAttribute('aria-label')).toBe('en:minimize');
        locale = 'zh';
        manager.refreshWindowLabels();
        expect(root.querySelector('[data-window-action="minimize"]')?.getAttribute('aria-label')).toBe('zh:minimize');
        const press = (target: HTMLElement, key: string) => {
            const event = new KeyboardEvent('keydown', { key, altKey: true, shiftKey: true, bubbles: true, cancelable: true });
            target.dispatchEvent(event);
            return event.defaultPrevented;
        };
        expect(press(root, 'm')).toBe(true);
        expect(manager.getOpenWindowSummaries()[0].state).toBe('maximized');
        const input = document.createElement('input');
        root.appendChild(input);
        expect(press(input, 'm')).toBe(false);
        expect(manager.getOpenWindowSummaries()[0].state).toBe('maximized');
        manager.setWindowBlocked(id, true);
        expect(press(root, 'm')).toBe(false);
        manager.setWindowBlocked(id, false);
        expect(press(root, 'm')).toBe(true);
        expect(manager.getOpenWindowSummaries()[0].state).toBe('normal');
        expect(press(root, 'f')).toBe(true);
        expect(document.activeElement).toBe(root);
        expect(press(root, 'n')).toBe(true);
        expect(manager.getOpenWindowSummaries()[0].state).toBe('minimized');
    });
});
