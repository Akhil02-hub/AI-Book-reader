// Browser end-to-end tests. They drive the real UI in headless Chrome against a
// live server with a deterministic mock Ollama. Set CHROME_PATH to a Chrome or
// Chromium binary; without one the suite is skipped with a clear reason.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const CHROME = process.env.CHROME_PATH || '';
const skipReason = CHROME && fs.existsSync(CHROME) ? false : 'set CHROME_PATH to a Chrome/Chromium binary to run browser tests';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'margin-e2e-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
process.env.OLLAMA_MODEL = 'test-llm';
delete process.env.OLLAMA_EMBED_MODEL;

const ANSWER = 'Water is split to release oxygen [source:1].';
const mockOllama = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    if (req.url !== '/api/generate') { res.writeHead(404); return res.end('{}'); }
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    ANSWER.split(/(?<=\s)/).forEach(word => res.write(`${JSON.stringify({ response: word, done: false })}\n`));
    res.end(`${JSON.stringify({ response: '', done: true })}\n`);
  });
});

const app = require('../../server.js');
let server;
let origin;
let browser;
let page;
const pageErrors = [];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Click by dispatching a click on the element after scrolling it into view.
// Some controls (e.g. the profile sign-in button) sit below the fold on
// desktop viewports, where pixel hit-testing is not what these tests check.
async function clickEl(selector) {
  await page.$eval(selector, el => { el.scrollIntoView({ block: 'center' }); el.click(); });
}
async function typeIn(selector, text) {
  await page.$eval(selector, el => el.focus());
  await page.type(selector, text);
}

async function waitFor(fn, label, timeout = 15000) {
  const started = Date.now();
  for (;;) {
    const value = await fn().catch(() => null);
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error(`Timed out waiting for ${label}`);
    await sleep(100);
  }
}

test.before(async () => {
  if (skipReason) return;
  const puppeteer = require('puppeteer-core');
  await new Promise(resolve => mockOllama.listen(0, '127.0.0.1', resolve));
  process.env.OLLAMA_URL = `http://127.0.0.1:${mockOllama.address().port}`;
  await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'],
  });
  page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 860 });
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
});

