import type { Kernel } from '../kernel/Kernel';
import { Permissions } from '../kernel/constants';

export function registerSystemApi(kernel: Kernel): void {
  const runtimeRegistry = kernel.resolve('runtimeRegistry');
  const permissions = kernel.resolve('permissions');
  const processManager = kernel.resolve('processManager');
  const launcher = kernel.resolve('applicationLauncher');

  runtimeRegistry.registerApi('systemApi', ({ pid, process }) => ({
    terminateProcess: (targetPid: number) => {
      if (!permissions.has(process.processAppId, Permissions.PROCESS_TERMINATE)) {
        return { success: false, error: 'PermissionDenied' };
      }
      const target = processManager.get(targetPid);
      if (!target) return { success: false, error: 'NotFound' };
      const reason = target.pid === pid ? 'Self-terminated' : `Terminated by PID ${pid}`;
      setTimeout(() => launcher.terminateApplication(target.processAppId, reason), 0);
      return { success: true, data: targetPid };
    },
    getSystemTime: () => Date.now(),
    getHighResolutionTime: () => typeof performance !== 'undefined' ? performance.now() : Date.now(),
  }), ['process'], 'system');
}
