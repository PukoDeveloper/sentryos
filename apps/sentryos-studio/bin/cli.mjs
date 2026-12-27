#!/usr/bin/env node
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createProject, exportProject, validateProject } from '../src/project.js';

async function main(args) {
  const [command, ...rest] = args;
  if (command === 'init' && rest.length === 2) {
    const project = createProject(rest[0]);
    await writeFile(resolve(rest[1]), JSON.stringify(project, null, 2) + '\n', { flag: 'wx' });
    console.log('Created project ' + project.id);
    return;
  }
  if ((command === 'check' || command === 'unpack') && rest.length === (command === 'check' ? 1 : 2)) {
    const project = JSON.parse(await readFile(resolve(rest[0]), 'utf8'));
    const errors = validateProject(project);
    if (errors.length) throw new Error(errors.join('; '));
    if (command === 'check') {
      console.log('Project format valid; JavaScript and permissions require deployment testing.');
      return;
    }
    const normalized = JSON.parse(exportProject(project));
    const dir = resolve(rest[1]);
    await mkdir(dir);
    for (const path of normalized.directories ?? []) {
      await mkdir(resolve(dir, ...path.split('/')), { recursive: true });
    }
    for (const [path, content] of Object.entries(normalized.files)) {
      const target = resolve(dir, ...path.split('/'));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, { flag: 'wx' });
    }
    console.log('Exported ' + project.id + ' to ' + dir);
    return;
  }
  throw new Error('Usage: sentryos-studio init <id> <project.json> | check <project.json> | unpack <project.json> <new-directory>');
}

main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
