import { describe, expect, it } from 'vitest';
import { parseLocalApplicationPackage } from './LocalApplicationPackage';

function project() {
  return {
    format: 'sentryos-studio-project',
    version: 2,
    id: 'my-app',
    files: {
      'manifest.json': JSON.stringify({
        name: 'Example',
        apps: [{ id: 'my-app', name: 'Example', main: 'main.js', permissions: ['window.create'] }],
      }),
      'main.js': 'print("hello");',
      'src/module.js': 'export const value = 1;',
    } as Record<string, string>,
  };
}

describe('local application package validation', () => {
  it('accepts versioned multi-file and legacy Studio projects without sharing the input files', () => {
    const input = project();
    const result = parseLocalApplicationPackage(input);
    expect(result.success).toBe(true);
    if (!result.success) return;
    input.files['main.js'] = 'changed';
    expect(result.data.files['main.js']).toBe('print("hello");');
    const legacy = {
      format: input.format, version: 1, id: input.id,
      manifestText: input.files['manifest.json'], source: input.files['main.js'],
    };
    expect(parseLocalApplicationPackage(legacy).success).toBe(true);
  });

  it('rejects escaping paths and paths that conflict on Windows', () => {
    const input = project();
    input.files['../escape.js'] = '';
    expect(parseLocalApplicationPackage(input)).toEqual({ success: false, error: 'InvalidFiles' });
    delete input.files['../escape.js'];
    input.files['SRC/module.js'] = '';
    expect(parseLocalApplicationPackage(input)).toEqual({ success: false, error: 'InvalidFiles' });
  });

  it('preserves explicit directories and rejects conflicting or invalid directory paths', () => {
    const input = { ...project(), version: 3, directories: ['empty/nested', 'src'] };
    const parsed = parseLocalApplicationPackage(input);
    expect(parsed.success && parsed.data.directories).toEqual(['empty/nested', 'src']);
    input.directories.push('later');
    expect(parsed.success && parsed.data.directories).toEqual(['empty/nested', 'src']);
    for (const directories of [undefined, ['../bad'], ['src', 'SRC'], ['main.js/child'], ['manifest.json']]) {
      expect(parseLocalApplicationPackage({ ...input, directories })).toEqual({ success: false, error: 'InvalidFiles' });
    }
  });

  it('rejects unsupported engines, automatic starts, and malformed permissions', () => {
    const input = project();
    for (const extra of [{ engine: 'lua' }, { autoStart: true }]) {
      input.files['manifest.json'] = JSON.stringify({
        name: 'Example', apps: [{ id: 'my-app', name: 'Example', main: 'main.js', ...extra }],
      });
      expect(parseLocalApplicationPackage(input)).toEqual({ success: false, error: 'UnsupportedApplication' });
    }
    input.files['manifest.json'] = JSON.stringify({
      name: 'Example', apps: [{ id: 'my-app', name: 'Example', main: 'main.js', permissions: ['window.create', 1] }],
    });
    expect(parseLocalApplicationPackage(input)).toEqual({ success: false, error: 'InvalidManifest' });
  });
});
