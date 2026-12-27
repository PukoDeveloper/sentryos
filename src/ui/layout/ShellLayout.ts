import type { ShellLayoutInsets, ShellChromeSlot } from '../modes/types';

const ALL_SLOTS: ShellChromeSlot[] = [
  'status-bar',
  'chrome-top',
  'taskbar',
  'chrome-bottom',
  'system-tray',
  'chrome-side',
];

const SLOT_ORDER: ShellChromeSlot[] = [
  'status-bar',
  'chrome-top',
  'taskbar',
  'chrome-bottom',
  'system-tray',
  'chrome-side',
];

class ShellLayout {
  private slots = new Map<ShellChromeSlot, HTMLDivElement>();

  create(): void {
    for (const slot of ALL_SLOTS) {
      const el = document.createElement('div');
      el.className = `shell-slot shell-slot-${slot}`;
      el.dataset.shellSlot = slot;
      el.style.display = 'none';
      this.slots.set(slot, el);
    }
  }

  getSlot(slot: ShellChromeSlot): HTMLDivElement | null {
    return this.slots.get(slot) ?? null;
  }

  /** 依固定順序將所有插槽掛載至 shell root */
  appendAllSlotsTo(parent: HTMLElement): void {
    for (const slot of SLOT_ORDER) {
      const el = this.slots.get(slot);
      if (el) parent.appendChild(el);
    }
  }

  /** 依固定順序將插槽掛載至 shell root（在 wallpaper 前/後由呼叫端決定插入點） */
  appendSlotsBefore(parent: HTMLElement, before: Node | null): void {
    for (const slot of SLOT_ORDER) {
      const el = this.slots.get(slot);
      if (el) parent.insertBefore(el, before);
    }
  }

  setSlotVisible(slot: ShellChromeSlot, visible: boolean): void {
    const el = this.slots.get(slot);
    if (el) {
      el.style.display = visible ? '' : 'none';
    }
  }

  applyWindowInsets(windowLayer: HTMLElement, insets?: ShellLayoutInsets): void {
    const top = insets?.top ?? 0;
    const bottom = insets?.bottom ?? 0;
    const left = insets?.left ?? 0;
    const right = insets?.right ?? 0;
    windowLayer.style.top = top > 0 ? `${top}px` : '';
    windowLayer.style.bottom = bottom > 0 ? `${bottom}px` : '';
    windowLayer.style.left = left > 0 ? `${left}px` : '';
    windowLayer.style.right = right > 0 ? `${right}px` : '';
  }

  resetWindowInsets(windowLayer: HTMLElement): void {
    windowLayer.style.removeProperty('top');
    windowLayer.style.removeProperty('bottom');
    windowLayer.style.removeProperty('left');
    windowLayer.style.removeProperty('right');
  }

  hideAllSlots(): void {
    for (const slot of ALL_SLOTS) {
      this.setSlotVisible(slot, false);
    }
  }
}

export { ShellLayout, ALL_SLOTS, SLOT_ORDER };
