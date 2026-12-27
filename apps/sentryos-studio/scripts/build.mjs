import { mkdir, copyFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
await mkdir(resolve(root, 'dist'), { recursive: true });
for (const name of ['manifest.json', 'project.js', 'editor.js', 'console.js']) {
  await copyFile(resolve(root, 'src', name), resolve(root, 'dist', name));
}
console.log('SentryOS Studio bundle: ' + resolve(root, 'dist'));
