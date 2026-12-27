import type { Kernel } from '../kernel/Kernel';

export function registerTextApi(kernel: Kernel): void {
  kernel.resolve('runtimeRegistry').registerApi('textApi', () => ({
    upper: (value: string) => {
      if (typeof value !== 'string') throw new TypeError('upper requires a string');
      return value.toUpperCase();
    },
    lower: (value: string) => {
      if (typeof value !== 'string') throw new TypeError('lower requires a string');
      return value.toLowerCase();
    },
  }), [], 'text');
}
