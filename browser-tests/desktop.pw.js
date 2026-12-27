import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { basename, extname, resolve, sep } from 'node:path';
import { createServer } from 'node:http';
import { test, expect } from '@playwright/test';

let server;
let origin;
let password;
let testAppDirectory;
let testAppName;
const appSource = title => `var result = OS.ui.createWindow({title:${JSON.stringify(title)},width:320,height:240}); if (!result.success) throw new Error(result.error);`;

test.beforeAll(async () => {
  if (existsSync(resolve('public', 'auth.config.json'))) {
    throw new Error('Browser tests require the local development authentication endpoint; public/auth.config.json disables it.');
  }
  testAppDirectory = await mkdtemp(resolve('public', 'apps', 'browser-test-'));
  testAppName = basename(testAppDirectory);
  await writeFile(resolve(testAppDirectory, 'main.js'), appSource('Consent Test Window'));
  const ready = await new Promise((resolveReady, reject) => {
    server = spawn(process.execPath, [
      resolve('node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', '0',
    ], { env: { ...process.env, FORCE_COLOR: '0', SENTRYOS_WORKBENCH_HOST: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const timer = setTimeout(() => {
      server.kill();
      reject(new Error('Development server did not become ready'));
    }, 20000);
    const read = chunk => {
      output += chunk.toString();
      const plainOutput = output.replace(/\x1b\[[0-9;]*m/g, '');
      const pass = plainOutput.match(/臨時密碼：([A-Za-z0-9_-]+)/);
      const url = plainOutput.match(/http:\/\/127\.0\.0\.1:\d+\//);
      if (pass && url) {
        clearTimeout(timer);
        resolveReady({ password: pass[1], origin: url[0] });
      }
    };
    server.stdout.on('data', read);
    server.stderr.on('data', read);
    server.once('error', error => { clearTimeout(timer); reject(error); });
    server.once('exit', code => {
      if (!origin) { clearTimeout(timer); reject(new Error(`Development server exited: ${code}`)); }
    });
  });
  origin = ready.origin;
  password = ready.password;
});

test.afterAll(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    await new Promise(resolveExit => {
      server.once('exit', resolveExit);
      server.kill();
    });
  }
  if (testAppDirectory) {
    await unlink(resolve(testAppDirectory, 'main.js'));
    await rmdir(testAppDirectory);
  }
});

async function configureCatalog(page) {
  await page.addInitScript(() => localStorage.setItem('sentryos_username', 'developer'));
  await page.route('**/app.json', route => route.fulfill({ json: ['apps/stdlib', 'apps/system', `apps/${testAppName}`] }));
  await page.route(`**/apps/${testAppName}/manifest.json`, route => route.fulfill({ json: {
    name: 'Browser Tests',
    apps: [{
      id: 'browser-consent', name: 'Consent Test', version: '1', type: 'Window',
      main: 'main.js', autoStart: true, permissions: ['window.create', 'file.read.user'],
    }],
  } }));
}

async function login(page) {
  await page.goto(origin);
  await page.locator('input[type=password]').fill(password);
  await page.getByRole('button', { name: 'Login' }).click();
}

test('workbench host mode blocks framing the SentryOS origin', async ({ page }) => {
  const response = await page.goto(origin);
  expect(response.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(response.headers()['x-frame-options']).toBe('DENY');
  const fallback = await page.request.get(new URL('workbench-navigation-test', origin).href, {
    headers: { Accept: 'text/html' },
  });
  expect(fallback.headers()['content-security-policy']).toContain("frame-ancestors 'none'");

  const child = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>workbench test</title>');
  });
  await new Promise((resolveListen, reject) => {
    child.once('error', reject);
    child.listen(0, '127.0.0.1', resolveListen);
  });
  try {
    const childUrl = `http://127.0.0.1:${child.address().port}/`;
    await page.evaluate(url => {
      const frame = document.createElement('iframe');
      frame.sandbox.add('allow-scripts', 'allow-same-origin');
      frame.src = url;
      document.body.appendChild(frame);
    }, childUrl);
    await expect(page.frameLocator('iframe').locator('title')).toHaveJSProperty('textContent', 'workbench test');
    const frame = page.frames().find(item => item.url() === childUrl);
    expect(frame).toBeDefined();
    await expect(frame.goto(origin)).rejects.toThrow(/ERR_BLOCKED_BY_RESPONSE/);
    expect(page.url()).toBe(origin);
  } finally {
    await new Promise((resolveClose, reject) => child.close(error => error ? reject(error) : resolveClose()));
  }
});

for (const enabled of [false, true]) {
  test(`preview workbench host protection is ${enabled ? 'enabled' : 'opt-in'}`, async ({ request }) => {
    test.skip(!existsSync(resolve('dist', 'index.html')), 'Production bundle must be built before testing preview.');
    const preview = spawn(process.execPath, [
      resolve('node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', '0',
    ], { env: { ...process.env, FORCE_COLOR: '0', SENTRYOS_WORKBENCH_HOST: enabled ? '1' : '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      const url = await new Promise((resolveReady, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(new Error(`Preview did not start: ${output}`)), 15000);
        const read = chunk => {
          output += chunk.toString();
          const match = output.replace(/\x1b\[[0-9;]*m/g, '').match(/http:\/\/127\.0\.0\.1:\d+\//);
          if (match) { clearTimeout(timer); resolveReady(match[0]); }
        };
        preview.stdout.on('data', read);
        preview.stderr.on('data', read);
        preview.once('error', error => { clearTimeout(timer); reject(error); });
        preview.once('exit', code => { clearTimeout(timer); reject(new Error(`Preview exited: ${code}\n${output}`)); });
      });
      const response = await request.get(url);
      expect(response.status()).toBe(200);
      expect(response.headers()['content-security-policy']).toBe(enabled ? "frame-ancestors 'none'" : undefined);
      expect(response.headers()['x-frame-options']).toBe(enabled ? 'DENY' : undefined);
    } finally {
      if (preview.exitCode === null && preview.signalCode === null) {
        await new Promise(resolveExit => { preview.once('exit', resolveExit); preview.kill(); });
      }
    }
  });
}

test('denial blocks automatic start and manual launch permits reconsideration', async ({ page }) => {
  await configureCatalog(page);
  await login(page);
  const review = page.locator('.app-installer-dialog');
  await expect(review).toContainText('Consent Test');
  await review.locator('.app-installer-btn-cancel').click();
  await expect(page.locator('.desktop-taskbar')).toBeVisible();
  await expect(page.getByText('Consent Test Window')).toHaveCount(0);
  await page.locator('.desktop-taskbar-start').click();
  await page.locator('.desktop-start-tab').nth(1).click();
  await page.locator('.desktop-start-search').fill('Consent Test');
  await page.locator('.desktop-start-item').filter({ hasText: 'Consent Test' }).click();
  await expect(review).toContainText('Consent Test');
  await review.locator('.app-installer-btn-confirm').click();
  await expect(page.getByText('Consent Test Window')).toBeVisible();
  await writeFile(resolve(testAppDirectory, 'main.js'), appSource('Reloaded Test Window'));
  await expect(page.getByText('Reloaded Test Window')).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Consent Test Window')).toHaveCount(0);
  await page.reload();
  await page.locator('input[type=password]').fill(password);
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page.getByText('Reloaded Test Window')).toBeVisible();
  await expect(review).toHaveCount(0);
  const coreResult = await page.evaluate(() => window.__sentryosDevReload('settings-app'));
  expect(coreResult).toEqual({ success: false, error: 'UnsupportedApplication' });
  await page.unroute(`**/apps/${testAppName}/manifest.json`);
  await page.route(`**/apps/${testAppName}/manifest.json`, route => route.fulfill({ json: {
    name: 'Browser Tests',
    apps: [{
      id: 'browser-consent', name: 'Consent Test', version: '1', type: 'Window',
      main: 'main.js', autoStart: true, permissions: ['window.create', 'file.read.user', 'process.terminate'],
    }],
  } }));
  const changedResult = await page.evaluate(() => window.__sentryosDevReload('browser-consent'));
  expect(changedResult).toEqual({ success: false, error: 'ManifestChanged' });
  await expect(page.getByText('Reloaded Test Window')).toBeVisible();
});

test('settings supports scrolling, keyboard taskbar focus, and backup on a small screen', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 480 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await configureCatalog(page);
  await login(page);
  await page.locator('.app-installer-dialog .app-installer-btn-cancel').click();
  await page.locator('.desktop-taskbar-start').click();
  await page.locator('.desktop-start-tab').nth(1).click();
  await page.locator('.desktop-start-search').fill('系統設定');
  await page.locator('.desktop-start-item').filter({ hasText: '系統設定' }).click();
  const settings = page.locator('.window-shell').filter({ has: page.locator('.window-title', { hasText: '系統設定' }) });
  await expect(settings).toBeVisible();
  await settings.locator('.window-actions button').nth(1).click();
  await settings.getByText('儲存空間', { exact: false }).first().click();
  const scrollable = settings.locator('.settings-content');
  await scrollable.evaluate(element => { element.scrollTop = element.scrollHeight; });
  expect(await scrollable.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect(await settings.evaluate(root => {
    const content = root.querySelector('.settings-content').getBoundingClientRect();
    const windowContent = root.querySelector('.window-content').getBoundingClientRect();
    return Math.abs(content.bottom - windowContent.bottom);
  })).toBeLessThan(2);
  await expect(settings.getByText('選擇備份並還原')).toBeVisible();

  const taskbarButton = page.locator('.desktop-taskbar-app').first();
  await taskbarButton.focus();
  await expect(taskbarButton).toBeFocused();
  await expect.poll(() => taskbarButton.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return document.elementFromPoint(rect.left + rect.width / 2, rect.top + 2)?.closest('.desktop-taskbar-app') === element;
  })).toBe(true);
  const maximizedWidth = (await settings.boundingBox()).width;
  await page.keyboard.press('Alt+Shift+M');
  await expect.poll(async () => (await settings.boundingBox()).width).toBeLessThan(maximizedWidth);
  await page.keyboard.press('Alt+Shift+M');
  await expect.poll(async () => (await settings.boundingBox()).width).toBeGreaterThanOrEqual(maximizedWidth);

  page.once('dialog', dialog => dialog.accept());
  const downloadPromise = page.waitForEvent('download');
  await settings.getByText('匯出使用者資料').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^sentryos-backup-.*\.json$/);
  const document = JSON.parse(await readFile(await download.path(), 'utf8'));
  expect(document).toMatchObject({ format: 'sentryos-data', version: 1 });
  expect(document.entries.every(entry => entry.tier === 'user')).toBe(true);

  const pickerPromise = page.waitForEvent('filechooser');
  await settings.getByText('選擇備份並還原').click();
  const picker = await pickerPromise;
  await picker.setFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
  await expect(settings.getByText('還原失敗：RestoreFailed')).toBeVisible();

  const validBackup = { format: 'sentryos-data', version: 1, entries: [
    { tier: 'user', key: 'browser-test', owner: 'browser-test', data: 'restored' },
  ] };
  page.once('dialog', dialog => dialog.accept());
  const validPickerPromise = page.waitForEvent('filechooser');
  await settings.getByText('選擇備份並還原').click();
  await (await validPickerPromise).setFiles({
    name: 'valid.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(validBackup)),
  });
  await expect(settings.getByText('還原完成：1 筆資料')).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  const restoredDownload = page.waitForEvent('download');
  await settings.getByText('匯出使用者資料').click();
  const restored = JSON.parse(await readFile(await (await restoredDownload).path(), 'utf8'));
  expect(restored.entries).toContainEqual(validBackup.entries[0]);
});

test('task manager presents permission-review diagnostics', async ({ page }) => {
  await configureCatalog(page);
  await login(page);
  await page.locator('.app-installer-dialog .app-installer-btn-cancel').click();
  await page.locator('.desktop-taskbar-start').click();
  await page.locator('.desktop-start-tab').nth(1).click();
  await page.locator('.desktop-start-search').fill('工作管理員');
  await page.locator('.desktop-start-item').filter({ hasText: '工作管理員' }).click();
  const taskManager = page.locator('.window-shell').filter({ has: page.locator('.window-title', { hasText: '工作管理員' }) });
  await expect(taskManager).toBeVisible();
  await taskManager.getByText('效能', { exact: true }).click();
  await expect(taskManager.getByText('最近診斷')).toBeVisible();
  await expect(taskManager.getByText('權限審查未同意')).toBeVisible();
});

test('desktop launches wait until startup libraries are ready', async ({ page }) => {
  await configureCatalog(page);
  let releasePlugins;
  let pluginsRequested;
  const pendingPlugins = new Promise(resolve => { releasePlugins = resolve; });
  const requested = new Promise(resolve => { pluginsRequested = resolve; });
  await page.route('**/plugins.json', async route => {
    pluginsRequested();
    await pendingPlugins;
    await route.fulfill({ json: [] });
  });
  try {
    await login(page);
    await page.locator('.app-installer-dialog .app-installer-btn-cancel').click();
    await requested;
    await page.locator('.desktop-taskbar-start').click();
    await page.locator('.desktop-start-tab').nth(1).click();
    await page.locator('.desktop-start-search').fill('系統設定');
    await page.locator('.desktop-start-item').filter({ hasText: '系統設定' }).click();
    const settings = page.locator('.window-shell').filter({ has: page.locator('.window-title', { hasText: '系統設定' }) });
    await expect(settings).toHaveCount(0);
    releasePlugins();
    await expect(settings).toBeVisible();
    await expect(page.getByText('應用程式已崩潰')).toHaveCount(0);
  } finally {
    releasePlugins();
  }
});

test('standalone Studio editor and CLI share and export a project', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('sentryos_username', 'developer'));
  await page.route('**/plugins.json', route => route.fulfill({ json: [] }));
  let exportedProject;
  await page.route('**/app.json', route => route.fulfill({ json: [
    'apps/stdlib', 'apps/system', 'apps/sentryos-studio',
  ] }));
  for (const name of ['manifest.json', 'project.js', 'editor.js', 'console.js']) {
    const body = await readFile(resolve('apps', 'sentryos-studio', 'src', name), 'utf8');
    await page.route(`**/apps/sentryos-studio/${name}`, route => route.fulfill({
      body, contentType: name.endsWith('.json') ? 'application/json' : 'text/javascript',
    }));
  }
  await login(page);
  const activeDialog = page.locator('.app-installer-backdrop:not(.is-dismissed) .app-installer-dialog');
  await expect(activeDialog).toContainText('SentryOS Studio');
  await activeDialog.locator('.app-installer-btn-confirm').click();
  await expect(activeDialog).toContainText('SentryOS Studio CLI');
  await activeDialog.locator('.app-installer-btn-confirm').click();
  await expect(page.locator('.desktop-taskbar')).toBeVisible();
  async function launch(name) {
    await page.locator('.desktop-taskbar-start').click();
    await page.locator('.desktop-start-tab').nth(1).click();
    await page.locator('.desktop-start-search').fill(name);
    await page.locator('.desktop-start-item').filter({ has: page.getByText(name, { exact: true }) }).click();
  }
  await launch('SentryOS Studio');
  const editor = page.locator('.window-shell').filter({ has: page.locator('[data-control-id="studio-id"]') });
  await expect(editor).toBeVisible();
  await editor.locator('[data-control-id="studio-workbench"]').click();
  await expect(editor.locator('[data-control-id="studio-status"]')).toContainText('工作台插件尚未啟用');
  await editor.locator('[data-control-id="studio-id"] input').fill('browser-studio');
  await editor.locator('[data-control-id="studio-create"]').click();
  await expect(editor.locator('[data-control-id="studio-status"]')).toContainText('已寫入系統儲存');
  await editor.locator('[data-control-id="studio-close-tab-main.js"]').click();
  await expect(editor.locator('[data-control-id="studio-editor"] textarea')).toHaveAttribute('readonly', '');
  await editor.locator('[data-control-id="studio-source"]').click();
  const source = "import { answer } from './src/renamed.js'; var w = OS.ui.createWindow({title:'Made in Studio'}); OS.ui.initialize(w.data, [OS.ui.label('Studio output works ' + answer)]);";
  await editor.locator('[data-control-id="studio-editor"] textarea').fill(source);
  await editor.locator('[data-control-id="studio-new-path"] input').fill('src/nested.js');
  await editor.locator('[data-control-id="studio-add-file"]').click();
  await editor.locator('[data-control-id="studio-editor"] textarea').fill('export const answer = 42;');
  await editor.locator('[data-control-id="studio-search-query"] input').fill('42');
  await editor.locator('[data-control-id="studio-search"]').click();
  await expect(editor.locator('[data-control-id="studio-status"]')).toContainText('找到 1 行');
  await editor.locator('[data-control-id="studio-search-result-0"]').click();
  await expect(editor.locator('[data-control-id="studio-status"]')).toContainText('符合第 1 行');
  await editor.locator('[data-control-id="studio-search-query"] input').fill('99');
  await editor.locator('[data-control-id="studio-search-result-0"]').click();
  await expect(editor.locator('[data-control-id="studio-status"]')).toContainText('搜尋結果已過期');
  await editor.locator('[data-control-id="studio-new-path"] input').fill('src/module.js');
  await editor.locator('[data-control-id="studio-add-file"]').click();
  await editor.locator('[data-control-id="studio-editor"] textarea').fill("import { answer } from './nested.js'; export { answer };");
  await expect(editor.locator('[data-control-id="studio-tabs"]')).toHaveCSS('overflow-x', 'auto');
  await editor.locator('[data-control-id="studio-tab-src/nested.js"]').click();
  await expect(editor.locator('[data-control-id="studio-editor"] textarea')).toHaveValue('export const answer = 42;');
  await editor.locator('[data-control-id="studio-close-tab-src/nested.js"]').click();
  await editor.locator('[data-control-id="studio-file-src/nested.js"]').click();
  await expect(editor.locator('[data-control-id="studio-editor"] textarea')).toHaveValue('export const answer = 42;');
  await editor.locator('[data-control-id="studio-tab-src/module.js"]').click();
  await expect(editor.locator('[data-control-id="studio-editor"] textarea')).toHaveValue("import { answer } from './nested.js'; export { answer };");
  await editor.locator('[data-control-id="studio-new-path"] input').fill('src/renamed.js');
  await editor.locator('[data-control-id="studio-rename-file"]').click();
  await expect(editor.locator('[data-control-id="studio-tab-src/module.js"]')).toHaveCount(0);
  await expect(editor.locator('[data-control-id="studio-tab-src/renamed.js"]')).toBeVisible();
  await expect(editor.locator('[data-control-id="studio-editor"] textarea')).toHaveValue("import { answer } from './nested.js'; export { answer };");
  await editor.locator('[data-control-id="studio-new-path"] input').fill('../escape.js');
  await editor.locator('[data-control-id="studio-add-file"]').click();
  await expect(editor.locator('[data-control-id="studio-status"]')).toContainText('路徑無效');
  await editor.locator('[data-control-id="studio-new-path"] input').fill('src/temporary.js');
  await editor.locator('[data-control-id="studio-add-file"]').click();
  await editor.locator('[data-control-id="studio-delete-file"]').click();
  await expect(editor.locator('[data-control-id="studio-tab-src/temporary.js"]')).toHaveCount(0);
  await editor.locator('[data-control-id="studio-file-src/renamed.js"]').click();
  await editor.locator('[data-control-id="studio-save"]').click();
  await expect(editor.locator('[data-control-id="studio-status"]')).toContainText('已寫入系統儲存');
  await editor.locator('[data-control-id="studio-check"]').click();
  await expect(editor.locator('[data-control-id="studio-status"]')).toContainText('可辨識本機應用程式：browser-studio');
  await editor.locator('[data-control-id="studio-install"]').click();
  await expect(activeDialog).toContainText('browser-studio');
  await expect(activeDialog).toContainText('window.create');
  await activeDialog.locator('.app-installer-btn-confirm').click();
  await expect(editor.locator('[data-control-id="studio-status"]')).toContainText('已安裝');
  await launch('browser-studio');
  await expect(page.getByText('Studio output works 42')).toBeVisible();
  const installed = page.locator('.window-shell').filter({ has: page.locator('.window-title', { hasText: 'Made in Studio' }) });
  await installed.locator('[data-window-action="close"]').click();
  await editor.locator('[data-control-id="studio-file-src/nested.js"]').click();
  await editor.locator('[data-control-id="studio-editor"] textarea').fill('export const answer = 99;');
  await editor.locator('[data-control-id="studio-save"]').click();
  await expect(editor.locator('[data-control-id="studio-status"]')).toContainText('已寫入系統儲存');
  await editor.locator('[data-control-id="studio-export"]').click();
  await expect(editor.locator('[data-control-id="studio-editor"] textarea')).toHaveValue(/Made in Studio/);
  await expect(editor.locator('[data-control-id="studio-editor"] textarea')).toHaveAttribute('readonly', '');
  await launch('SentryOS Studio CLI');
  const cli = page.locator('.window-shell').filter({ has: page.locator('.window-title', { hasText: 'SentryOS Studio CLI' }) });
  const input = cli.locator('.console-input input');
  await input.fill('list');
  await input.press('Enter');
  await expect(cli.locator('.console-output')).toContainText('browser-studio');
  await input.fill('check browser-studio');
  await input.press('Enter');
  await expect(cli.locator('.console-output')).toContainText('專案格式正確');
  await input.fill('export browser-studio');
  await input.press('Enter');
  await expect(cli.locator('.console-output')).toContainText('Made in Studio');
  exportedProject = JSON.parse(await cli.locator('.console-line').last().textContent());
  expect(exportedProject.files['src/nested.js']).toBe('export const answer = 99;');
  expect(exportedProject.files['src/module.js']).toBeUndefined();
  expect(exportedProject.files['src/temporary.js']).toBeUndefined();
  await page.reload();
  await page.locator('input[type=password]').fill(password);
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page.locator('.desktop-taskbar')).toBeVisible();
  await launch('SentryOS Studio');
  const reopened = page.locator('.window-shell').filter({ has: page.locator('[data-control-id="studio-id"]') });
  await reopened.locator('[data-control-id="studio-id"] input').fill('browser-studio');
  await reopened.locator('[data-control-id="studio-open"]').click();
  await expect(reopened.locator('[data-control-id="studio-editor"] textarea')).toHaveValue(source);
  await reopened.locator('[data-control-id="studio-file-src/nested.js"]').click();
  await expect(reopened.locator('[data-control-id="studio-editor"] textarea')).toHaveValue('export const answer = 99;');
  await launch('browser-studio');
  await expect(page.getByText('Studio output works 42')).toBeVisible();
  const restoredApp = page.locator('.window-shell').filter({ has: page.locator('.window-title', { hasText: 'Made in Studio' }) });
  await restoredApp.locator('[data-window-action="close"]').click();
  await reopened.locator('[data-control-id="studio-install"]').click();
  await expect(activeDialog).toContainText('更新本機應用程式');
  await activeDialog.locator('.app-installer-btn-confirm').click();
  await expect(reopened.locator('[data-control-id="studio-status"]')).toContainText('已更新');
  await launch('browser-studio');
  await expect(page.getByText('Studio output works 99')).toBeVisible();
  await page.reload();
  await page.locator('input[type=password]').fill(password);
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page.locator('.desktop-taskbar')).toBeVisible();
  await launch('browser-studio');
  await expect(page.getByText('Studio output works 99')).toBeVisible();
  await restoredApp.locator('[data-window-action="close"]').click();
  await launch('SentryOS Studio');
  await reopened.locator('[data-control-id="studio-id"] input').fill('browser-studio');
  await reopened.locator('[data-control-id="studio-open"]').click();
  await reopened.locator('[data-control-id="studio-uninstall"]').click();
  await expect(activeDialog).toContainText('解除安裝本機應用程式');
  await activeDialog.locator('.app-installer-btn-confirm').click();
  await expect(reopened.locator('[data-control-id="studio-status"]')).toContainText('已解除安裝');
  await page.reload();
  await page.locator('input[type=password]').fill(password);
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page.locator('.desktop-taskbar')).toBeVisible();
  await page.locator('.desktop-taskbar-start').click();
  await page.locator('.desktop-start-tab').nth(1).click();
  await page.locator('.desktop-start-search').fill('browser-studio');
  await expect(page.locator('.desktop-start-item').filter({ has: page.getByText('browser-studio', { exact: true }) })).toHaveCount(0);
  await page.locator('.desktop-taskbar-start').click();
  await launch('SentryOS Studio');
  await reopened.locator('[data-control-id="studio-id"] input').fill('browser-studio');
  await reopened.locator('[data-control-id="studio-open"]').click();
  await reopened.locator('[data-control-id="studio-file-src/nested.js"]').click();
  await expect(reopened.locator('[data-control-id="studio-editor"] textarea')).toHaveValue('export const answer = 99;');
});

