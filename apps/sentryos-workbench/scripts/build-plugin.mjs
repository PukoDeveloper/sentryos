import { copyFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const output = resolve(root, 'dist-plugin');
await mkdir(output, { recursive: true });
await copyFile(resolve(root, 'plugin', 'workbench.js'), resolve(output, 'workbench.js'));
console.log(`Workbench plugin: ${resolve(output, 'workbench.js')}`);
