import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { createProject, createStoredProject, exportProject, listProjects, readProject, upgradeProject, validateProject } from '../src/project.js';

afterEach(() => { delete globalThis.OS; delete globalThis.UI; delete globalThis.onDialogResult; });

test('editor and CLI share projects without silently overwriting', () => {
  const files = new Map();
  globalThis.OS = { storage: {
    writeFile(path, data, options) {
      if (files.has(path) && !options.overwrite) return { success: false, error: 'AlreadyExists' };
      files.set(path, structuredClone(data));
      return { success: true };
    },
    readFile(path) {
      return files.has(path) ? { success: true, data: { data: structuredClone(files.get(path)) } } : { success: false, error: 'NotFound' };
    },
    listFiles(prefix) {
      return { success: true, data: [...files.keys()].filter(path => path.startsWith(prefix)).map(path => ({ key: path.slice(5) })) };
    },
  } };
  assert.equal(createStoredProject('my-app').id, 'my-app');
  assert.deepEqual(listProjects(), ['my-app']);
  assert.equal(readProject('my-app').id, 'my-app');
  assert.throws(() => createStoredProject('my-app'), /AlreadyExists/);
  assert.throws(() => readProject('../escape'), /專案 ID/);
  const project = createProject('legacy');
  const legacy = { format: project.format, version: 1, id: project.id,
    manifestText: project.files['manifest.json'], source: project.files['main.js'] };
  files.set('user:sentryos-studio/projects/legacy.json', structuredClone(legacy));
  assert.equal(readProject('legacy').files['main.js'], legacy.source);
  assert.deepEqual(files.get('user:sentryos-studio/projects/legacy.json'), legacy);
  globalThis.OS.storage.writeFile = () => ({ success: false, error: 'CapacityExceeded' });
  assert.throws(() => createStoredProject('another-app'), /CapacityExceeded/);
});

test('rejects invalid manifest and preserves source when exporting', () => {
  const project = createProject('my-app');
  assert.deepEqual(validateProject(project), []);
  assert.equal(JSON.parse(exportProject(project)).files['main.js'], project.files['main.js']);
  project.files['manifest.json'] = '{';
  assert.match(validateProject(project)[0], /JSON/);
  assert.throws(() => exportProject(project), /JSON/);
  project.files['manifest.json'] = JSON.stringify({ name: 'x', apps: [{ id: 'x', name: 'x', main: '../escape' }] });
  assert.match(validateProject(project).join(), /入口/);
  project.files['manifest.json'] = JSON.stringify({ name: 'x', apps: [{ id: 'x', name: 'x', main: 'src/entry.js' }] });
  project.files['src/entry.js'] = 'print(1);';
  assert.match(validateProject(project).join(), /main\.js/);
  project.files['manifest.json'] = JSON.stringify({ name: 'x', apps: [{ id: 'x', name: 'x', main: 'main.js', optionalPermissions: ['file.*'] }] });
  assert.match(validateProject(project).join(), /optionalPermissions/);
});