test('Studio opens an explicitly configured workbench in its own window', async ({ page }) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 800, height: 480 });
  const root = resolve('apps', 'sentryos-workbench', 'lib', 'frontend');
  test.skip(!existsSync(resolve(root, 'index.html')), 'Build the workbench before running its integration test.');
  const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
  const assets = createServer(async (req, res) => {
    let file;
    try {
      const url = new URL(req.url, 'http://localhost');
      file = resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    } catch { res.writeHead(400).end(); return; }
    if (!file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream' });
      res.end(body);
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Cannot serve workbench asset:', error);
      res.writeHead(404).end();
    }
  });
  await new Promise((resolveListen, reject) => {
    assets.once('error', reject);
    assets.listen(0, '127.0.0.1', resolveListen);
  });
  try {
    const workbenchUrl = `http://127.0.0.1:${assets.address().port}/`;
    const plugin = await readFile(resolve('apps', 'sentryos-workbench', 'plugin', 'workbench.js'), 'utf8');
    await page.addInitScript(() => localStorage.setItem('sentryos_username', 'developer'));
    await page.route('**/plugins.json', route => route.fulfill({ json: ['/plugins/workbench-test.js'] }));
    await page.route('**/plugins/workbench-test.js', route => route.fulfill({ body: plugin, contentType: 'text/javascript' }));
    await page.route('**/workbench.config.json', route => route.fulfill({ json: {
      enabled: true, hostFramingProtectionConfirmed: true, url: workbenchUrl,
    } }));
    await page.route('**/app.json', route => route.fulfill({ json: [
      'apps/stdlib', 'apps/system', 'apps/sentryos-studio',
    ] }));
    for (const name of ['manifest.json', 'project.js', 'editor.js', 'console.js']) {
      const body = await readFile(resolve('apps', 'sentryos-studio', 'src', name), 'utf8');
      await page.route(`**/apps/sentryos-studio/${name}`, route => route.fulfill({
        body, contentType: name.endsWith('.json') ? 'application/json' : 'text/javascript',
      }));
    }
    await login(page);
    const activeDialog = page.locator('.app-installer-backdrop:not(.is-dismissed) .app-installer-dialog');
    await expect(activeDialog).toContainText('SentryOS Studio');
    await activeDialog.locator('.app-installer-btn-confirm').click();
    await expect(activeDialog).toContainText('SentryOS Studio CLI');
    await activeDialog.locator('.app-installer-btn-confirm').click();
    await expect(page.locator('.desktop-taskbar')).toBeVisible();
    const pluginWarning = page.locator('.notification-toast').filter({ hasText: '受信任的主機插件' });
    await pluginWarning.locator('.notification-close').click();
    await page.locator('.desktop-taskbar-start').click();
    await page.locator('.desktop-start-tab').nth(1).click();
    await page.locator('.desktop-start-search').fill('SentryOS Studio');
    await page.locator('.desktop-start-item').filter({ has: page.getByText('SentryOS Studio', { exact: true }) }).click();
    const editor = page.locator('.window-shell').filter({ has: page.locator('[data-control-id="studio-id"]') });
    await editor.locator('[data-control-id="studio-workbench"]').click();
    await expect(editor.locator('[data-control-id="studio-status"]')).toContainText('不會同步此專案');
    const window = page.locator('.window-shell').filter({ has: page.locator('.window-title', { hasText: 'SentryOS Studio Workbench' }) });
    await expect(window.locator('.window-title')).toHaveText('SentryOS Studio Workbench');
    const iframe = window.locator('iframe[title="SentryOS Studio Workbench"]');
    await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-same-origin allow-downloads');
    await iframe.contentFrame().locator('#theia-main-content-panel').waitFor({ timeout: 30000 });
    await iframe.contentFrame().getByText('File', { exact: true }).first().click();
    await iframe.contentFrame().getByText('New Text File', { exact: true }).click();
    await iframe.contentFrame().locator('.monaco-editor').first().click();
    await page.keyboard.type('const embedded = true;');
    await expect(iframe.contentFrame().getByText('const embedded = true;', { exact: false }).first()).toBeVisible();
    const closeButton = window.locator('[data-window-action="close"]');
    const cancelDialog = page.waitForEvent('dialog');
    const cancelClick = closeButton.click();
    const cancelled = await cancelDialog;
    expect(cancelled.message()).toContain('未儲存');
    await cancelled.dismiss();
    await cancelClick;
    await expect(iframe).toBeVisible();
    await expect(iframe.contentFrame().getByText('const embedded = true;', { exact: false }).first()).toBeVisible();
    const acceptDialog = page.waitForEvent('dialog');
    const acceptClick = closeButton.click();
    await (await acceptDialog).accept();
    await acceptClick;
    await expect(iframe).toHaveCount(0);
    await expect(editor).toBeVisible();
    await editor.locator('[data-control-id="studio-id"] input').fill('workbench-project');
    await editor.locator('[data-control-id="studio-create"]').click();
    await editor.locator('[data-control-id="studio-new-path"] input').fill('src/nested.js');
    await editor.locator('[data-control-id="studio-add-file"]').click();
    await editor.locator('[data-control-id="studio-editor"] textarea').fill('export const nested = 42;');
    await editor.locator('[data-control-id="studio-share-workbench"]').click();
    await expect(editor.locator('[data-control-id="studio-status"]')).toContainText('請先儲存');
    await editor.locator('[data-control-id="studio-new-path"] input').fill('src/hash#1%.js');
    await editor.locator('[data-control-id="studio-add-file"]').click();
    await editor.locator('[data-control-id="studio-editor"] textarea').fill('export const special = 7;');
    await editor.locator('[data-control-id="studio-new-path"] input').fill('empty/nested');
    await editor.locator('[data-control-id="studio-add-directory"]').click();
    await editor.locator('[data-control-id="studio-new-path"] input').fill('vacant/nested');
    await editor.locator('[data-control-id="studio-rename-directory-empty/nested"]').click();
    await editor.locator('[data-control-id="studio-save"]').click();
    const rejectShare = page.waitForEvent('dialog');
    const rejectShareClick = editor.locator('[data-control-id="studio-share-workbench"]').click();
    await (await rejectShare).dismiss();
    await rejectShareClick;
    await expect(editor.locator('[data-control-id="studio-status"]')).toContainText('已取消分享');
    await expect(window).toHaveCount(0);
    const shareDialog = page.waitForEvent('dialog');
    const shareClick = editor.locator('[data-control-id="studio-share-workbench"]').click();
    const confirmation = await shareDialog;
    expect(confirmation.message()).toContain('唯讀快照');
    expect(confirmation.message()).toContain(workbenchUrl.slice(0, -1));
    await confirmation.accept();
    await shareClick;
    const projectFrame = window.locator('iframe[title="SentryOS Studio Workbench"]');
    await expect(projectFrame).toBeVisible();
    await expect(window.locator('.window-title')).toHaveText('SentryOS Studio Workbench（唯讀快照）');
    await projectFrame.contentFrame().locator('#theia-main-content-panel').waitFor({ timeout: 30000 });
    await projectFrame.contentFrame().getByText('Yes, I trust the authors', { exact: true }).click({ timeout: 10000 });
    await expect(projectFrame.contentFrame().getByText('main.js', { exact: true }).first()).toBeVisible({ timeout: 30000 });
    await projectFrame.contentFrame().getByText('main.js', { exact: true }).first().dblclick({ timeout: 10000 });
    await expect(projectFrame.contentFrame().getByText('Hello, SentryOS!', { exact: false }).first()).toBeVisible();
    await projectFrame.contentFrame().locator('.monaco-editor').first().click();
    await page.keyboard.type('should-not-be-written');
    await expect(projectFrame.contentFrame().getByText('should-not-be-written', { exact: false })).toHaveCount(0);
    await projectFrame.contentFrame().getByText('src', { exact: true }).click();
    await projectFrame.contentFrame().getByText('nested.js', { exact: true }).dblclick();
    await expect(projectFrame.contentFrame().getByText('export const nested = 42;', { exact: false }).first()).toBeVisible();
    await projectFrame.contentFrame().getByText('hash#1%.js', { exact: true }).dblclick();
    await expect(projectFrame.contentFrame().getByText('export const special = 7;', { exact: false }).first()).toBeVisible();
    await projectFrame.contentFrame().getByText('vacant', { exact: true }).click();
    await expect(projectFrame.contentFrame().getByText('nested', { exact: true })).toBeVisible();
    await window.locator('[data-window-action="minimize"]').click();
    await expect(window).toBeHidden();
    await editor.locator('[data-control-id="studio-editor"] textarea').fill('export const special = 8;');
    await editor.locator('[data-control-id="studio-save"]').click();
    await page.locator('.desktop-taskbar-app[data-app-def-id="sentryos-studio-editor"]').click();
    await page.locator('.desktop-taskbar-group-item').filter({ hasText: 'SentryOS Studio Workbench' }).click();
    await expect(projectFrame.contentFrame().getByText('This read-only snapshot is outdated', { exact: false }).first()).toBeVisible();
    const projectClose = page.waitForEvent('dialog');
    const projectCloseClick = window.locator('[data-window-action="close"]').click();
    await (await projectClose).accept();
    await projectCloseClick;
    await expect(projectFrame).toHaveCount(0);
    await expect(editor.locator('[data-control-id="studio-editor"] textarea')).toHaveValue('export const special = 8;');
    const secondShareDialog = page.waitForEvent('dialog');
    const secondShareClick = editor.locator('[data-control-id="studio-share-workbench"]').click();
    await (await secondShareDialog).accept();
    await secondShareClick;
    await expect(projectFrame.contentFrame().getByText('Do you trust the authors of the files in this folder?')).toBeVisible({ timeout: 30000 });
    await projectFrame.contentFrame().getByText("No, I don't trust the authors", { exact: true }).click();
    const otherTab = await page.context().newPage();
    try {
      await otherTab.goto(origin);
      await otherTab.evaluate(() => {
        const key = 'sentryos:fs:user';
        const entries = JSON.parse(localStorage.getItem(key));
        const project = entries.find(entry => entry.key === 'sentryos-studio/projects/workbench-project.json');
        if (!project) throw new Error('Stored project not found');
        project.data.files['main.js'] = 'changed in another tab';
        localStorage.setItem(key, JSON.stringify(entries));
      });
      await expect(projectFrame.contentFrame().getByText('Another browser tab changed the project', { exact: false }).first()).toBeVisible();
    } finally {
      await otherTab.close();
    }
    const secondCloseDialog = page.waitForEvent('dialog');
    const secondCloseClick = window.locator('[data-window-action="close"]').click();
    await (await secondCloseDialog).accept();
    await secondCloseClick;
  } finally {
    await page.close();
    await new Promise((resolveClose, reject) => assets.close(error => error ? reject(error) : resolveClose()));
  }
});

