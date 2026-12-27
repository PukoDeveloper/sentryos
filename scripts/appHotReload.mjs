import { relative, resolve, sep } from 'node:path';

export function appHotReloadPlugin() {
  let publicRoot;
  return {
    name: 'sentryos-app-hot-reload',
    apply: 'serve',
    configResolved(config) {
      publicRoot = resolve(config.publicDir);
    },
    hotUpdate({ file, server, type }) {
      if (this.environment.name !== 'client' || type !== 'update') return;
      const path = relative(publicRoot, file);
      if (!path || path.startsWith('..' + sep) || path === '..' || !/\.(js|lua|s|asm)$/i.test(path)) return;
      server.ws.send('sentryos:app-changed', { path: `/${path.split(sep).join('/')}` });
    },
  };
}
