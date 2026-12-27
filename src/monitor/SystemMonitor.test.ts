import { describe, expect, it } from 'vitest';
import { SystemMonitor } from './SystemMonitor';

describe('SystemMonitor recent events', () => {
  it('keeps bounded, structured diagnostics without permission values', () => {
    const monitor = new SystemMonitor(0);
    monitor.recordPermissionCheck('app', 'sensitive-permission-value', false);
    expect(monitor.getSnapshot(0).diagnostics).toMatchObject([{ code: 'PermissionDenied', pid: null }]);
    expect(JSON.stringify(monitor.getSnapshot(0).diagnostics)).not.toContain('sensitive-permission-value');
    for (let index = 0; index < 100; index++) monitor.recordDiagnostic('GuestError', index);
    const diagnostics = monitor.getSnapshot(0).diagnostics;
    expect(diagnostics).toHaveLength(100);
    expect(diagnostics[0]).toMatchObject({ code: 'GuestError', pid: 99 });
    expect(JSON.stringify(diagnostics)).not.toContain('sensitive-permission-value');
  });

  it('retains the newest bounded event history in reverse chronological order', () => {
    const monitor = new SystemMonitor(0);
    for (let index = 0; index < 205; index++) {
      monitor.recordEventEmit('test-app', `event-${index}`);
    }

    const recent = monitor.getRecentEvents(200);

    expect(recent).toHaveLength(200);
    expect(recent[0].event).toBe('event-204');
    expect(recent[199].event).toBe('event-5');
    expect(monitor.getRecentEvents(2).map(event => event.event)).toEqual(['event-204', 'event-203']);
  });
});