for (const allow of [false, true]) {
  test(`runtime permission can be ${allow ? 'allowed' : 'denied'} on a small screen`, async ({ page }) => {
    await page.setViewportSize({ width: 280, height: 240 });
    await page.addInitScript(() => localStorage.setItem('sentryos_username', 'developer'));
    await page.route('**/app.json', route => route.fulfill({ json: ['apps/stdlib', 'apps/system', `apps/${testAppName}`] }));
    await page.route(`**/apps/${testAppName}/manifest.json`, route => route.fulfill({ json: {
      name: 'Browser Tests',
      apps: [{
        id: 'browser-consent', name: 'Runtime Permission Test', type: 'Window', main: 'main.js',
        autoStart: true, permissions: ['window.create'], optionalPermissions: ['clipboard.read'],
      }],
    } }));
    await page.route(`**/apps/${testAppName}/main.js`, route => route.fulfill({
      contentType: 'text/javascript',
      body: `
        var before = OS.clipboard.read();
        OS.ui.createWindow({title: 'Before: ' + before.error, width: 220, height: 100});
        OS.permissions.request('clipboard.read').then(function (result) {
          var after = OS.clipboard.read();
          OS.ui.createWindow({title: 'Decision: ' + result.data.granted + ' / ' + (after.success ? 'allowed' : after.error), width: 220, height: 100});
        });
      `,
    }));
    await login(page);
    const dialog = page.locator('.app-installer-dialog');
    await expect(dialog).toContainText('clipboard.read');
    await expect(dialog).toContainText(/讀取剪貼簿|Read the clipboard/);
    const bounds = await dialog.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, scrollable: element.scrollHeight > element.clientHeight };
    });
    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.right).toBeLessThanOrEqual(280);
    expect(bounds.top).toBeGreaterThanOrEqual(0);
    expect(bounds.bottom).toBeLessThanOrEqual(240);
    expect(bounds.scrollable).toBe(true);
    await dialog.locator(allow ? '.app-installer-btn-confirm' : '.app-installer-btn-cancel').click();
    await expect(page.getByText('Before: PermissionDenied')).toBeVisible();
    await expect(page.getByText(`Decision: ${allow} / ${allow ? 'allowed' : 'PermissionDenied'}`)).toBeVisible();
    await page.reload();
    await page.locator('input[type=password]').fill(password);
    await page.getByRole('button', { name: 'Login' }).click();
    await expect(dialog).toContainText('clipboard.read');
    await dialog.locator('.app-installer-btn-cancel').click();
  });
}

