import type { Kernel } from '../kernel/Kernel';
import { Permissions } from '../kernel/constants';
import { applyRestore, createBackup, MAX_BACKUP_BYTES, prepareRestore } from '../storage/StorageBackup';

type BackupResult = { success: boolean; error?: string; data?: { entries: number; excluded?: number; conflicts?: number } };

export function registerBackupApi(kernel: Kernel): void {
  const permissions = kernel.resolve('permissions');
  const fs = kernel.resolve('fileSystem');
  const system = kernel.get('systemAppId');
  const language = kernel.resolve('languageManager');
  const text = (key: string) => language.t('backup', key);

  kernel.resolve('runtimeRegistry').registerApi('backupApi', ({ process }) => ({
    exportBackup: (selection: unknown): BackupResult => {
      if (!permissions.has(process.processAppId, Permissions.STORAGE_BACKUP)) return { success: false, error: 'PermissionDenied' };
      if (!Array.isArray(selection) || selection.length === 0 || !selection.every(value => value === 'user' || value === 'app')) {
        return { success: false, error: 'InvalidTiers' };
      }
      if (!window.confirm(text('export.confirm'))) return { success: false, error: 'Cancelled' };
      try {
        const tiers = selection.filter((value): value is 'user' | 'app' => value === 'user' || value === 'app');
        const backup = createBackup(fs, system, tiers);
        const blob = new Blob([JSON.stringify(backup.document)], { type: 'application/json' });
        if (blob.size > MAX_BACKUP_BYTES) return { success: false, error: 'BackupTooLarge' };
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `sentryos-backup-${new Date().toISOString().slice(0, 10)}.json`;
        link.hidden = true;
        document.body.appendChild(link);
        try {
          link.click();
        } finally {
          link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
        return { success: true, data: { entries: backup.document.entries.length, excluded: backup.excluded } };
      } catch (error) {
        console.error('[Backup] Export failed:', error);
        return { success: false, error: 'BackupFailed' };
      }
    },

    importBackup: (): Promise<BackupResult> => {
      if (!permissions.has(process.processAppId, Permissions.STORAGE_BACKUP)) {
        return Promise.resolve({ success: false, error: 'PermissionDenied' });
      }
      return new Promise(resolve => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.json,application/json';
        input.hidden = true;
        document.body.appendChild(input);
        let finished = false;
        let focusTimer: ReturnType<typeof setTimeout> | undefined;
        const onFocus = () => {
          focusTimer = setTimeout(() => {
            if (!input.files?.length) finish({ success: false, error: 'Cancelled' });
          }, 250);
        };
        const finish = (result: BackupResult) => {
          if (finished) return;
          finished = true;
          if (focusTimer !== undefined) clearTimeout(focusTimer);
          window.removeEventListener('focus', onFocus);
          input.remove();
          resolve(result);
        };
        input.addEventListener('cancel', () => finish({ success: false, error: 'Cancelled' }), { once: true });
        input.addEventListener('change', () => {
          const file = input.files?.[0];
          if (!file) return finish({ success: false, error: 'Cancelled' });
          if (file.size > MAX_BACKUP_BYTES) return finish({ success: false, error: 'BackupTooLarge' });
          void file.text().then(content => {
            try {
              const current = kernel.resolve('processManager').get(process.pid);
              if (!current || current.processAppId !== process.processAppId || current.status !== 'running') {
                return finish({ success: false, error: 'ProcessNotRunning' });
              }
              const plan = prepareRestore(fs, system, content);
              const message = `${text('restore.confirm')}\n${plan.document.entries.length} ${text('restore.entries')}\n${plan.conflicts} ${text('restore.conflicts')}`;
              if (!window.confirm(message)) return finish({ success: false, error: 'Cancelled' });
              applyRestore(fs, system, plan);
              finish({ success: true, data: { entries: plan.document.entries.length, conflicts: plan.conflicts } });
            } catch (error) {
              console.error('[Backup] Restore failed:', error);
              finish({ success: false, error: 'RestoreFailed' });
            }
          }, error => {
            console.error('[Backup] Cannot read backup:', error);
            finish({ success: false, error: 'ReadFailed' });
          });
        }, { once: true });
        window.addEventListener('focus', onFocus);
        try {
          input.click();
        } catch (error) {
          console.error('[Backup] Cannot open file picker:', error);
          finish({ success: false, error: 'PickerFailed' });
        }
      });
    },
  }), ['storage'], 'settings');
}
