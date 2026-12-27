import { ID_PREFIX_APP_DEF } from '../kernel/constants';

interface Application {
    name: string;
    version: string;
    /** 此應用程式啟動後所擁有的權限清單 */
    permissions: string[];
    /** Permissions that may be requested separately for a running instance. */
    optionalPermissions?: string[];
    /**
     * 最大實例數。
     * undefined 或 0 = 不限制；1 = 單例模式。
     */
    maxInstances?: number;
    /** 由 ApplicationManager.register() 自動賦予，無需手動填寫 */
    appId?: string;
}

// ────────────────────────────────────────────────────────────
// ApplicationManager — 負責應用程式清單的登錄與查詢
// ────────────────────────────────────────────────────────────
class ApplicationManager {
    private applications: Map<string, Application> = new Map();
    private counter = 0;

    /**
     * 在開機或安裝時呼叫，將應用程式定義登錄進系統。
     * @param stableId 若提供，則以此作為 appId（適用於 manifest 中明確定義 id 的應用程式）
     */
    register(app: Omit<Application, 'appId'>, stableId?: string): string {
        const appId = stableId ?? `${ID_PREFIX_APP_DEF}${Date.now()}_${this.counter++}`;
        if (this.applications.has(appId)) throw new Error(`Application ID already registered: ${appId}`);
        this.applications.set(appId, { ...app, appId });
        return appId;
    }

    /** 以指定 appId 登錄內建應用程式 */
    registerBuiltin(appId: string, app: Omit<Application, 'appId'>): void {
        if (this.applications.has(appId)) throw new Error(`Application ID already registered: ${appId}`);
        this.applications.set(appId, { ...app, appId });
    }

    unregister(appId: string): boolean {
        return this.applications.delete(appId);
    }

    replace(appId: string, app: Omit<Application, 'appId'>): boolean {
        if (!this.applications.has(appId)) return false;
        this.applications.set(appId, { ...app, appId });
        return true;
    }

    get(appId: string): Application | undefined {
        return this.applications.get(appId);
    }

    getAll(): Application[] {
        return Array.from(this.applications.values());
    }
}

export { ApplicationManager, type Application };
