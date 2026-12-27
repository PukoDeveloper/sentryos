import type { Kernel } from '../kernel/Kernel';

type StartUnit = 'year' | 'month' | 'day' | 'hour' | 'minute';
type AddUnit = 'ms' | 'seconds' | 'minutes' | 'hours' | 'days' | 'months' | 'years';

function validDate(value: unknown): Date | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function registerDateApi(kernel: Kernel): void {
  kernel.resolve('runtimeRegistry').registerApi('dateApi', () => ({
    now: () => Date.now(),
    parseISO: (value: unknown) => {
      if (typeof value !== 'string') return { success: false, error: 'InvalidDate' };
      const time = Date.parse(value);
      return Number.isNaN(time) ? { success: false, error: 'InvalidDate' } : { success: true, data: time };
    },
    parts: (value: unknown) => {
      const date = validDate(value);
      if (!date) return { success: false, error: 'InvalidDate' };
      return { success: true, data: {
        year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(),
        hour: date.getHours(), minute: date.getMinutes(), second: date.getSeconds(),
        millisecond: date.getMilliseconds(), weekday: date.getDay(),
      } };
    },
    startOf: (value: unknown, unit: StartUnit) => {
      const date = validDate(value);
      if (!date) return { success: false, error: 'InvalidDate' };
      switch (unit) {
        case 'year': date.setMonth(0); date.setDate(1); date.setHours(0, 0, 0, 0); break;
        case 'month': date.setDate(1); date.setHours(0, 0, 0, 0); break;
        case 'day': date.setHours(0, 0, 0, 0); break;
        case 'hour': date.setMinutes(0, 0, 0); break;
        case 'minute': date.setSeconds(0, 0); break;
        default: return { success: false, error: 'InvalidUnit' };
      }
      return { success: true, data: date.getTime() };
    },
    add: (value: unknown, amount: unknown, unit: AddUnit) => {
      const date = validDate(value);
      if (!date) return { success: false, error: 'InvalidDate' };
      if (typeof amount !== 'number' || !Number.isFinite(amount)) return { success: false, error: 'InvalidAmount' };
      switch (unit) {
        case 'ms': date.setMilliseconds(date.getMilliseconds() + amount); break;
        case 'seconds': date.setSeconds(date.getSeconds() + amount); break;
        case 'minutes': date.setMinutes(date.getMinutes() + amount); break;
        case 'hours': date.setHours(date.getHours() + amount); break;
        case 'days': date.setDate(date.getDate() + amount); break;
        case 'months': date.setMonth(date.getMonth() + amount); break;
        case 'years': date.setFullYear(date.getFullYear() + amount); break;
        default: return { success: false, error: 'InvalidUnit' };
      }
      const result = date.getTime();
      return Number.isNaN(result) ? { success: false, error: 'InvalidDate' } : { success: true, data: result };
    },
  }), [], 'date');
}
