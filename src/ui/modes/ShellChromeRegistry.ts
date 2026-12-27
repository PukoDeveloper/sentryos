import type { ShellChromeComponent } from '../chrome/types';
import type { ShellChromeSlot } from './types';

class ShellChromeRegistry {
  private components = new Map<string, ShellChromeComponent>();
  private mounted = new Map<string, { component: ShellChromeComponent; element?: HTMLElement }>();

  register(component: ShellChromeComponent): void {
    if (this.components.has(component.id)) {
      throw new Error(`Shell chrome component "${component.id}" is already registered`);
    }
    this.components.set(component.id, component);
  }

  get(id: string): ShellChromeComponent | undefined {
    return this.components.get(id);
  }

  getAll(): ShellChromeComponent[] {
    return Array.from(this.components.values());
  }

  getBySlot(slot: ShellChromeSlot): ShellChromeComponent[] {
    return this.getAll()
      .filter(c => c.slot === slot)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  isMounted(id: string): boolean {
    return this.mounted.has(id);
  }

  markMounted(id: string, component: ShellChromeComponent, element?: HTMLElement): void {
    this.mounted.set(id, { component, element });
  }

  unmountAll(): void {
    for (const [, entry] of this.mounted) {
      entry.component.unmount?.();
      entry.element?.remove();
    }
    this.mounted.clear();
  }

  unmount(id: string): void {
    const entry = this.mounted.get(id);
    if (!entry) return;
    entry.component.unmount?.();
    entry.element?.remove();
    this.mounted.delete(id);
  }

  unregister(id: string): boolean {
    if (this.mounted.has(id)) {
      this.unmount(id);
    }
    return this.components.delete(id);
  }
}

export { ShellChromeRegistry };
