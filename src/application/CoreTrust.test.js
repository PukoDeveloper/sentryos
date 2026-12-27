import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifyCoreApplication, verifyCoreManifest } from './CoreTrust';

const manifestPath = '/apps/system/manifest.json';
const sourcePath = '/apps/system/settings.js';
const origin = 'https://sentryos.test';
const read = path => readFileSync(resolve('public', '.' + path));
const response = (bytes, path = sourcePath) => {
  const result = new Response(bytes);
  Object.defineProperty(result, 'url', { value: origin + path });
  return result;
};

describe('core application verification', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('accepts only the built-in manifest and exact verified source', async () => {
    vi.stubGlobal('location', { origin });
    const manifestBytes = new Uint8Array(read(manifestPath));
    expect(await verifyCoreManifest(manifestPath, response(manifestBytes, manifestPath), manifestBytes)).toBe(true);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response(read(sourcePath))));
    const app = { manifestId: 'settings-app', mainPath: sourcePath };
    await verifyCoreApplication(app, manifestPath);
    expect(app.verifiedCoreSource).toBe(new TextDecoder().decode(read(sourcePath)));
  });

  it('does not trust altered manifests, sources, or paths', async () => {
    vi.stubGlobal('location', { origin });
    const altered = new TextEncoder().encode('{}');
    expect(await verifyCoreManifest(manifestPath, response(altered, manifestPath), altered)).toBe(false);
    expect(await verifyCoreManifest('/other/manifest.json', response(altered, manifestPath), altered)).toBe(false);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response('changed')));
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const app = { manifestId: 'settings-app', mainPath: sourcePath };
      await verifyCoreApplication(app, manifestPath);
      expect(app.verifiedCoreSource).toBeUndefined();
    } finally {
      log.mockRestore();
    }
  });
});
