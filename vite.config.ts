import { defineConfig } from "vite";
import { devAuth } from "./scripts/devAuth.mjs";
import { coreTrustPlugin } from "./scripts/coreTrust.mjs";
import { appHotReloadPlugin } from "./scripts/appHotReload.mjs";

const workbenchHostHeaders = process.env.SENTRYOS_WORKBENCH_HOST === '1'
  ? { 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Frame-Options': 'DENY' }
  : undefined;

export default defineConfig({
  plugins: [devAuth(), coreTrustPlugin(), appHotReloadPlugin()],
  server: {
    host: '127.0.0.1',
    headers: workbenchHostHeaders,
  },
  preview: { headers: workbenchHostHeaders },
  optimizeDeps: {
    exclude: ['quickjs-emscripten']
  }
})