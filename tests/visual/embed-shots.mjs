// Drives the embed dev page (dev/embed.html) like the app would and screenshots the phone frame.
//   node tests/visual/embed-shots.mjs [outDir] [--url http://localhost:3000]
// Starts vite with CAMPUS_DATA=cache (npm run snapshot:campus first) unless --url is given. 390×844 at DPR 2.
// PW_CHROMIUM=<path> uses another Chromium build when Playwright's own is not downloaded.
// Also checks the bridge end to end: every method resolves, and ready / view / select / error events arrive.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const flag = n => { const i = args.indexOf(`--${n}`); return i < 0 ? null : args[i + 1]; };
const outDir = resolve(args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--'))) ?? '/tmp/embed-shots');
let base = flag('url');
const PORT = 3000;

async function startServer() {
  const proc = spawn('npx', ['vite', '--port', String(PORT)], { env: { ...process.env, CAMPUS_DATA: 'cache' }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((ok, fail) => {
    proc.stdout.on('data', d => { if (/Local:/.test(String(d))) ok(); });
    proc.on('exit', c => fail(new Error(`vite exited ${c}`)));
    setTimeout(() => fail(new Error('vite start timeout')), 30000);
  });
  base = `http://localhost:${PORT}`;
  return proc;
}

const server = base ? null : await startServer();
const failures = [];
let browser;
try {
  // PW_CHROMIUM: a Chromium executable when the one this Playwright version expects is not installed.
  browser = await chromium.launch({ channel: 'chromium', executablePath: process.env.PW_CHROMIUM || undefined, args: ['--use-angle=metal', '--enable-gpu'] });
  await mkdir(outDir, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1180, height: 900 }, deviceScaleFactor: 2 });
  page.on('pageerror', e => failures.push(`page error: ${e.message}`));
  await page.goto(`${base}/dev/embed.html`);
  const frameEl = page.locator('#frame');
  const frame = page.frameLocator('#frame');
  const events = () => page.evaluate(() => window.__embedEvents.slice());
  const waitEvent = async (pred, what, timeout = 20000) => {
    const t0 = Date.now();
    for (;;) {
      const found = (await events()).find(pred);
      if (found) return found;
      if (Date.now() - t0 > timeout) throw new Error(`no ${what} event within ${timeout} ms`);
      await page.waitForTimeout(100);
    }
  };
  const call = (method, a) => page.evaluate(([m, x]) => window.__embedCall(m, x), [method, a]);
  const expectOk = async (method, a) => {
    const r = await call(method, a);
    if (!r?.ok) failures.push(`${method}(${JSON.stringify(a)?.slice(0, 80)}) → ${JSON.stringify(r)}`);
    return r;
  };
  // Page coordinates of the first visible label matching `selector` in the frame (labels of hidden floors stay in
  // the DOM at opacity 0).
  const visibleLabels = async selector => {
    const origin = await frameEl.boundingBox();
    const hits = await frame.locator(selector).evaluateAll(els => els
      .filter(e => getComputedStyle(e).opacity === '1' && getComputedStyle(e).display !== 'none')
      .map(e => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: e.textContent }; }));
    return hits.map(h => ({ ...h, x: origin.x + h.x, y: origin.y + h.y }));
  };
  // Tap near visible labels until the page reports what `pred` wants (a label can sit over a neighbour's roof).
  const tapUntil = async (selector, dy, pred, what) => {
    for (const l of (await visibleLabels(selector)).slice(0, 6)) {
      const n = (await events()).length;
      await page.mouse.click(l.x, l.y + dy);
      await page.waitForTimeout(500);
      const found = (await events()).slice(n).find(pred);
      if (found) return found;
    }
    failures.push(`no ${what} after tapping ${selector}`);
    return null;
  };
  // Until two consecutive frames are identical (flights, fades and label transitions done).
  const shot = async name => {
    let prev = null;
    for (let i = 0; i < 20; i++) {
      const buf = await frameEl.screenshot({ animations: 'disabled' });
      if (prev && buf.equals(prev)) { await writeFile(join(outDir, `${name}.png`), buf); return; }
      prev = buf;
      await page.waitForTimeout(250);
    }
    failures.push(`${name}: never stabilised`);
    await writeFile(join(outDir, `${name}.png`), prev);
  };

  const ready = await waitEvent(e => e.type === 'ready', 'ready', 30000);
  console.log('ready', JSON.stringify(ready));
  await waitEvent(e => e.type === 'view' && e.level === 'campus', 'campus view');
  await expectOk('configure', { colorScheme: 'light', locale: 'zh-Hant', insets: { top: 0, right: 0, bottom: 0, left: 0 } });
  await shot('1-campus');

  // A tap on a campus building selects it (select{building}).
  // (The label floats above the roof; a little lower is the building itself.)
  console.log('tap', JSON.stringify(await tapUntil('.label.building', 14, e => e.type === 'select' && e.building, 'campus select')));

  await expectOk('showBuilding', { building: 'A3T', floor: null, animated: false });
  await waitEvent(e => e.type === 'view' && e.level === 'building' && e.building === 'A3T', 'building view');
  await shot('2-building');

  await expectOk('showBuilding', { building: 'A3T', floor: '3F', animated: false });
  await waitEvent(e => e.type === 'view' && e.level === 'floor' && e.floor === '3F', 'floor view');
  await shot('3-floor');

  const rooms = await page.evaluate(() => window.__embedRooms());
  await expectOk('setOccupancy', { rooms });
  await shot('4-floor-occupancy');

  // A tap on a room label's spot selects that room (select{room}).
  console.log('tap', JSON.stringify(await tapUntil('.label.available', 0, e => e.type === 'select' && e.room, 'room select')));

  // Rotating the floor (shift-drag on desktop) flips view.rotated; resetHeading turns it back.
  const fb = await frameEl.boundingBox();
  await page.keyboard.down('Shift');
  await page.mouse.move(fb.x + 200, fb.y + 600);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(fb.x + 200 + i * 15, fb.y + 600, { steps: 2 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await waitEvent(e => e.type === 'view' && e.level === 'floor' && e.rotated === true, 'rotated view', 5000).catch(err => failures.push(err.message));
  await expectOk('resetHeading', { animated: true });
  await page.waitForTimeout(900);
  const lastView = (await events()).filter(e => e.type === 'view').at(-1);
  if (lastView?.rotated !== false) failures.push(`after resetHeading the last view is ${JSON.stringify(lastView)}`);

  await expectOk('configure', { colorScheme: 'dark' });
  await shot('5-dark-floor-occupancy');

  // Extras (not part of the five): other views in dark mode and the other locales.
  await mkdir(join(outDir, 'extra'), { recursive: true });
  const extra = name => shot(join('extra', name));
  await expectOk('showBuilding', { building: 'A3T', floor: null, animated: false });
  await extra('dark-building');
  await expectOk('showCampus', { animated: false });
  await extra('dark-campus');
  await expectOk('configure', { colorScheme: 'light', locale: 'en' });
  await extra('en-campus');
  await expectOk('showBuilding', { building: 'CB', floor: null, animated: false });
  await extra('en-building-cb');
  await expectOk('configure', { locale: 'zh-Hans' });
  await extra('hans-building-cb');
  await expectOk('configure', { locale: 'zh-Hant', insets: { top: 0, right: 0, bottom: 320, left: 0 } });
  await expectOk('focusRoom', { room: 'CB/4F/414', animated: false });
  await waitEvent(e => e.type === 'view' && e.level === 'floor' && e.building === 'CB' && e.floor === '4F', 'focusRoom floor view');
  await extra('focus-cb-414-bottom-inset');
  // focusRoom then a timetable that changes the room set (rebuilds the building): still centred and selected.
  await expectOk('setOccupancy', { rooms: null });
  await expectOk('showCampus', { animated: false });
  await expectOk('focusRoom', { room: 'CB/4F/408', animated: false });
  await expectOk('setOccupancy', { rooms });
  await extra('focus-then-occupancy');
  const at = await frame.locator('.label').evaluateAll(els => {
    const el = els.find(e => e.textContent === '408' && getComputedStyle(e).opacity === '1');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  // Visible area with the 320 px bottom inset: 390 × 524, centre (195, 262).
  if (!at || Math.abs(at.x - 195) > 30 || Math.abs(at.y - 262) > 30) failures.push(`408 not centred after setOccupancy: ${JSON.stringify(at)}`);
  // A timetable with only that floor's rooms moves the floor in the layout: the camera must follow.
  await expectOk('setOccupancy', { rooms: null });
  await expectOk('showBuilding', { building: 'CB', floor: '4F', animated: false });
  const cb4 = Object.fromEntries(Object.entries(rooms).filter(([k]) => k.startsWith('CB/4F/')));
  await expectOk('setOccupancy', { rooms: cb4 });
  await extra('cb-4f-then-floor-occupancy');
  const shown = await frame.locator('.label').evaluateAll(els => els.filter(e => getComputedStyle(e).opacity === '1').map(e => {
    const r = e.getBoundingClientRect();
    return r.x + r.width / 2 >= 0 && r.x + r.width / 2 <= 390 && r.y + r.height / 2 >= 0 && r.y + r.height / 2 <= 524;
  }).filter(Boolean).length);
  if (shown < 7) failures.push(`CB 4F after a floor-only timetable: only ${shown} labels in the visible area`);
  await expectOk('setSelection', { room: null });
  const bad = await call('focusRoom', { room: 'A3T/9F/999' });
  if (bad?.code !== 'unknown-floor') failures.push(`focusRoom unknown floor → ${JSON.stringify(bad)}`);
  const invalid = await page.evaluate(() => window.__embedCall('setOccupancy', { rooms: { x: 'free' } }).then(() => 'resolved', e => e.name));
  if (invalid !== 'BridgeArgumentError') failures.push(`invalid setOccupancy → ${invalid}`);
  await expectOk('setOccupancy', { rooms: null });
  await expectOk('dispose');
  const after = await call('showCampus', {});
  if (after?.code !== 'disposed') failures.push(`after dispose → ${JSON.stringify(after)}`);
  const canvases = await frame.locator('canvas').count();
  if (canvases) failures.push(`dispose left ${canvases} canvas`);

  const all = await events();
  const types = all.reduce((m, e) => ({ ...m, [e.type]: (m[e.type] || 0) + 1 }), {});
  console.log('events', JSON.stringify(types));
  console.log('selects', JSON.stringify(all.filter(e => e.type === 'select')));
  const errs = all.filter(e => e.type === 'error');
  if (errs.length) failures.push(`error events: ${JSON.stringify(errs)}`);
  // The page draws nothing but the engine: no element of its own besides #map and the engine's root.
  const own = await frame.locator('body *:not(script):not(#map):not(#map *)').count();
  if (own) failures.push(`page has ${own} elements outside the map`);
} catch (err) {
  failures.push(err.stack || String(err));
} finally {
  await browser?.close();
  server?.kill();
}
if (failures.length) {
  console.error(`FAILED\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`OK, screenshots in ${outDir}`);
