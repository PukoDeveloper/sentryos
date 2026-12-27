import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const packages = {
  '/apps/system/manifest.json': {
    'terminal-app': 'terminal.js',
    'task-manager-app': 'task-manager.js',
    'settings-app': 'settings.js',
    'file-manager-app': 'file-manager.js',
    'file-picker-app': 'file-picker.js',
    'remote-app-manager-app': 'remote-app-manager.js',
  },
  '/apps/stdlib/manifest.json': {
    'stdlib-math': 'math.js',
    'stdlib-string': 'string.js',
    'stdlib-ui': 'ui.js',
    'stdlib-i18n': 'i18n.js',
    'stdlib-datetime': 'datetime.js',
  },
};

function digest(content) {
  return createHash('sha256').update(content).digest('hex');
}

export function coreTrustPlugin() {
  const virtualId = 'virtual:sentryos-core-trust';
  return {
    name: 'sentryos-core-trust',
    resolveId(id) {
      return id === virtualId ? '\0' + virtualId : null;
    },
    load(id) {
      if (id !== '\0' + virtualId) return null;
      const manifests = {};
      const applications = {};
      for (const [manifestPath, entries] of Object.entries(packages)) {
        const manifestFile = resolve('public', '.' + manifestPath);
        this.addWatchFile(manifestFile);
        const bytes = readFileSync(manifestFile);
        const manifest = JSON.parse(bytes.toString('utf8'));
        if (!Array.isArray(manifest.apps)) throw new Error(`Invalid core manifest: ${manifestPath}`);
        manifests[manifestPath] = digest(bytes);
        for (const [appId, main] of Object.entries(entries)) {
          const matches = manifest.apps.filter(app => app.id === appId);
          if (matches.length !== 1 || matches[0].main !== main) {
            throw new Error(`Invalid core entry ${appId} in ${manifestPath}`);
          }
          const mainPath = manifestPath.slice(0, manifestPath.lastIndexOf('/') + 1) + main;
          const mainFile = resolve('public', '.' + mainPath);
          this.addWatchFile(mainFile);
          applications[appId] = { manifestPath, mainPath, digest: digest(readFileSync(mainFile)) };
        }
      }
      return `export default ${JSON.stringify({ manifests, applications })};`;
    },
  };
}