test('revoking consent stops the app and requires a new review after restart', async ({ page }) => {
  await configureCatalog(page);
  await login(page);
  await page.locator('.app-installer-dialog .app-installer-btn-confirm').click();
  await expect(page.getByText(/(?:Consent|Reloaded) Test Window/)).toBeVisible();
  await page.locator('.desktop-taskbar-start').click();
  await page.locator('.desktop-start-tab').nth(1).click();
  await page.locator('.desktop-start-search').fill('系統設定');
  await page.locator('.desktop-start-item').filter({ hasText: '系統設定' }).click();
  const settings = page.locator('.window-shell').filter({ has: page.locator('.window-title', { hasText: '系統設定' }) });
  await settings.getByText('應用程式', { exact: false }).first().click();
  const appRow = settings.locator('.window-ui-stack').filter({ has: page.getByText('Consent Test', { exact: true }) })
    .filter({ has: page.getByText('詳情', { exact: true }) }).last();
  await appRow.getByText('詳情', { exact: true }).click();
  page.once('dialog', dialog => dialog.dismiss());
  await settings.getByText('撤回權限同意').click();
  await expect(settings.getByText('已取消')).toBeVisible();
  await expect(page.getByText(/(?:Consent|Reloaded) Test Window/)).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await settings.getByText('撤回權限同意').click();
  await expect(settings.getByText('已撤回，重新啟動應用程式時可再次審查')).toBeVisible();
  await expect(page.getByText(/(?:Consent|Reloaded) Test Window/)).toHaveCount(0);
  await page.reload();
  await page.locator('input[type=password]').fill(password);
  await page.getByRole('button', { name: 'Login' }).click();
  await expect(page.locator('.desktop-taskbar')).toBeVisible();
  await expect(page.getByText(/(?:Consent|Reloaded) Test Window/)).toHaveCount(0);
  await expect(page.locator('.app-installer-dialog')).toHaveCount(0);
  await page.locator('.desktop-taskbar-start').click();
  await page.locator('.desktop-start-tab').nth(1).click();
  await page.locator('.desktop-start-search').fill('Consent Test');
  await page.locator('.desktop-start-item').filter({ hasText: 'Consent Test' }).click();
  await expect(page.locator('.app-installer-dialog')).toContainText('Consent Test');
  await page.locator('.app-installer-dialog .app-installer-btn-confirm').click();
  await expect(page.getByText(/(?:Consent|Reloaded) Test Window/)).toBeVisible();
});

