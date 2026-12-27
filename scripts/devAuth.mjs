import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const endpointPath = '/__sentryos_dev_auth';
const maxBodyBytes = 4096;
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const loopbackAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function respond(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(JSON.stringify(body));
}

export function devAuth() {
  return {
    name: 'sentryos-dev-auth',
    apply: 'serve',
    configureServer(server) {
      if (server.config.publicDir && existsSync(resolve(server.config.publicDir, 'auth.config.json'))) return;

      const password = randomBytes(18).toString('base64url');
      server.httpServer?.once('listening', () => {
        server.config.logger.info(
          `\n[SentryOS 開發登入] 使用者：developer  臨時密碼：${password}\n` +
          '[SentryOS 開發登入] 僅供本機測試，密碼會在伺服器重新啟動後變更。',
        );
      });

      server.middlewares.use((req, res, next) => {
        const path = req.url?.split('?')[0];
        if (path !== '/auth.config.json' && path !== endpointPath) return next();

        const host = req.headers.host;
        let origin;
        try {
          origin = new URL(`http://${host}`);
        } catch {
          return respond(res, 403, { error: 'Forbidden' });
        }
        if (!loopbackAddresses.has(req.socket.remoteAddress) ||
            !loopbackHosts.has(origin.hostname) || origin.username || origin.password ||
            (req.headers.origin && req.headers.origin !== origin.origin)) {
          return respond(res, 403, { error: 'Forbidden' });
        }

        if (path === '/auth.config.json') {
          if (req.method !== 'GET') return respond(res, 405, { error: 'MethodNotAllowed' });
          return respond(res, 200, { AUTH_ENDPOINT: `${origin.origin}${endpointPath}` });
        }
        if (req.method !== 'POST') return respond(res, 405, { error: 'MethodNotAllowed' });
        if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
          return respond(res, 415, { error: 'UnsupportedMediaType' });
        }

        let bytes = 0;
        const chunks = [];
        req.on('data', chunk => {
          bytes += chunk.length;
          if (bytes <= maxBodyBytes) chunks.push(chunk);
        });
        req.on('error', error => {
          server.config.logger.error(`[SentryOS 開發登入] 讀取請求失敗：${error.message}`);
          if (!res.headersSent) respond(res, 400, { error: 'InvalidRequest' });
        });
        req.on('end', () => {
          if (bytes > maxBodyBytes) return respond(res, 413, { error: 'RequestTooLarge' });
          let credentials;
          try {
            credentials = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch {
            return respond(res, 400, { error: 'InvalidRequest' });
          }
          const supplied = typeof credentials?.password === 'string'
            ? Buffer.from(credentials.password)
            : Buffer.alloc(0);
          const expected = Buffer.from(password);
          if (credentials?.username !== 'developer' || supplied.length !== expected.length ||
              !timingSafeEqual(supplied, expected)) {
            return respond(res, 401, { error: 'InvalidCredentials' });
          }
          return respond(res, 200, { userkey: `dev_${randomBytes(24).toString('base64url')}` });
        });
      });
    },
  };
}
