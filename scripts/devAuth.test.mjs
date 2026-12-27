import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, createServer } from 'vite';
import { devAuth } from './devAuth.mjs';

describe('development authentication middleware', () => {
  let server;
  let root;

  afterEach(async () => {
    await server?.close();
    if (root) await rm(root, { recursive: true, force: true });
    server = undefined;
    root = undefined;
  });

  async function start(withConfig = false) {
    root = await mkdtemp(join(tmpdir(), 'sentryos-dev-auth-'));
    if (withConfig) {
      await mkdir(join(root, 'public'));
      await writeFile(join(root, 'public', 'auth.config.json'), '{"AUTH_ENDPOINT":"https://auth.example.test"}');
    }
    const logger = createLogger('silent');
    logger.info = vi.fn();
    server = await createServer({
      root,
      configFile: false,
      customLogger: logger,
      plugins: [devAuth()],
      server: { host: '127.0.0.1', port: 0 },
    });
    await server.listen();
    const address = server.httpServer.address();
    return { base: `http://127.0.0.1:${address.port}`, logger };
  }

  it('authenticates only with the generated password and serves matching local configuration', async () => {
    const { base, logger } = await start();
    const message = logger.info.mock.calls.flat().find(value => typeof value === 'string' && value.includes('臨時密碼：'));
    const password = message?.match(/臨時密碼：([A-Za-z0-9_-]+)/)?.[1];
    expect(password).toBeTruthy();

    const config = await fetch(`${base}/auth.config.json`);
    expect(await config.json()).toEqual({ AUTH_ENDPOINT: `${base}/__sentryos_dev_auth` });
    expect(config.headers.get('cache-control')).toBe('no-store');

    const login = (username, enteredPassword, headers = {}) => fetch(`${base}/__sentryos_dev_auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ username, password: enteredPassword }),
    });
    expect((await login('developer', '0000')).status).toBe(401);
    expect((await login('other', password)).status).toBe(401);
    expect((await login('developer', password, { Origin: 'https://other.example' })).status).toBe(403);
    expect((await login('developer', 'a'.repeat(4096))).status).toBe(413);
    expect((await fetch(`${base}/__sentryos_dev_auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{',
    })).status).toBe(400);
    const response = await login('developer', password);
    expect(response.status).toBe(200);
    expect((await response.json()).userkey).toMatch(/^dev_[A-Za-z0-9_-]+$/);
  });

  it('preserves an explicitly configured authentication endpoint', async () => {
    const { base, logger } = await start(true);
    const response = await fetch(`${base}/auth.config.json`);
    expect(await response.json()).toEqual({ AUTH_ENDPOINT: 'https://auth.example.test' });
    expect(logger.info).not.toHaveBeenCalledWith(expect.stringContaining('臨時密碼：'));
    expect((await fetch(`${base}/__sentryos_dev_auth`, { method: 'POST' })).status).toBe(404);
  });

  it('loads the authentication middleware from the actual Vite configuration', async () => {
    root = await mkdtemp(join(tmpdir(), 'sentryos-dev-auth-'));
    const configFile = fileURLToPath(new URL('../vite.config.ts', import.meta.url));
    const logger = createLogger('silent');
    logger.info = vi.fn();
    server = await createServer({
      root: resolve(fileURLToPath(new URL('..', import.meta.url))),
      configFile,
      publicDir: root,
      customLogger: logger,
      server: { host: '127.0.0.1', port: 0 },
    });
    await server.listen();
    const { port } = server.httpServer.address();
    const response = await fetch(`http://127.0.0.1:${port}/auth.config.json`);
    expect(await response.json()).toEqual({
      AUTH_ENDPOINT: `http://127.0.0.1:${port}/__sentryos_dev_auth`,
    });
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('臨時密碼：'));
  });
});
