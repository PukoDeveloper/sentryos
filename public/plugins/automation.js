const MAX_STEPS = 50;
const MAX_RUN_MS = 30_000;
const MAX_WAIT_MS = 10_000;
const BLOCK_INPUT_PERMISSION = 'automation.block-user-input';

let activeRun = null;

function createInputBlocker(run) {
  if (!document.body) {
    throw new Error('DesktopUnavailable');
  }

  const overlay = document.createElement('div');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'SentryOS automation is running');
  Object.assign(overlay.style, {
    position: 'fixed',
    inset: '0',
    zIndex: '9997',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'rgba(0, 0, 0, 0.62)',
    color: '#fff',
    font: '16px system-ui, sans-serif',
  });

  const panel = document.createElement('div');
  Object.assign(panel.style, {
    display: 'grid',
    gap: '12px',
    maxWidth: 'min(420px, calc(100vw - 32px))',
    padding: '24px',
    borderRadius: '12px',
    background: '#20242b',
    boxShadow: '0 12px 40px rgba(0, 0, 0, 0.45)',
    textAlign: 'center',
  });

  const message = document.createElement('div');
  message.textContent = '自動化正在執行。按 Esc 或停止即可解除輸入阻擋。';
  const stopButton = document.createElement('button');
  stopButton.type = 'button';
  stopButton.textContent = '停止自動化';
  stopButton.addEventListener('click', () => cancelRun(run, 'cancelled'));
  panel.append(message, stopButton);
  overlay.append(panel);
  document.body.append(overlay);
  stopButton.focus();

  const onKeyDown = event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelRun(run, 'cancelled');
      return;
    }
    if (event.target === stopButton && (event.key === 'Enter' || event.key === ' ')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  document.addEventListener('keydown', onKeyDown, true);

  return () => {
    document.removeEventListener('keydown', onKeyDown, true);
    overlay.remove();
  };
}

function cancelRun(run, reason) {
  if (!run || run.controller.signal.aborted) return;
  run.cancelReason = reason;
  run.controller.abort();
}

function raceWithAbort(run, operation) {
  return new Promise((resolve, reject) => {
    const cleanup = () => run.controller.signal.removeEventListener('abort', onAbort);
    const onAbort = () => {
      cleanup();
      reject(new Error(run.cancelReason ?? 'cancelled'));
    };
    if (run.controller.signal.aborted) {
      onAbort();
      return;
    }
    run.controller.signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(operation).then(
      value => {
        cleanup();
        resolve(value);
      },
      error => {
        cleanup();
        reject(error);
      },
    );
  });
}

function delay(run, milliseconds) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      run.controller.signal.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error(run.cancelReason ?? 'cancelled'));
    };
    if (run.controller.signal.aborted) onAbort();
    else run.controller.signal.addEventListener('abort', onAbort, { once: true });
  });
}

function validateSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_STEPS) {
    return 'InvalidSteps';
  }

  for (const step of steps) {
    if (!step || typeof step !== 'object' || Array.isArray(step)) return 'InvalidStep';
    if (step.action === 'launch') {
      if (typeof step.appId !== 'string' || step.appId.length === 0) return 'InvalidAppId';
    } else if (step.action === 'wait') {
      if (!Number.isInteger(step.ms) || step.ms < 0 || step.ms > MAX_WAIT_MS) return 'InvalidWait';
    } else {
      return 'UnsupportedAction';
    }
  }
  return null;
}

const plugin = {
  pluginName: 'sentryos-automation',
  pluginVersion: '1.0.0',
  pluginDescription: 'Runs bounded SentryOS workflows with optional, cancellable input blocking.',
  async setup(context) {
    const permissions = context.resolve('permissions');
    const launcher = context.resolve('applicationLauncher');
    const processManager = context.resolve('processManager');

    context.registerApi('automation', ({ process }) => ({
      run: async (steps, options = {}) => {
        const validationError = validateSteps(steps);
        if (validationError) return { success: false, error: validationError };
        if (options === null || typeof options !== 'object' || Array.isArray(options)) {
          return { success: false, error: 'InvalidOptions' };
        }

        const blockUser = options.blockUser === true;
        if (blockUser && !permissions.has(process.processAppId, BLOCK_INPUT_PERMISSION)) {
          return { success: false, error: 'PermissionDenied', permission: BLOCK_INPUT_PERMISSION };
        }
        if (activeRun) return { success: false, error: 'AutomationBusy' };

        const owner = processManager.getByProcessAppId(process.processAppId);
        if (!owner || owner.status !== 'running') return { success: false, error: 'CallerNotRunning' };
        const run = {
          ownerAppId: process.processAppId,
          controller: new AbortController(),
          cancelReason: null,
          releaseInputBlock: () => {},
        };
        activeRun = run;
        const onOwnerStopped = () => cancelRun(run, 'caller-stopped');
        owner.stopSignal.addEventListener('abort', onOwnerStopped, { once: true });

        try {
          if (blockUser) run.releaseInputBlock = createInputBlocker(run);
          const timeout = setTimeout(() => cancelRun(run, 'timeout'), MAX_RUN_MS);
          let completedSteps = 0;
          try {
            for (const step of steps) {
              if (owner.status !== 'running') cancelRun(run, 'caller-stopped');
              if (run.controller.signal.aborted) throw new Error(run.cancelReason ?? 'cancelled');
              if (step.action === 'wait') {
                await raceWithAbort(run, delay(run, step.ms));
              } else {
                const app = context.get('catalogApps').find(candidate => candidate.appId === step.appId);
                if (!app || app.runtimeType === 'Library') {
                  return { success: false, error: 'AppNotFound', step: completedSteps };
                }
                const launch = launcher.launchApplication({
                  app,
                  type: app.runtimeType,
                  callerAppId: process.processAppId,
                });
                const result = await raceWithAbort(run, launch);
                if (!result.success) {
                  return { success: false, error: result.error ?? 'LaunchFailed', step: completedSteps };
                }
              }
              completedSteps += 1;
            }
            return { success: true, completedSteps };
          } finally {
            clearTimeout(timeout);
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          return {
            success: false,
            error: reason === 'timeout' ? 'Timeout'
              : reason === 'caller-stopped' ? 'CallerStopped'
                : reason === 'cancelled' ? 'Cancelled' : reason,
          };
        } finally {
          owner.stopSignal.removeEventListener('abort', onOwnerStopped);
          run.releaseInputBlock();
          if (activeRun === run) activeRun = null;
        }
      },
      cancel: () => {
        if (!activeRun || activeRun.ownerAppId !== process.processAppId) {
          return { success: false, error: 'NoActiveAutomation' };
        }
        cancelRun(activeRun, 'cancelled');
        return { success: true };
      },
    }), ['shell.launch'], 'automation');
  },
  async teardown(context) {
    cancelRun(activeRun, 'cancelled');
    activeRun?.releaseInputBlock();
    activeRun = null;
    context.unregisterApi('automation');
  },
};

export default plugin;
