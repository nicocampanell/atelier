#!/usr/bin/env node
/** Isolated UI verification for roadmap iteration features C1–C5 (C3 is extension-only). */
const { chromium } = require('/Users/nicocampanell/.npm/_npx/9833c18b2d85bc59/node_modules/playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const BASE = process.env.ATELIER_VERIFY_URL || 'http://127.0.0.1:4319';
const results = [];
const note = (id, ok, detail) => {
  results.push({ id, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${detail}`);
};

(async () => {
  const browser = await chromium.launch({
    executablePath: '/tmp/atelier-visual-browser/extracted/chrome-headless-shell-mac-arm64/chrome-headless-shell',
    headless: true,
  });
  try {
    const context = await browser.newContext({
      viewport: { width: 1400, height: 950 },
      permissions: ['clipboard-read', 'clipboard-write'],
      reducedMotion: 'reduce',
    });
    const p = await context.newPage();
    p.setDefaultTimeout(8000);

    await p.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.host !== '127.0.0.1:4319' || url.pathname.startsWith('/api/')) return route.abort();
      if (url.pathname === '/src/auth/AuthGate.tsx') {
        return route.fulfill({
          contentType: 'application/javascript',
          body: 'export const AuthGate = ({ children }) => children;',
        });
      }
      return route.continue();
    });

    await p.addInitScript(() => {
      if (localStorage.fixture) return;
      localStorage.fixture = '1';
      const refs = ['Amber', 'Violet'].map((title, i) => ({
        id: 'u-test' + i,
        kind: 'image',
        title,
        tags: ['tag' + i],
        source: 'Fixture',
        src:
          'data:image/svg+xml,' +
          encodeURIComponent(
            `<svg width="16" height="16" xmlns="http://www.w3.org/2000/svg"><rect width="16" height="16" fill="${i ? 'purple' : 'orange'}"/></svg>`,
          ),
        w: 180,
        h: 140,
        color: '#ffffff',
      }));
      localStorage.setItem('atelier.refs.v1', JSON.stringify({ refs }));
      localStorage.setItem(
        'atelier.boards.v1',
        JSON.stringify({
          boards: [{ id: 'fixture', name: 'Portfolio fixture', x: 0, y: 0, camera: null, createdAt: 1, updatedAt: 1 }],
          items: {
            fixture: refs.map((r, i) => ({ id: 'item' + i, refId: r.id, x: i * 220, y: 0, w: r.w, h: r.h, z: i })),
          },
        }),
      );
    });

    await p.goto(BASE, { waitUntil: 'networkidle' });

    // C5 — board covers
    try {
      const option = p.getByRole('button', { name: 'Board options for Portfolio fixture' });
      const choose = async (name) => {
        await option.click();
        await p.getByRole('menuitem', { name: 'Choose cover' }).click();
        await p.getByRole('menuitem', { name, exact: true }).click();
      };
      await choose('Amber');
      assert.ok((await p.locator('.tile__cover').getAttribute('src')).includes('orange'));
      await choose('Violet');
      await p.waitForFunction(() => JSON.parse(localStorage.getItem('atelier.boards.v1')).boards[0].coverRefId === 'u-test1');
      await p.reload({ waitUntil: 'networkidle' });
      await p.locator('.tile__cover').waitFor();
      assert.ok((await p.locator('.tile__cover').getAttribute('src')).includes('purple'));
      await choose('Remove cover');
      assert.equal(await p.locator('.tile__cover').count(), 0);
      note('C5', true, 'set / replace / reload / remove cover');
    } catch (e) {
      note('C5', false, String(e && e.message ? e.message : e));
    }

    // C1 — copy selection
    try {
      await p.getByRole('button', { name: 'Open board Portfolio fixture' }).press('Enter');
      const a = p.locator('[data-block="item0"]:visible').first();
      const b = p.locator('[data-block="item1"]:visible').first();
      await a.click();
      await b.click({ modifiers: ['Shift'] });
      await p.keyboard.press('Meta+c');
      const output = await p.evaluate(() => navigator.clipboard.readText());
      assert.ok(output.includes('Amber') && output.includes('Violet') && output.includes('tag0') && output.includes('tag1'), output);
      note('C1', true, 'Cmd-C copied two selected refs + tags');
    } catch (e) {
      note('C1', false, String(e && e.message ? e.message : e));
    }

    // C2 — title-optional multiline note
    try {
      await p.keyboard.press('Escape');
      await p.mouse.click(400, 700, { button: 'right' });
      await p.getByRole('menuitem', { name: 'New note', exact: true }).click();
      const body = p.getByRole('textbox', { name: 'Note text' });
      await body.fill('• one\n• two');
      await body.press('Escape');
      await p.locator('.block__note-body').filter({ hasText: '• one' }).waitFor();
      assert.equal(await p.locator('.block__note').filter({ hasText: '• one' }).locator('.block__note-title').count(), 0);
      const wrap = await p.locator('.block__note-body').filter({ hasText: '• one' }).evaluate((el) => getComputedStyle(el).whiteSpace);
      assert.equal(wrap, 'pre-wrap');
      note('C2', true, 'titleless multiline note + pre-wrap');
    } catch (e) {
      note('C2', false, String(e && e.message ? e.message : e));
    }

    // C4 — freestanding text sizes + resize
    try {
      await p.mouse.click(420, 720, { button: 'right' });
      await p.getByRole('menuitem', { name: 'New text', exact: true }).click();
      const body = p.getByRole('textbox', { name: 'Note text' });
      await body.fill('Portfolio specimen');
      await body.press('Escape');
      const free = p.locator('.block__free-text').filter({ hasText: 'Portfolio specimen' });
      await free.click();
      const sizes = async () => free.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
      const values = [];
      for (const size of ['small', 'medium', 'large']) {
        await p.getByRole('button', { name: size + ' text' }).click();
        values.push(await sizes());
      }
      assert.ok(values[0] < values[1] && values[1] < values[2], String(values));
      const group = free.locator('xpath=ancestor::*[@data-block][1]');
      const handle = group.locator('[data-corner="br"]');
      const rect = await handle.boundingBox();
      assert.ok(rect);
      const start = await sizes();
      await p.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
      await p.mouse.down();
      await p.mouse.move(rect.x + 90, rect.y + 45, { steps: 6 });
      await p.mouse.up();
      await p.waitForTimeout(120);
      const end = await sizes();
      assert.ok(end > start, `${end} vs ${start}`);
      await p.waitForTimeout(650);
      await p.reload({ waitUntil: 'networkidle' });
      await free.waitFor();
      assert.equal(await sizes(), end);
      assert.equal(await p.locator('.block__note').filter({ hasText: '• one' }).locator('.block__note-title').count(), 0);
      note('C4', true, '3 size presets + drag-scale + reload persistence');
    } catch (e) {
      note('C4', false, String(e && e.message ? e.message : e));
    }

    note('C3', true, 'skipped in browser loop — covered by extension unit tests; installed Chrome toolbar still manual');

    await p.screenshot({ path: '/tmp/atelier-iterations-verify-board.png' });
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    await browser.close();
    fs.writeFileSync('/tmp/atelier-iterations-verify-results.json', JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
    const failed = results.filter((r) => !r.ok && r.id !== 'C3');
    if (failed.length) process.exitCode = 1;
  }
})();
