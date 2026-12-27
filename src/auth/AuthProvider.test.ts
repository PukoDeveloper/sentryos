import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from './AuthProvider';
import type { NetworkAdapter } from '../network/NetworkAdapter';

describe('AuthProvider', () => {
  const setVariable = vi.fn<(key: string, value: string) => void>();
  const addAllowlistEntry = vi.fn<NetworkAdapter['addAllowlistEntry']>();
  const request = vi.fn<NetworkAdapter['request']>();

  beforeEach(() => {
    setVariable.mockReset();
    addAllowlistEntry.mockReset().mockReturnValue({ success: true });
    request.mockReset();
    vi.stubGlobal('fetch', vi.fn());
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function createProvider(): AuthProvider {
    return new AuthProvider(
      { setVariable },
      { addAllowlistEntry, request },
    );
  }

  it('fails closed when auth configuration is missing', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response('', { status: 404 }));
    const provider = createProvider();

    await provider.loadConfig();

    expect(provider.isConfigured).toBe(false);
    await expect(provider.authenticate('any-user', '0000')).resolves.toEqual({
      success: false,
      error: 'ConfigError',
    });
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects insecure endpoints instead of falling back to local authentication', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      AUTH_ENDPOINT: 'http://auth.example.test/login',
    }), { status: 200 }));
    const provider = createProvider();

    await provider.loadConfig();

    expect(provider.isConfigured).toBe(false);
    await expect(provider.authenticate('user', '0000')).resolves.toMatchObject({
      success: false,
      error: 'ConfigError',
    });
    expect(request).not.toHaveBeenCalled();
  });

  it('accepts only the same-origin loopback development endpoint in development', async () => {
    vi.stubEnv('DEV', true);
    vi.stubGlobal('window', { location: { origin: 'http://127.0.0.1:5173' } });
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      AUTH_ENDPOINT: 'http://127.0.0.1:5173/__sentryos_dev_auth',
    })));
    const provider = createProvider();
    await provider.loadConfig();
    expect(provider.isConfigured).toBe(true);

    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      AUTH_ENDPOINT: 'http://127.0.0.1:5174/__sentryos_dev_auth',
    })));
    await provider.loadConfig();
    expect(provider.isConfigured).toBe(false);
  });

  it('rejects the local development endpoint in production', async () => {
    vi.stubEnv('DEV', false);
    vi.stubGlobal('window', { location: { origin: 'http://127.0.0.1:5173' } });
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      AUTH_ENDPOINT: 'http://127.0.0.1:5173/__sentryos_dev_auth',
    })));
    const provider = createProvider();
    await provider.loadConfig();
    expect(provider.isConfigured).toBe(false);
  });

  it('uses a configured HTTPS endpoint and accepts only a non-empty user key', async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({
      AUTH_ENDPOINT: 'https://auth.example.test/login',
    }), { status: 200 }));
    request.mockResolvedValue({
      success: true,
      data: {
        status: 200,
        statusText: 'OK',
        headers: {},
        body: JSON.stringify({ userkey: 'session-key' }),
      },
    });
    const provider = createProvider();

    await provider.loadConfig();
    const result = await provider.authenticate('user', 'secret');

    expect(provider.isConfigured).toBe(true);
    expect(setVariable).toHaveBeenCalledWith('AUTH_ENDPOINT', 'https://auth.example.test/login');
    expect(addAllowlistEntry).toHaveBeenCalledWith('auth.example.test', expect.any(String));
    expect(request).toHaveBeenCalledWith('system', expect.objectContaining({
      url: 'https://auth.example.test/login',
      method: 'POST',
      body: JSON.stringify({ username: 'user', password: 'secret' }),
    }));
    expect(result).toEqual({
      success: true,
      data: { username: 'user', userKey: 'session-key' },
    });
  });
});
