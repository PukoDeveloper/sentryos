// ────────────────────────────────────────────────────────────
// AuthProvider — remote endpoint authentication
// ────────────────────────────────────────────────────────────

import type { EnvironmentManager } from '../environment/EnvironmentManager';
import type { NetworkAdapter } from '../network/NetworkAdapter';
import type { Result } from '../kernel/types';

export type AuthError = 'InvalidCredentials' | 'NetworkError' | 'ServerError' | 'ConfigError';
export type AuthSuccessData = { username: string; userKey: string; subject?: string };
export type AuthResult = Result<AuthSuccessData, AuthError>;
type AuthEnvironment = Pick<EnvironmentManager, 'setVariable'>;
type AuthNetworkManager = Pick<NetworkAdapter, 'addAllowlistEntry' | 'request'>;

function isAllowedEndpoint(url: URL): boolean {
  if (url.username || url.password) return false;
  if (url.protocol === 'https:') return true;
  return import.meta.env.DEV &&
    typeof window !== 'undefined' &&
    url.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
    url.origin === window.location.origin &&
    url.pathname === '/__sentryos_dev_auth' &&
    !url.search && !url.hash;
}

/**
 * Handles user authentication.
 *
 * - Authentication requires an HTTPS `AUTH_ENDPOINT`, except for the
 *   same-origin loopback endpoint provided by the development server.
 *   The server must respond with `{ userkey: string }`.
 *
 * Place `auth.config.json` in the `public/` directory (see
 * `auth.config.json.example`). Missing or invalid configuration fails closed.
 */
export class AuthProvider {
  private authEndpoint: string | null = null;
  private readonly envManager: AuthEnvironment;
  private readonly networkManager: AuthNetworkManager;

  constructor(envManager: AuthEnvironment, networkManager: AuthNetworkManager) {
    this.envManager = envManager;
    this.networkManager = networkManager;
  }

  /**
   * Attempt to load `/auth.config.json`.  If the file is present and
   * contains a permitted `AUTH_ENDPOINT`. Missing or invalid configuration
   * leaves authentication unavailable; there is no local fallback.
   */
  async loadConfig(): Promise<void> {
    this.authEndpoint = null;
    try {
      const res = await fetch('/auth.config.json');
      if (!res.ok) {
        console.error(`[Auth] Unable to load auth.config.json (HTTP ${res.status})`);
        return;
      }

      const config: unknown = await res.json();
      if (
        config !== null &&
        typeof config === 'object' &&
        'AUTH_ENDPOINT' in config &&
        typeof (config as Record<string, unknown>).AUTH_ENDPOINT === 'string'
      ) {
        const endpoint = (config as Record<string, string>).AUTH_ENDPOINT.trim();
        if (endpoint) {
          let parsedUrl: URL;
          try {
            parsedUrl = new URL(endpoint);
          } catch {
            console.error('[Auth] AUTH_ENDPOINT is not a valid URL');
            return;
          }
          if (!isAllowedEndpoint(parsedUrl)) {
            console.error('[Auth] AUTH_ENDPOINT must use HTTPS or the same-origin local development endpoint');
            return;
          }
          this.authEndpoint = endpoint;
          this.envManager.setVariable('AUTH_ENDPOINT', endpoint);
          return;
        }
      }
      console.error('[Auth] auth.config.json must contain an HTTPS AUTH_ENDPOINT');
    } catch (error) {
      console.error('[Auth] Failed to load auth.config.json', error);
    }
  }

  /** `true` when a valid remote authentication endpoint is configured. */
  get isConfigured(): boolean {
    return this.authEndpoint !== null;
  }

  get endpoint(): string | null {
    return this.authEndpoint;
  }

  /**
   * Authenticate `username` / `password`.
   * Returns a `Result` — never throws.
   */
  async authenticate(username: string, password: string): Promise<AuthResult> {
    if (this.authEndpoint) {
      return this.remoteAuthenticate(username, password);
    }
    return { success: false, error: 'ConfigError' };
  }

  // ── Private helpers ─────────────────────────────────────────

  private async remoteAuthenticate(username: string, password: string): Promise<AuthResult> {
    const endpoint = this.authEndpoint;
    if (!endpoint) return { success: false, error: 'ConfigError' };

    // Ensure the endpoint hostname is in the network allowlist
    try {
      const host = new URL(endpoint).hostname;
      this.networkManager.addAllowlistEntry(host, 'AUTH_ENDPOINT (auto-added by AuthProvider)');
    } catch {
      return { success: false, error: 'ConfigError' };
    }

    let netResult;
    try {
      netResult = await this.networkManager.request('system', {
        url: endpoint,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
    } catch {
      return { success: false, error: 'NetworkError' };
    }

    if (!netResult.success || !netResult.data) {
      return { success: false, error: 'NetworkError' };
    }

    const { status, body } = netResult.data;

    // Treat any non-2xx response as invalid credentials (no info leakage)
    if (status < 200 || status >= 300) {
      return { success: false, error: 'InvalidCredentials' };
    }

    try {
      const data: unknown = JSON.parse(body);
      if (
        data !== null &&
        typeof data === 'object' &&
        'userkey' in data &&
        typeof (data as Record<string, unknown>).userkey === 'string' &&
        (data as Record<string, string>).userkey.length > 0
      ) {
        const userKey = (data as Record<string, string>).userkey;
        const subject = 'subject' in data && typeof (data as Record<string, unknown>).subject === 'string'
          ? (data as Record<string, string>).subject
          : undefined;
        return { success: true, data: { username, userKey, ...(subject ? { subject } : {}) } };
      }
      return { success: false, error: 'ServerError' };
    } catch {
      return { success: false, error: 'ServerError' };
    }
  }
}
