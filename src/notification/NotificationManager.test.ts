// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { NotificationManager } from './NotificationManager';

describe('NotificationManager', () => {
  it('shows system warnings even when do not disturb is enabled', () => {
    const manager = new NotificationManager();
    const container = manager.createContainer();
    manager.doNotDisturb = true;
    expect(manager.notify({ title: 'ordinary' })).toBe('');
    expect(manager.notify({ title: 'trusted plugin warning', duration: 0, bypassDoNotDisturb: true })).not.toBe('');
    expect(container.textContent).toContain('trusted plugin warning');
    manager.destroy();
  });
});
