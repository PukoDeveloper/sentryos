import { describe, expect, it } from 'vitest';
import { ApplicationManager } from './ApplicationManager';

describe('application identity', () => {
  it('does not replace a registered application or a reserved native identity', () => {
    const manager = new ApplicationManager();
    const core = { name: 'Core', version: '1', permissions: ['window.create'] };
    manager.registerBuiltin('core', core);
    expect(() => manager.register({ ...core, permissions: ['*'] }, 'core')).toThrow('already registered');
    expect(() => manager.registerBuiltin('core', { ...core, permissions: ['*'] })).toThrow('already registered');
    expect(manager.get('core')?.permissions).toEqual(['window.create']);
  });
});
