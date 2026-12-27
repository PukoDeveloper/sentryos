import { readFileSync } from 'node:fs';
import { defineConfig } from "vite";
import { devAuth } from "./scripts/devAuth.mjs";
import { coreTrustPlugin } from "./scripts/coreTrust.mjs";
import { appHotReloadPlugin } from "./scripts/appHotReload.mjs";

function minimalReleaseAssets() {
  return {
    name: 'sentryos-minimal-release-assets',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'app.json', source: '[]\n' });
      this.emitFile({ type: 'asset', fileName: 'plugins.json', source: '[]\n' });
      this.emitFile({
        type: 'asset',
        fileName: 'default-app-icon.svg',
        source: readFileSync(new URL('./public/default-app-icon.svg', import.meta.url)),
      });
    },
  };
}

const workbenchHostHeaders = process.env.SENTRYOS_WORKBENCH_HOST === '1'
  ? { 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY' }
  : undefined;

export default defineConfig(({ mode }) => {
  const isMinimalRelease = mode === 'minimal-release';

  return {
    plugins: [
      devAuth(),
      coreTrustPlugin(),
      appHotReloadPlugin(),
      ...(isMinimalRelease ? [minimalReleaseAssets()] : []),
    ],
    publicDir: isMinimalRelease ? false : 'public',
    server: {
      host: '127.0.0.1',
      headers: workbenchHostHeaders,
    },
    preview: { headers: workbenchHostHeaders },
    optimizeDeps: {
      exclude: ['quickjs-emscripten']
    },
  };
});