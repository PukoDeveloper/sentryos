export function isOptionalPermission(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 200
    && /^[a-z][a-z0-9-]*(?:\.[A-Za-z0-9_-]+)+$/.test(value);
}
