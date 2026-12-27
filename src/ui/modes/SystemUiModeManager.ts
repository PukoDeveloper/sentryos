import type { Kernel } from '../../kernel/Kernel';
import type { DesktopShell } from '../DesktopShell';
import type { SystemUiConfig, SystemUiModeDefinition, SystemUiModeId } from './types';
import { resolveModes } from './builtinModes';
import { ShellChromeRegistry } from './ShellChromeRegistry';
import { registerBuiltinChromeComponents } from '../chrome/builtinChrome';
import type { ShellChromeContext } from '../chrome/types';
import type { ShellChromeComponent } from '../chrome/types';

type ModeChangeHandler = (mode: SystemUiModeDefinition) => void;

class SystemUiModeManager {
  private modes = new Map<SystemUiModeId, SystemUiModeDefinition>();
  private currentMode: SystemUiModeDefinition | null = null;
  private chromeRegistry = new ShellChromeRegistry();
  private shell: DesktopShell | null = null;
  private kernel: Kernel | null = null;
  private modeChangeHandlers: ModeChangeHandler[] = [];

  constructor() {
    registerBuiltinChromeComponents(this.chromeRegistry);
  }

  configure(config?: SystemUiConfig): void {
    this.modes = resolveModes(config?.modeOverrides, config?.customModes);
  }

  bindKernel(kernel: Kernel): void {
    this.kernel = kernel;
  }

  bindShell(shell: DesktopShell): void {
    this.shell = shell;
  }

  getChromeRegistry(): ShellChromeRegistry {
    return this.chromeRegistry;
  }

  getAvailableModes(): SystemUiModeDefinition[] {
    return Array.from(this.modes.values());
  }

  getMode(id: SystemUiModeId): SystemUiModeDefinition | undefined {
    return this.modes.get(id);
  }

  getCurrentMode(): SystemUiModeDefinition | null {
    return this.currentMode;
  }

  resolveDefaultModeId(config?: SystemUiConfig): SystemUiModeId {
    const requested = config?.defaultMode ?? 'desktop';
    if (this.modes.has(requested)) return requested;
    if (this.modes.has('desktop')) return 'desktop';
    return this.modes.keys().next().value ?? 'desktop';
  }

  applyMode(modeId: SystemUiModeId): boolean {
    const mode = this.modes.get(modeId);
    if (!mode || !this.shell) return false;

    this.unmountDynamicChrome();
    this.currentMode = mode;
    this.shell.applyUiMode(mode);
    this.mountDynamicChrome(mode);

    for (const handler of this.modeChangeHandlers) {
      handler(mode);
    }
    return true;
  }

  registerMode(definition: SystemUiModeDefinition): void {
    let resolved = definition;
    if (definition.extends) {
      const parent = this.modes.get(definition.extends);
      if (parent) {
        resolved = {
          ...parent,
          ...definition,
          id: definition.id,
          enabledSlots: definition.enabledSlots ?? parent.enabledSlots,
          chromeComponents: definition.chromeComponents ?? parent.chromeComponents,
          windowInsets: definition.windowInsets ?? parent.windowInsets,
          features: { ...parent.features, ...definition.features },
        };
      }
    }
    this.modes.set(resolved.id, resolved);
  }

  unregisterMode(id: SystemUiModeId): boolean {
    const builtinIds = ['browser', 'desktop', 'laptop', 'mobile-native'];
    if (builtinIds.includes(id)) return false;
    return this.modes.delete(id);
  }

  registerChromeComponent(component: ShellChromeComponent): void {
    this.chromeRegistry.register(component);
  }

  unregisterChromeComponent(id: string): boolean {
    if (this.chromeRegistry.isMounted(id)) {
      this.chromeRegistry.unmount(id);
    }
    return this.chromeRegistry.unregister(id);
  }

  onModeChange(handler: ModeChangeHandler): void {
    this.modeChangeHandlers.push(handler);
  }

  refreshChrome(): void {
    if (!this.currentMode) return;
    this.unmountDynamicChrome();
    this.mountDynamicChrome(this.currentMode);
  }

  private createChromeContext(mode: SystemUiModeDefinition, slotEl: HTMLElement): ShellChromeContext {
    if (!this.shell || !this.kernel) {
      throw new Error('SystemUiModeManager: shell and kernel must be bound before mounting chrome');
    }

    const languageManager = this.kernel.resolve('languageManager');
    const locale = languageManager.getCurrentLocale();

    return {
      shell: this.shell,
      slot: slotEl,
      mode: mode.id,
      modeDefinition: mode,
      locale,
      t: (key: string, pack = 'desktop') => languageManager.t(pack, key),
      resolve: (key) => this.kernel!.resolve(key),
      kernel: this.kernel,
    };
  }

  private mountDynamicChrome(mode: SystemUiModeDefinition): void {
    if (!this.shell || !this.kernel) return;

    const taskbarComponents: { id: string; component: ShellChromeComponent }[] = [];

    for (const componentId of mode.chromeComponents) {
      if (componentId === 'taskbar') continue;

      const component = this.chromeRegistry.get(componentId);
      if (!component) continue;

      if (component.slot === 'taskbar') {
        taskbarComponents.push({ id: componentId, component });
        continue;
      }

      const slotEl = this.shell.getChromeSlot(component.slot);
      if (!slotEl) continue;

      const ctx = this.createChromeContext(mode, slotEl);
      const element = component.mount(ctx);

      if (element instanceof HTMLElement && !element.isConnected) {
        slotEl.appendChild(element);
      }

      this.chromeRegistry.markMounted(componentId, component, element instanceof HTMLElement ? element : undefined);
    }

    if (taskbarComponents.length === 0) return;

    const trayHost = this.shell.getTaskbarTrayHost();
    if (!trayHost) return;

    taskbarComponents.sort((a, b) => (a.component.order ?? 0) - (b.component.order ?? 0));
    const clock = trayHost.querySelector('.desktop-taskbar-clock');

    for (const { id, component } of taskbarComponents) {
      const ctx = this.createChromeContext(mode, trayHost);
      const element = component.mount(ctx);

      if (element instanceof HTMLElement) {
        if (clock) trayHost.insertBefore(element, clock);
        else trayHost.appendChild(element);
      }

      this.chromeRegistry.markMounted(id, component, element instanceof HTMLElement ? element : undefined);
    }
  }

  private unmountDynamicChrome(): void {
    this.chromeRegistry.unmountAll();
  }
}

export { SystemUiModeManager };
