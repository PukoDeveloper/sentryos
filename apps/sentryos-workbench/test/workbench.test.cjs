const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const { extname, resolve, sep } = require('node:path');
const { chromium } = require('@playwright/test');

const root = resolve(__dirname, '..', 'lib', 'frontend');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

function listen(server) {
  return new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveListen);
  });
}

function close(server) {
  return new Promise((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose()));
}

test('workbench starts, edits and resizes in a separate-origin sandbox', { timeout: 60000 }, async () => {
  const assets = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    let file;
    try { file = resolve(root, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)); }
    catch { res.writeHead(400).end(); return; }
    if (!file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Cannot serve workbench asset:', error);
      res.writeHead(404).end();
    }
  });
  let parent;
  let browser;
  await listen(assets);
  try {
    parent = createServer((req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/html',
        'Content-Security-Policy': "frame-ancestors 'none'",
      });
      if (req.url === '/navigation-test') {
        res.end('<script>parent.document.body.dataset.escape = "yes"</script>');
        return;
      }
      res.end(`<!doctype html>
        <iframe title="Workbench" sandbox="allow-scripts allow-same-origin allow-downloads"
          style="width: 800px; height: 600px" src="http://127.0.0.1:${assets.address().port}/"></iframe>`);
    });
    await listen(parent);
    browser = await chromium.launch({
      headless: true,
      ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
        ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {}),
    });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${parent.address().port}/`);
    const workbench = page.frameLocator('iframe');
    await workbench.locator('#theia-main-content-panel').waitFor({ timeout: 30000 });
    const frame = page.frames().find(item => item.url().startsWith(`http://127.0.0.1:${assets.address().port}/`));
    assert.ok(frame);
    assert.notEqual(await page.evaluate(() => location.origin), await frame.evaluate(() => location.origin));
    assert.equal(await frame.evaluate(() => {
      try { void parent.document.body; return false; }
      catch (error) { return error.name === 'SecurityError'; }
    }), true);
    assert.equal(await frame.evaluate(async () => !!(await navigator.storage.getDirectory())), true);
    await workbench.getByText('File', { exact: true }).first().click();
    await workbench.getByText('New Text File', { exact: true }).click();
    await frame.locator('.monaco-editor').first().waitFor({ timeout: 10000 });
    await frame.locator('.monaco-editor').first().click();
    await page.keyboard.type('const answer = 42;');
    await frame.getByText('const answer = 42;', { exact: false }).first().waitFor({ timeout: 10000 });
    const before = await frame.locator('#theia-main-content-panel').boundingBox();
    assert.ok(before);
    await page.locator('iframe').evaluate(element => { element.style.width = '500px'; element.style.height = '400px'; });
    await frame.waitForFunction(width => {
      const panel = document.querySelector('#theia-main-content-panel');
      return panel && panel.getBoundingClientRect().width < width;
    }, before.width);
    const dimensions = await page.locator('iframe').boundingBox();
    assert.ok(dimensions);
    assert.equal(dimensions.width, 504);
    assert.equal(dimensions.height, 404);
    await assert.rejects(frame.goto(`http://127.0.0.1:${parent.address().port}/navigation-test`),
      /ERR_BLOCKED_BY_RESPONSE/);
    assert.equal(await page.locator('body').getAttribute('data-escape'), null);
    assert.deepEqual(errors, []);
  } finally {
    if (browser) await browser.close();
    if (parent?.listening) await close(parent);
    await close(assets);
  }
});
