import trust from 'virtual:sentryos-core-trust';
import type { RegisteredApplication } from './ApplicationCatalog';

async function sha256(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes).buffer);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

function isExpectedResponse(response: Response, path: string): boolean {
  return !response.redirected && response.url === new URL(path, location.origin).href;
}

export async function verifyCoreManifest(path: string, response: Response, bytes: Uint8Array): Promise<boolean> {
  const expected = trust.manifests[path];
  if (!expected || !isExpectedResponse(response, path)) return false;
  try {
    return await sha256(bytes) === expected;
  } catch (error) {
    console.warn(`[CoreTrust] Cannot verify manifest ${path}:`, error);
    return false;
  }
}

export async function verifyCoreApplication(app: RegisteredApplication, manifestPath: string): Promise<void> {
  const entry = app.manifestId ? trust.applications[app.manifestId] : undefined;
  if (!entry || entry.manifestPath !== manifestPath || app.mainPath !== entry.mainPath
      || (app.engine && app.engine !== 'quickjs') || app.entryFormat === 'binary') return;
  try {
    const response = await fetch(entry.mainPath, { cache: 'no-store', redirect: 'error' });
    if (!response.ok || !isExpectedResponse(response, entry.mainPath)) throw new Error('Unexpected core source response');
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (await sha256(bytes) !== entry.digest) throw new Error('Core source integrity mismatch');
    app.verifiedCoreSource = new TextDecoder().decode(bytes);
  } catch (error) {
    console.warn(`[CoreTrust] Cannot verify ${app.manifestId}:`, error);
  }
}
