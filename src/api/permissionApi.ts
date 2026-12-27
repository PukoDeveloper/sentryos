import type { Kernel } from '../kernel/Kernel';

export function registerPermissionApi(kernel: Kernel): void {
  kernel.resolve('runtimeRegistry').registerApi('permissionApi', ({ process }) => ({
    has: (permission: unknown) => {
      if (typeof permission !== 'string' || !permission || permission.length > 200) {
        return { success: false, error: 'InvalidPermission' };
      }
      const current = kernel.resolve('processManager').get(process.pid);
      if (!current || current.processAppId !== process.processAppId || current.status !== 'running') {
        return { success: false, error: 'ProcessNotRunning' };
      }
      return { success: true, data: { granted: kernel.resolve('permissions').can(process.processAppId, permission) } };
    },
    request: async (permission: unknown) => {
      const current = kernel.resolve('processManager').get(process.pid);
      if (!current || current.processAppId !== process.processAppId || current.status !== 'running') {
        return { success: false, error: 'ProcessNotRunning' };
      }
      const app = kernel.get('catalogApps').find(item => item.appId === process.appDefId);
      if (!app) return { success: false, error: 'AppNotFound' };
      return kernel.resolve('appConsent').requestOptional(app, current, permission);
    },
  }), [], 'permissions');
}