test('samples startup and backdrop rendering costs', async ({ page }) => {
  await configureCatalog(page);
  const started = performance.now();
  await login(page);
  await page.locator('.app-installer-dialog .app-installer-btn-cancel').click();
  await expect(page.locator('.desktop-taskbar')).toBeVisible();
  const startupMs = performance.now() - started;
  const resources = await page.evaluate(() => {
    const entries = performance.getEntriesByType('resource');
    const filteredElements = Array.from(document.querySelectorAll('*')).filter(element =>
      getComputedStyle(element).backdropFilter !== 'none').length;
    return { count: entries.length, transferredBytes: entries.reduce((sum, entry) => sum + entry.transferSize, 0), filteredElements };
  });
  const sampleScreenshots = async () => {
    await page.screenshot();
    const start = performance.now();
    for (let index = 0; index < 3; index++) await page.screenshot();
    return (performance.now() - start) / 3;
  };
  const withBackdropMs = await sampleScreenshots();
  await page.addStyleTag({ content: '* { backdrop-filter: none !important; }' });
  const withoutBackdropMs = await sampleScreenshots();
  console.info('Development browser sample:', JSON.stringify({
    startupMs: Math.round(startupMs), resources, withBackdropMs: Math.round(withBackdropMs),
    withoutBackdropMs: Math.round(withoutBackdropMs),
  }));
  expect(resources.count).toBeGreaterThan(0);
});