test('host CLI exports an installable package without overwriting existing directories', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'sentryos-studio-test-'));
  try {
    const cli = fileURLToPath(new URL('../bin/cli.mjs', import.meta.url));
    const projectFile = join(temp, 'project.json');
    const output = join(temp, 'app');
    execFileSync(process.execPath, [cli, 'init', 'my-app', projectFile]);
    execFileSync(process.execPath, [cli, 'check', projectFile]);
    const multiFile = JSON.parse(await readFile(projectFile, 'utf8'));
    multiFile.version = 3;
    multiFile.directories = ['empty/nested', 'assets'];
    multiFile.files['src/module.js'] = 'export const value = 42;';
    await writeFile(projectFile, JSON.stringify(multiFile));
    execFileSync(process.execPath, [cli, 'unpack', projectFile, output]);
    assert.equal(JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8')).apps[0].main, 'main.js');
    assert.match(await readFile(join(output, 'main.js'), 'utf8'), /Hello SentryOS/);
    assert.equal(await readFile(join(output, 'src', 'module.js'), 'utf8'), 'export const value = 42;');
    assert.equal((await stat(join(output, 'empty', 'nested'))).isDirectory(), true);
    assert.equal((await stat(join(output, 'assets'))).isDirectory(), true);
    assert.notEqual(spawnSync(process.execPath, [cli, 'unpack', projectFile, output]).status, 0);
    const broken = createProject('broken');
    broken.files['manifest.json'] = '{}';
    await writeFile(projectFile, JSON.stringify(broken));
    assert.notEqual(spawnSync(process.execPath, [cli, 'unpack', projectFile, join(temp, 'bad')]).status, 0);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test('validates explicit directories without changing older projects', () => {
  const project = createProject('my-app');
  const upgraded = { ...project, version: 3, directories: ['empty/nested', 'src'] };
  assert.deepEqual(validateProject(upgraded), []);
  assert.equal(project.version, 2);
  assert.deepEqual(JSON.parse(exportProject(upgraded)).directories, ['empty/nested', 'src']);
  for (const directories of [undefined, ['../escape'], ['src', 'SRC'], ['main.js/child'], ['manifest.json']]) {
    assert.notDeepEqual(validateProject({ ...upgraded, directories }), []);
  }
});

test('editor persists empty directories and prevents deleting nonempty ones', async () => {
  const files = new Map();
  const controls = new Map();
  let status = '';
  globalThis.OS = {
    env: { loadLibrary: () => ({ success: true }) },
    ui: { native() {} },
    storage: {
      writeFile(path, data) { files.set(path, structuredClone(data)); return { success: true }; },
      readFile(path) { return { success: true, data: { data: structuredClone(files.get(path)) } }; },
    },
  };
  globalThis.UI = {
    useNativeComponents() {},
    createApp(options) {
      const app = { rerender: () => { controls.clear(); options.render({}, app); }, patch() {} };
      app.rerender();
      return app;
    },
    button(_label, options) { controls.set(options.id, options); },
    input(options) { controls.set(options.id, options); },
    textarea(options) { controls.set(options.id, options); },
    text(value, _options, id) { if (id === 'studio-status') status = value; },
    row() {}, column() {},
  };
  await import('../src/editor.js?directory-test');
  controls.get('studio-id').onChange('folder-app');
  controls.get('studio-create').onClick();
  controls.get('studio-new-path').onChange('empty/nested');
  controls.get('studio-add-directory').onClick();
  controls.get('studio-save').onClick();
  const stored = files.get('user:sentryos-studio/projects/folder-app.json');
  assert.equal(stored.version, 3);
  assert.deepEqual(stored.directories, ['empty/nested']);
  controls.get('studio-new-path').onChange('empty/nested/sub');
  controls.get('studio-add-directory').onClick();
  controls.get('studio-new-path').onChange('empty/nested/file.js');
  controls.get('studio-add-file').onClick();
  controls.get('studio-editor').onChange('keep this content');
  controls.get('studio-directory-empty/nested').onClick();
  assert.match(status, /不是空的/);
  controls.get('studio-new-path').onChange('main.js');
  controls.get('studio-rename-directory-empty/nested').onClick();
  assert.match(status, /衝突/);
  assert.ok(controls.has('studio-file-empty/nested/file.js'));
  controls.get('studio-new-path').onChange('renamed');
  controls.get('studio-rename-directory-empty/nested').onClick();
  assert.ok(controls.has('studio-file-renamed/file.js'));
  assert.equal(controls.get('studio-editor').value, 'keep this content');
  controls.get('studio-save').onClick();
  assert.deepEqual(files.get('user:sentryos-studio/projects/folder-app.json').directories, ['renamed', 'renamed/sub']);
  controls.get('studio-new-path').onChange('RENAMED');
  controls.get('studio-rename-directory-renamed').onClick();
  assert.ok(controls.has('studio-file-RENAMED/file.js'));
  controls.get('studio-delete-file').onClick();
  controls.get('studio-directory-RENAMED/sub').onClick();
  controls.get('studio-directory-RENAMED').onClick();
  controls.get('studio-save').onClick();
  assert.deepEqual(files.get('user:sentryos-studio/projects/folder-app.json').directories, []);
  const legacy = { ...createProject('folder-app'), directories: { custom: 'preserve' } };
  files.set('user:sentryos-studio/projects/folder-app.json', legacy);
  controls.get('studio-discard').onClick();
  controls.get('studio-new-path').onChange('new-folder');
  controls.get('studio-add-directory').onClick();
  assert.match(status, /未識別/);
  assert.deepEqual(files.get('user:sentryos-studio/projects/folder-app.json'), legacy);
  const ambiguous = { ...createProject('folder-app'), version: 3, directories: ['foo'] };
  ambiguous.files['Foo/file.js'] = 'untouched';
  files.set('user:sentryos-studio/projects/folder-app.json', structuredClone(ambiguous));
  controls.get('studio-discard').onClick();
  controls.get('studio-new-path').onChange('renamed');
  controls.get('studio-rename-directory-foo').onClick();
  assert.match(status, /大小寫不一致/);
  assert.deepEqual(files.get('user:sentryos-studio/projects/folder-app.json'), ambiguous);
});

test('upgrades old projects and validates multi-file paths', () => {
  const original = createProject('my-app');
  const legacy = { format: original.format, version: 1, id: original.id,
    manifestText: original.files['manifest.json'], source: original.files['main.js'] };
  const upgraded = upgradeProject(legacy);
  assert.equal(upgraded.version, 2);
  assert.equal(upgraded.files['main.js'], legacy.source);
  assert.equal(legacy.version, 1);
  assert.deepEqual(validateProject(legacy), []);
  upgraded.files['src/module.js'] = 'export const x = 1;';
  assert.deepEqual(validateProject(upgraded), []);
  upgraded.files['../escape.js'] = '';
  assert.match(validateProject(upgraded).join(), /路徑/);
  delete upgraded.files['../escape.js'];
  upgraded.files['src'] = '';
  assert.match(validateProject(upgraded).join(), /衝突/);
  delete upgraded.files.src;
  upgraded.files['SRC/module.js'] = '';
  assert.match(validateProject(upgraded).join(), /衝突/);
  delete upgraded.files['SRC/module.js'];
  upgraded.files['CON.txt'] = '';
  assert.match(validateProject(upgraded).join(), /路徑/);
});

test('editor refuses to inspect, install, uninstall or share a project changed by another process', async () => {
  const files = new Map();
  const controls = new Map();
  const calls = [];
  let status = '';
  globalThis.OS = {
    env: { loadLibrary: () => ({ success: true }) },
    ui: { native() {}, sentryWorkbench() { calls.push('share'); } },
    storage: {
      writeFile(path, data) { files.set(path, structuredClone(data)); return { success: true }; },
      readFile(path) { return { success: true, data: { data: structuredClone(files.get(path)) } }; },
    },
    system: {
      inspectLocalApplication() { calls.push('inspect'); return { success: true, data: { app: { id: 'my-app' } } }; },
      requestLocalInstall() { calls.push('install'); return { success: true, data: { requestId: 'install' } }; },
      requestLocalUninstall() { calls.push('uninstall'); return { success: true, data: { requestId: 'uninstall' } }; },
    },
  };
  globalThis.UI = {
    useNativeComponents() {},
    createApp(options) {
      const app = { rerender: () => options.render({}, app), patch() {} };
      app.rerender();
      return app;
    },
    button(_label, options) { controls.set(options.id, options); },
    input(options) { controls.set(options.id, options); },
    text(value, _options, id) { if (id === 'studio-status') status = value; },
    row() {}, column() {}, textarea() {},
  };
  await import('../src/editor.js?conflict-test');
  controls.get('studio-id').onChange('my-app');
  controls.get('studio-create').onClick();
  const stored = files.get('user:sentryos-studio/projects/my-app.json');
  stored.files['main.js'] = 'changed elsewhere';
  for (const action of ['studio-check', 'studio-install', 'studio-uninstall', 'studio-share-workbench']) {
    controls.get(action).onClick();
    assert.match(status, /其他程序修改/);
  }
  assert.deepEqual(calls, []);
});

test('workspace search limits results and rejects results after edits', async () => {
  const files = new Map();
  const controls = new Map();
  let status = '';
  globalThis.OS = {
    env: { loadLibrary: () => ({ success: true }) },
    ui: { native() {} },
    storage: {
      writeFile(path, data) { files.set(path, structuredClone(data)); return { success: true }; },
      readFile(path) { return { success: true, data: { data: structuredClone(files.get(path)) } }; },
    },
  };
  globalThis.UI = {
    useNativeComponents() {},
    createApp(options) {
      const app = { rerender: () => { controls.clear(); options.render({}, app); }, patch() {} };
      app.rerender();
      return app;
    },
    button(_label, options) { controls.set(options.id, options); },
    input(options) { controls.set(options.id, options); },
    textarea(options) { controls.set(options.id, options); },
    text(value, _options, id) { if (id === 'studio-status') status = value; },
    row() {}, column() {},
  };
  await import('../src/editor.js?search-test');
  controls.get('studio-id').onChange('search-app');
  controls.get('studio-create').onClick();
  controls.get('studio-editor').onChange(Array(101).fill('needle').join('\n'));
  controls.get('studio-search-query').onChange('needle');
  controls.get('studio-search').onClick();
  assert.match(status, /僅顯示前 100 行/);
  assert.equal([...controls.keys()].filter(id => id.startsWith('studio-search-result-')).length, 100);
  controls.get('studio-search-result-99').onClick();
  assert.match(status, /第 100 行/);
  controls.get('studio-editor').onChange('changed');
  controls.get('studio-search-result-0').onClick();
  assert.match(status, /搜尋結果已過期/);
});