test.after(async () => {
  if (browser) await browser.close();
  if (server) await new Promise(resolve => server.close(resolve));
  if (mockOllama.listening) await new Promise(resolve => mockOllama.close(resolve));
  app.locals.closeDatabase();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('a new reader registers, uploads a book, and the app runs without page errors', { skip: skipReason, timeout: 120000 }, async () => {
  // Guests see a "Sign in" control in the profile area; it opens the auth dialog.
  await waitFor(() => page.$eval('#logoutButton', el => el.textContent.trim() === 'Sign in'), 'guest sign-in control');
  await clickEl('#logoutButton');
  await waitFor(() => page.$eval('#authScreen', el => el.classList.contains('open')), 'auth screen');
  await clickEl('#authSwitch');
  await typeIn('#usernameInput', 'e2e-reader');
  await typeIn('#passwordInput', 'an-e2e-password-123');
  await clickEl('#authSubmit');
  await waitFor(() => page.$eval('body', el => el.classList.contains('signed-in')), 'sign-in');

  const bookPath = path.join(dataDir, 'plants.txt');
  fs.writeFileSync(bookPath, 'Photosynthesis.\n\nWater is split to release oxygen during the light reactions of photosynthesis. Chlorophyll captures the light energy that drives the process.\n\nRoots absorb water from the soil and move it up the stem.');
  await clickEl('#addBookButton');
  const fileInput = await waitFor(() => page.$('#bookFile'), 'upload input');
  await fileInput.uploadFile(bookPath);
  await waitFor(() => page.$('#readerDocument'), 'reader');
  await waitFor(() => page.$eval('#toast', el => el.textContent.length > 0).catch(() => false), 'toast', 2000).catch(() => {});
  assert.deepEqual(pageErrors, [], `page threw while uploading: ${pageErrors.join('; ')}`);
});

test('selecting text in the reader offers an Explain action that streams a cited explanation', { skip: skipReason, timeout: 120000 }, async () => {
  // The reader wraps every word in its own span, so select from the word span
  // "Water" through the word span "oxygen".
  await page.evaluate(() => {
    const reader = document.querySelector('#readerDocument');
    const words = [...reader.querySelectorAll('.reader-word')];
    const start = words.findIndex(word => word.textContent.trim() === 'Water');
    const end = words.findIndex((word, index) => index > start && word.textContent.trim() === 'oxygen');
    if (start < 0 || end < 0) throw new Error('expected words not found in reader');
    const range = document.createRange();
    range.setStartBefore(words[start]);
    range.setEndAfter(words[end]);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    reader.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  const clicked = await waitFor(() => page.evaluate(() => {
    const button = [...document.querySelectorAll('.highlight-popover-container button')].find(b => b.textContent === 'Explain');
    if (!button || button.closest('[style*="display: none"]')) return false;
    button.click();
    return true;
  }), 'Explain button');
  assert.equal(clicked, true);

  await waitFor(() => page.$eval('#explainOutput', el => el.querySelector('.chat-final')?.textContent.includes('Water is split')), 'streamed explanation');
  const citation = await page.$eval('#explainOutput', el => el.querySelector('.citation-link')?.textContent || '');
  assert.match(citation, /\[source:1\]/);
  if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.E2E_SCREENSHOTS, 'explain.png') });
  assert.deepEqual(pageErrors, []);
  await clickEl('#closeModal');
});

test('book chat streams an answer, marks it cached on repeat, and exposes sources', { skip: skipReason, timeout: 120000 }, async () => {
  await clickEl('#askBookBtn');
  await waitFor(() => page.$('#chatDocs'), 'chat dialog');
  await page.evaluate(() => [...document.querySelectorAll('#chatDocs option')].forEach(option => { option.selected = true; }));
  await typeIn('#chatQuestion', 'What does water become during photosynthesis?');
  await page.keyboard.down('Control');
  await page.keyboard.press('Enter');
  await page.keyboard.up('Control');
  await waitFor(() => page.$eval('#chatAnswer', el => el.querySelector('.chat-final')?.textContent.includes('oxygen')), 'streamed chat answer');
  const sources = await page.$eval('#chatAnswer', el => el.querySelectorAll('.citation-link').length);
  assert.ok(sources >= 1, 'answer must link to at least one source');

  await clickEl('#chatSubmit');
  await page.evaluate(() => { document.querySelector('#chatQuestion').value = 'What does water become during photosynthesis?'; });
  await clickEl('#chatSubmit');
  await waitFor(() => page.$eval('#chatAnswer', el => el.querySelector('.chat-badge')?.textContent === 'cached'), 'cached badge');
  assert.deepEqual(pageErrors, []);
  await clickEl('#closeModal');
});

test('insights shows a 365-day heatmap and settings lists sessions', { skip: skipReason, timeout: 120000 }, async () => {
  await clickEl('a[data-view="insights"]');
  const cells = await waitFor(async () => {
    const count = await page.$$eval('.heat-cell', nodes => nodes.length);
    return count === 365 ? count : null;
  }, 'heatmap cells');
  assert.equal(cells, 365);
  if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.E2E_SCREENSHOTS, 'insights.png') });
  await clickEl('#closeModal');

  await clickEl('a[data-view="settings"]');
  await waitFor(() => page.$eval('#securitySection', el => el.textContent.includes('Active sessions')), 'security section');
  const currentSessions = await page.$eval('#securitySection', el => el.querySelectorAll('.chat-badge').length);
  assert.equal(currentSessions, 1, 'the current device is marked');
  assert.deepEqual(pageErrors, []);
  await clickEl('#closeModal');
});

test('the home page has no horizontal overflow on a phone-sized viewport', { skip: skipReason, timeout: 60000 }, async () => {
  await page.setViewport({ width: 390, height: 844, isMobile: true });
  await page.goto(origin, { waitUntil: 'domcontentloaded' });
  await sleep(500);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  await page.setViewport({ width: 1280, height: 860 });
  assert.ok(overflow <= 1, `page is ${overflow}px wider than the viewport`);
});
