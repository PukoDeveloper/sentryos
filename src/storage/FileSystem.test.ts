import { afterEach, describe, expect, it, vi } from 'vitest';
import { Kernel, type ServiceMap } from '../kernel/Kernel';
import { WebFileSystemAdapter } from './FileSystem';
import { PermissionsManager } from '../permissions/PermissionsManager';
import { SystemMonitor } from '../monitor/SystemMonitor';

describe('WebFileSystemAdapter persistence', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('notifies subscribers only of successful in-memory changes and supports unsubscription', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    const kernel = new Kernel();
    kernel.register('permissions', { has: () => true, can: () => true } as unknown as ServiceMap['permissions']);
    kernel.set('systemAppId', 'system');
    kernel.set('userAppId', 'user');
    const fs = new WebFileSystemAdapter(kernel);
    const listener = vi.fn();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const unsubscribeBroken = fs.onDidChange(() => { throw new Error('listener failure'); });
    const unsubscribe = fs.onDidChange(listener);
    expect(fs.write('system', 'user', 'doc', 'first').success).toBe(true);
    expect(fs.delete('system', 'user', 'missing').success).toBe(false);
    expect(fs.delete('system', 'user', 'doc').success).toBe(true);
    await Promise.resolve();
    expect(listener.mock.calls).toEqual([
      [{ tier: 'user', key: 'doc', action: 'write' }],
      [{ tier: 'user', key: 'doc', action: 'delete' }],
    ]);
    expect(log).toHaveBeenCalledTimes(2);
    unsubscribeBroken();
    fs.write('system', 'user', 'doc', 'second');
    unsubscribe();
    await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(fs.flush().success).toBe(true);
    log.mockRestore();
  });

  it('reports changed keys from another browser tab without exposing file contents', async () => {
    const storage = { getItem: () => null, setItem: vi.fn() };
    const target = new EventTarget();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', target);
    const kernel = new Kernel();
    kernel.register('permissions', { has: () => true, can: () => true } as unknown as ServiceMap['permissions']);
    kernel.set('systemAppId', 'system');
    kernel.set('userAppId', 'user');
    const fs = new WebFileSystemAdapter(kernel, { persistenceKey: 'external-test' });
    const listener = vi.fn();
    const unsubscribe = fs.onDidChange(listener);
    const entry = (key: string, data: string) => ({
      key, data, tier: 'user', ownerAppId: 'user', createdAt: 1, updatedAt: 1,
    });
    const oldValue = JSON.stringify([entry('doc', 'old'), entry('unchanged', 'same')]);
    const newValue = JSON.stringify([entry('doc', 'new'), entry('unchanged', 'same')]);
    target.dispatchEvent(Object.assign(new Event('storage'), {
      key: 'external-test:user', oldValue, newValue, storageArea: storage,
    }));
    await Promise.resolve();
    expect(listener).toHaveBeenCalledExactlyOnceWith({ tier: 'user', key: 'doc', action: 'external' });
    unsubscribe();
    target.dispatchEvent(Object.assign(new Event('storage'), {
      key: 'external-test:user', oldValue, newValue, storageArea: storage,
    }));
    await Promise.resolve();
    expect(listener).toHaveBeenCalledOnce();
  });

  it('handles external deletions and conservatively reports corrupted or cleared snapshots', async () => {
    const storage = { getItem: () => null, setItem: vi.fn() };
    const target = new EventTarget();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', target);
    const kernel = new Kernel();
    kernel.register('permissions', { has: () => true, can: () => true } as unknown as ServiceMap['permissions']);
    kernel.set('systemAppId', 'system');
    kernel.set('userAppId', 'user');
    const fs = new WebFileSystemAdapter(kernel, { persistenceKey: 'external-test' });
    const listener = vi.fn();
    fs.onDidChange(listener);
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    const dispatch = (key: string | null, oldValue: string | null, newValue: string | null, storageArea = storage) =>
      target.dispatchEvent(Object.assign(new Event('storage'), { key, oldValue, newValue, storageArea }));
    dispatch('other:user', '[]', '[]');
    dispatch('external-test:user', '[]', '[]', { getItem: () => null, setItem: vi.fn() });
    dispatch('external-test:user', JSON.stringify([{
      key: 'deleted', data: 1, tier: 'user', ownerAppId: 'user', createdAt: 1, updatedAt: 1,
    }]), '[]');
    dispatch('external-test:user', '{invalid', '[]');
    dispatch(null, null, null);
    await Promise.resolve();
    expect(listener).toHaveBeenCalledWith({ tier: 'user', key: 'deleted', action: 'external' });
    expect(listener.mock.calls.filter(([change]) => change.tier === 'user' && change.key === null)).toHaveLength(2);
    expect(listener).toHaveBeenCalledTimes(6);
    expect(report).toHaveBeenCalledOnce();
    report.mockRestore();
  });

  it('coalesces same-tier writes and persists the latest tier snapshot', async () => {
    const persisted = new Map<string, string>();
    const setItem = vi.fn((key: string, value: string) => persisted.set(key, value));
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem,
    });

    const kernel = new Kernel();
    kernel.register('permissions', {
      has: () => true,
      can: () => true,
    } as unknown as ServiceMap['permissions']);
    kernel.set('systemAppId', 'system');
    kernel.set('userAppId', 'user');
    const fileSystem = new WebFileSystemAdapter(kernel, { persistenceKey: 'test-fs' });

    expect(fileSystem.write('user_app', 'user', 'first', { value: 1 }).success).toBe(true);
    expect(fileSystem.write('user_app', 'user', 'second', { value: 2 }).success).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 125));

    expect(setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(persisted.get('test-fs:user') ?? '[]').map((entry: { key: string }) => entry.key))
      .toEqual(['first', 'second']);
  });

  it('reports failed persistence and retries pending changes', () => {
    const setItem = vi.fn().mockImplementationOnce(() => { throw new Error('quota exceeded'); });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const kernel = new Kernel();
    kernel.register('permissions', { has: () => true, can: () => true } as unknown as ServiceMap['permissions']);
    kernel.set('systemAppId', 'system');
    kernel.set('userAppId', 'user');
    const fileSystem = new WebFileSystemAdapter(kernel, { persistenceKey: 'test-fs' });
    const onError = vi.fn();
    fileSystem.onPersistenceError(onError);
    try {
      expect(fileSystem.write('user', 'user', 'doc', 'content').success).toBe(true);
      expect(fileSystem.flush()).toEqual({ success: false, error: 'PersistenceFailed' });
      expect(onError).toHaveBeenCalledWith('user', 'PersistenceFailed');
      expect(fileSystem.flush()).toEqual({ success: true });
      expect(setItem).toHaveBeenCalledTimes(2);
    } finally {
      log.mockRestore();
    }
  });

  it('does not postpone persistence indefinitely during frequent writes', () => {
    vi.useFakeTimers();
    const setItem = vi.fn((_key: string, _value: string) => {});
    vi.stubGlobal('localStorage', { getItem: () => null, setItem });
    const kernel = new Kernel();
    kernel.register('permissions', { has: () => true, can: () => true } as unknown as ServiceMap['permissions']);
    kernel.set('systemAppId', 'system');
    kernel.set('userAppId', 'user');
    const fileSystem = new WebFileSystemAdapter(kernel, { persistenceKey: 'test-fs' });
    try {
      fileSystem.write('user', 'user', 'doc', 'first');
      vi.advanceTimersByTime(75);
      fileSystem.write('user', 'user', 'doc', 'second');
      vi.advanceTimersByTime(25);
      expect(setItem).toHaveBeenCalledTimes(1);
      expect(JSON.parse(setItem.mock.calls[0][1])[0].data).toBe('second');
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves a corrupted tier and refuses to overwrite it', () => {
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => key.endsWith(':user') ? '{invalid' : null,
      setItem,
    });

    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const kernel = new Kernel();
    kernel.register('permissions', { has: () => true, can: () => true } as unknown as ServiceMap['permissions']);
    kernel.set('systemAppId', 'system');
    kernel.set('userAppId', 'user');
    try {
      const fileSystem = new WebFileSystemAdapter(kernel, { persistenceKey: 'test-fs' });
      const onError = vi.fn();
      fileSystem.onPersistenceError(onError);
      expect(onError).toHaveBeenCalledWith('user', 'StorageCorrupted');
      expect(fileSystem.read('user', 'user', 'doc')).toEqual({ success: false, error: 'StorageCorrupted' });
      expect(fileSystem.write('user', 'user', 'doc', 'replacement')).toEqual({ success: false, error: 'StorageCorrupted' });
      expect(fileSystem.flush()).toEqual({ success: true });
      expect(fileSystem.retryPersistence()).toEqual({ success: false, error: 'StorageCorrupted' });
      expect(setItem).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });

  it('distinguishes unavailable storage and reloads the original data after retry', () => {
    let unavailable = true;
    const snapshot = JSON.stringify([{
      key: 'doc', tier: 'user', ownerAppId: 'owner', data: 'original', createdAt: 1, updatedAt: 1,
    }]);
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => {
        if (key.endsWith(':user') && unavailable) throw new Error('storage unavailable');
        return key.endsWith(':user') ? snapshot : null;
      },
      setItem: vi.fn(),
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const kernel = new Kernel();
      kernel.register('permissions', { has: () => true, can: () => true } as unknown as ServiceMap['permissions']);
      kernel.set('systemAppId', 'system');
      kernel.set('userAppId', 'user');
      const fs = new WebFileSystemAdapter(kernel, { persistenceKey: 'retry-test' });
      expect(fs.read('system', 'user', 'doc').error).toBe('PersistenceFailed');
      expect(fs.write('system', 'user', 'doc', 'changed').error).toBe('PersistenceFailed');
      unavailable = false;
      expect(fs.retryPersistence().success).toBe(true);
      expect(fs.read('system', 'user', 'doc').data?.data).toBe('original');
    } finally {
      log.mockRestore();
    }
  });

  it('does not count capability probes as denied operations while preserving real denials', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    const kernel = new Kernel();
    const permissions = new PermissionsManager(kernel);
    const system = permissions.init().data as string;
    const app = permissions.new(system, ['file.list.sys', 'file.list.app', 'file.list.user', 'file.list.cache']).data as string;
    kernel.set('systemAppId', system);
    kernel.set('userAppId', 'user');
    kernel.register('permissions', permissions);
    const monitor = new SystemMonitor(Date.now());
    kernel.register('systemMonitor', monitor);
    const fileSystem = new WebFileSystemAdapter(kernel, { tiers: { plugin: { capacity: 100 } } });

    expect(fileSystem.usage(app).success).toBe(true);
    expect(fileSystem.getTierInfo(app).data?.tiers.map(tier => tier.name)).not.toContain('plugin');
    expect(fileSystem.list(app).success).toBe(true);
    expect(monitor.getPermissionStats().byApp[app]).toBeUndefined();

    expect(fileSystem.write(app, 'user', 'test', 'data')).toMatchObject({ success: false, error: 'PermissionDenied' });
    expect(fileSystem.listByPrefix(app, 'plugin', '')).toMatchObject({ success: false, error: 'PermissionDenied' });
    expect(monitor.getPermissionStats().byApp[app].deniedPermissions).toEqual({
      'file.write.user': 1,
      'file.list.plugin': 1,
    });
  });

  it('does not let list-all read, modify, or expose file contents', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    const kernel = new Kernel();
    const permissions = new PermissionsManager(kernel);
    const system = permissions.init().data as string;
    const app = permissions.new(system, ['file.list-all']).data as string;
    kernel.set('systemAppId', system);
    kernel.set('userAppId', 'user');
    kernel.register('permissions', permissions);
    const fs = new WebFileSystemAdapter(kernel);
    expect(fs.write(system, 'user', 'document', 'private').success).toBe(true);
    expect(fs.listByPrefix(app, 'user', '').data).toMatchObject([{ key: 'document', data: null }]);
    expect(fs.list(app).data?.find(entry => entry.key === 'document')?.data).toBeNull();
    expect(fs.read(app, 'user', 'document').error).toBe('PermissionDenied');
    expect(fs.write(app, 'user', 'document', 'changed').error).toBe('PermissionDenied');
    expect(fs.delete(app, 'user', 'document').error).toBe('PermissionDenied');
    expect(fs.read(system, 'user', 'document').data?.data).toBe('private');
    expect(fs.flush().success).toBe(true);
  });

  it('enforces tier-specific list policies even with list-all permission', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    const kernel = new Kernel();
    const permissions = new PermissionsManager(kernel);
    const system = permissions.init().data as string;
    const app = permissions.new(system, ['file.list-all']).data as string;
    kernel.set('systemAppId', system);
    kernel.set('userAppId', 'user');
    kernel.register('permissions', permissions);
    const fs = new WebFileSystemAdapter(kernel, { tiers: { user: { access: { app: { list: false } } } } });
    expect(fs.list(app, 'user').error).toBe('PermissionDenied');
    expect(fs.listByPrefix(app, 'user', '').error).toBe('PermissionDenied');
  });
});
