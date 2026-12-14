// Drives the embed dev page (dev/embed.html) like the app would and screenshots the phone frame.
//   node tests/visual/embed-shots.mjs [outDir] [--url http://localhost:3000]
// Starts vite with CAMPUS_DATA=cache (npm run snapshot:campus first) unless --url is given. 390×844 at DPR 2.
// PW_CHROMIUM=<path> uses another Chromium build when Playwright's own is not downloaded.
// Also checks the bridge end to end: every method resolves, and ready / view / select / error events arrive.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { PNG } from 'pngjs';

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
  // Same picture: identical, or off by at most 2 levels per channel (GPU noise seen in dark mode: 14 px off by 1).
  const samePicture = (x, y) => {
    if (x.equals(y)) return true;
    const [a, b] = [PNG.sync.read(x), PNG.sync.read(y)];
    if (a.width !== b.width || a.height !== b.height) return false;
    for (let k = 0; k < a.data.length; k++) if (Math.abs(a.data[k] - b.data[k]) > 2) return false;
    return true;
  };
  const shot = async name => {
    let prev = null;
    // Up to ~8 s: a colour-scheme change rebuilds the map and its labels fade back in.
    for (let i = 0; i < 32; i++) {
      const buf = await frameEl.screenshot({ animations: 'disabled' });
      if (prev && samePicture(buf, prev)) { await writeFile(join(outDir, `${name}.png`), buf); return; }
      prev = buf;
      await page.waitForTimeout(250);
    }
    const last = await frameEl.screenshot({ animations: 'disabled' });
    await writeFile(join(outDir, `${name}.unstable.png`), last);
    const [a, b] = [PNG.sync.read(prev), PNG.sync.read(last)];
    let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
    for (let k = 0; k < a.data.length; k += 4) {
      if (a.data[k] === b.data[k] && a.data[k + 1] === b.data[k + 1] && a.data[k + 2] === b.data[k + 2]) continue;
      const i = k / 4, x = i % a.width, y = Math.floor(i / a.width);
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
    failures.push(`${name}: never stabilised (changing area ${x1 < 0 ? 'none in the last pair' : `${x0},${y0}–${x1},${y1} device px`})`);
    await writeFile(join(outDir, `${name}.png`), prev);
  };

  const ready = await waitEvent(e => e.type === 'ready', 'ready', 30000);
  console.log('ready', JSON.stringify(ready));
  await waitEvent(e => e.type === 'view' && e.level === 'campus', 'campus view');
  await expectOk('configure', { colorScheme: 'light', locale: 'zh-Hant', insets: { top: 0, right: 0, bottom: 0, left: 0 } });
  await shot('1-campus');

  // The app preselects the next class's building on the campus: highlighted like a tap, no select echo.
  const selectsBefore = (await events()).filter(e => e.type === 'select').length;
  await expectOk('setSelection', { place: 'A3T' });
  await page.waitForTimeout(600);
  const highlighted = await frame.locator('.label.selected-building').evaluateAll(els => els.map(e => e.textContent));
  console.log('preselected building', JSON.stringify(highlighted));
  if (highlighted.join() !== '三教') failures.push(`setSelection place A3T highlighted ${JSON.stringify(highlighted)}`);
  if ((await events()).filter(e => e.type === 'select').length !== selectsBefore) failures.push('setSelection place echoed a select');
  await mkdir(join(outDir, 'extra'), { recursive: true });
  await shot(join('extra', 'campus-preselected-a3t'));
  await expectOk('setSelection', { place: null });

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

  // Building overview: floor badges with counts by default, the floor name only with floorBadge 'name'.
  const badgeTexts = () => frame.locator('.label.floor-badge').evaluateAll(els => els.filter(e => Number(getComputedStyle(e).opacity) > .5).map(e => e.textContent));
  if (!(await badgeTexts()).some(t => t.includes('·'))) failures.push('overview badges have no counts by default');
  await expectOk('configure', { floorBadge: 'name' });
  await page.waitForTimeout(800);
  const names = await badgeTexts();
  if (!names.length || names.some(t => !/^[\w-]+$/.test(t))) failures.push(`floorBadge name: badges ${JSON.stringify(names)}`);
  console.log('floorBadge name', JSON.stringify(names));
  await expectOk('configure', { floorBadge: 'counts' });

  // The overview scrolls vertically only: a sideways drag moves nothing, an upward drag scrolls (AM: 14 floors).
  await expectOk('showBuilding', { building: 'AM', floor: null, animated: false });
  await page.waitForTimeout(800);
  const badgeAt = async () => frame.locator('.label.floor-badge').evaluateAll(els => {
    const el = els.find(e => Number(getComputedStyle(e).opacity) > .5);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { text: el.textContent, x: r.x, y: r.y };
  });
  const box0 = await frameEl.boundingBox();
  const drag = async (dx, dy) => {
    const x = box0.x + 300, y = box0.y + 420;
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(x + dx * i / 10, y + dy * i / 10);
    await page.mouse.up();
    await page.waitForTimeout(400);
  };
  const p0 = await badgeAt();
  await drag(-140, 0);
  const p1 = await badgeAt();
  await drag(0, 160);
  const p2 = await badgeAt();
  console.log('overview pan', JSON.stringify({ p0, p1, p2 }));
  if (!p0 || !p1 || Math.abs(p1.x - p0.x) > 1) failures.push(`overview moved sideways: ${JSON.stringify({ p0, p1 })}`);
  if (!p2 || (p2.text === p1.text && Math.abs(p2.y - p1.y) < 20)) failures.push(`overview did not scroll vertically: ${JSON.stringify({ p1, p2 })}`);
  const view = (await events()).filter(e => e.type === "view").at(-1);
  if (view?.level !== 'building') failures.push(`overview drags changed the view: ${JSON.stringify(view)}`);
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
  // Facility icons on a single floor (GH 1F has every kind: stairs, lifts, restrooms, water, shops, accessible ones).
  await expectOk('configure', { colorScheme: 'light', locale: 'zh-Hant' });
  await expectOk('showBuilding', { building: 'GH', floor: '1F', animated: false });
  await shot('6-floor-facilities');
  const fac = await frame.locator('.label.fac').evaluateAll(els => els
    .filter(e => getComputedStyle(e).visibility !== 'hidden' && Number(getComputedStyle(e).opacity) > .5)
    .map(e => e.className.replace(/^label /, '')));
  console.log('facility icons shown', JSON.stringify(fac.reduce((m, c) => ({ ...m, [c]: (m[c] || 0) + 1 }), {})));
  if (fac.length < 3) failures.push(`only ${fac.length} facility icons on GH 1F`);
  if (!fac.some(c => c.includes('a11y'))) failures.push('no accessible facility marked on GH 1F');
  await expectOk('showBuilding', { building: 'CB', floor: '4F', animated: false });
  await extra('cb-4f-facilities');
  await expectOk('showBuilding', { building: 'GH', floor: '1F', animated: false });
  await expectOk('configure', { colorScheme: 'dark' });
  await extra('dark-floor-facilities');
  const campusOrStack = async () => frame.locator('.label.fac').evaluateAll(els => els.filter(e => getComputedStyle(e).visibility !== 'hidden' && Number(getComputedStyle(e).opacity) > .02).length);
  await expectOk('showBuilding', { building: 'GH', floor: null, animated: false });
  await page.waitForTimeout(600);
  if (await campusOrStack()) failures.push('facility icons visible in the building overview');
  await expectOk('configure', { colorScheme: 'light' });

  // Framing with the app's insets (right 64 for its floor list, a 320 px bottom panel). Saved to /tmp/overview-fix.
  {
    const FIX = '/tmp/overview-fix';
    await mkdir(FIX, { recursive: true });
    const W = 390, H = 844, R = 64, BOT = 320;
    await expectOk('setOccupancy', { rooms: null });
    await expectOk('configure', { colorScheme: 'light', insets: { top: 0, right: R, bottom: BOT, left: 0 } });
    const fixShot = async name => { await shot(join('extra', `fix-${name}`)); await writeFile(join(FIX, `${name}.png`), await readFile(join(outDir, 'extra', `fix-${name}.png`))); };
    const badgeYs = () => frame.locator('.label.floor-badge').evaluateAll(els => Object.fromEntries(els
      .filter(e => Number(getComputedStyle(e).opacity) > .5)
      .map(e => { const r = e.getBoundingClientRect(); return [e.textContent.split(' ')[0], { x: Math.round(r.x), y: Math.round(r.y + r.height / 2) }]; })));
    // Nothing but background along the edges of the visible area: the content is wholly inside it.
    const edgesClear = async (name, BOT = 320) => {
      const png = PNG.sync.read(await frameEl.screenshot());
      const dpr = png.width / W, bg = [0xf0, 0xf2, 0xf6]; // light page background (the frame's corners are rounded)
      const at = (x, y) => { const i = (Math.round(y * dpr) * png.width + Math.round(x * dpr)) * 4; return [png.data[i], png.data[i + 1], png.data[i + 2]]; };
      const off = (x, y) => at(x, y).some((c, k) => Math.abs(c - bg[k]) > 6);
      const bad = [];
      for (let y = 30; y < H - BOT - 2; y += 2) { if (off(2, y)) bad.push(`left@${y}`); if (off(W - R - 2, y)) bad.push(`right@${y}`); }
      for (let x = 30; x < W - R - 2; x += 2) { if (off(x, 2)) bad.push(`top@${x}`); if (off(x, H - BOT - 2)) bad.push(`bottom@${x}`); }
      if (bad.length) failures.push(`${name}: content crosses the visible area's edge (${bad.slice(0, 4).join(', ')}…)`);
      return bad.length === 0;
    };

    // The whole campus as it opens (showCampus from a building lands zoomed on it): a rebuild restores the opening view.
    await expectOk('showCampus', { animated: false });
    await expectOk('configure', { colorScheme: 'dark' });
    await expectOk('configure', { colorScheme: 'light' });
    await expectOk('setSelection', { place: null });
    await fixShot('campus');
    console.log('campus in frame', await edgesClear('campus'));
    // "Back to campus" from a building's overview: frame 'campus' shows the whole campus, in frame.
    await expectOk('showBuilding', { building: 'CB', floor: null, animated: false });
    await expectOk('showCampus', { animated: false, frame: 'campus' });
    await expectOk('setSelection', { place: null });
    await fixShot('campus-back-from-cb');
    console.log('campus (back from CB) in frame', await edgesClear('campus back from CB'));
    const campusLabels = await frame.locator('.label.building, .label.selected-building').evaluateAll(els => els.filter(e => Number(getComputedStyle(e).opacity) > .5).length);
    if (campusLabels < 15) failures.push(`showCampus frame campus shows only ${campusLabels} building labels`);
    await expectOk('showBuilding', { building: 'A3T', floor: '4F', animated: false });
    await fixShot('a3t-4f');
    console.log('A3T 4F in frame', await edgesClear('A3T 4F'));

    // CB (tall): full width, opens at 1F; scrollTo 4F puts 4F mid-view; scrolling down stops with B1 above the panel.
    await expectOk('showBuilding', { building: 'CB', floor: null, animated: false });
    await fixShot('cb-overview-1f');
    const open1 = await badgeYs();
    await expectOk('showBuilding', { building: 'CB', scrollTo: '4F', animated: false });
    await fixShot('cb-overview-scroll-4f');
    const open4 = await badgeYs();
    console.log('CB badges', JSON.stringify({ open1, open4 }));
    if (!open1['1F'] || open1['1F'].y < 0 || open1['1F'].y > H - BOT) failures.push(`CB opens without 1F in view: ${JSON.stringify(open1)}`);
    if (!open4['4F'] || Math.abs(open4['4F'].y - (H - BOT) / 2) > 40) failures.push(`CB scrollTo 4F: 4F at ${JSON.stringify(open4['4F'])}, view centre ${(H - BOT) / 2}`);
    if (Object.keys(open4).length && open4['7F'] && open4['7F'].y < 0) failures.push('CB: the top floor is above the view at scrollTo 4F');
    const box1 = await frameEl.boundingBox();
    for (let i = 0; i < 6; i++) {
      await page.mouse.move(box1.x + 200, box1.y + 480);
      await page.mouse.down();
      for (let k = 1; k <= 8; k++) await page.mouse.move(box1.x + 200, box1.y + 480 - k * 45);
      await page.mouse.up();
      await page.waitForTimeout(200);
    }
    await page.mouse.move(box1.x + 380, box1.y + 800);
    await page.waitForTimeout(600);
    await fixShot('cb-overview-scrolled-to-bottom');
    const bottom = await badgeYs();
    console.log('CB scrolled to the bottom', JSON.stringify(bottom));
    if (!bottom.B1 || bottom.B1.y > H - BOT - 10 || bottom.B1.y < (H - BOT) / 2) failures.push(`CB scrolled down: B1 at ${JSON.stringify(bottom.B1)} (panel from ${H - BOT})`);

    // Entering from a building at the campus edge (光華館) frames it like a direct showBuilding.
    await expectOk('showBuilding', { building: 'GH', floor: null, animated: false });
    const direct = await badgeYs();
    await expectOk('showCampus', { animated: false });
    await expectOk('configure', { colorScheme: 'dark' }); // back to the whole campus, where GH sits at the left edge
    await expectOk('configure', { colorScheme: 'light' });
    await page.waitForTimeout(500);
    const gh = await frame.locator('.label.building, .label.selected-building').evaluateAll(els => {
      const el = els.find(e => e.textContent === '光華館');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    if (!gh) failures.push('no 光華館 label on the campus');
    else {
      // The same path as a tap or a zoom into it (enterBuildingFromCampus), with its flight from the edge.
      await expectOk('showBuilding', { building: 'GH', floor: null, animated: true });
      await page.waitForTimeout(1500);
      const last = (await events()).filter(e => e.type === 'view').at(-1);
      if (last?.building !== 'GH' || last?.level !== 'building') failures.push(`entering GH from the campus ended at ${JSON.stringify(last)}`);
      await fixShot('gh-entered-from-campus-edge');
      const entered = await badgeYs();
      console.log('GH on the campus at', JSON.stringify(gh), '; direct vs entered', JSON.stringify({ direct, entered }));
      if (gh.x > 120) failures.push(`光華館 is not at the campus edge (x ${gh.x}): the check proves nothing`);
      const k = Object.keys(direct)[0];
      if (!entered[k] || Math.abs(entered[k].x - direct[k].x) > 2) failures.push(`GH entered from the campus edge is framed differently: ${JSON.stringify({ direct, entered })}`);
    }
    // A panel collapsing (bottom inset 320 → 80): refit re-centres the overview on the floor that was in the middle,
    // and a single floor in the new visible area.
    await expectOk('configure', { insets: { top: 0, right: R, bottom: 320, left: 0 } });
    await expectOk('showBuilding', { building: 'CB', scrollTo: '4F', animated: false });
    await expectOk('configure', { insets: { top: 0, right: R, bottom: 80, left: 0 } });
    await expectOk('refit', { animated: false });
    await page.waitForTimeout(600);
    await fixShot('cb-overview-refit-bottom80');
    const after = await badgeYs();
    console.log('CB 4F after refit (visible centre', (H - 80) / 2, ')', JSON.stringify(after['4F']));
    // A stack that now fits is centred as a whole; one that does not keeps 4F in the middle.
    const ys = Object.values(after).map(b => b.y);
    const fits = ys.length && Math.min(...ys) >= 0 && Math.max(...ys) <= H - 80;
    const got = fits ? (Math.min(...ys) + Math.max(...ys)) / 2 : after['4F']?.y;
    console.log('CB after refit', fits ? 'fits: stack centre' : 'scrolls: 4F', got);
    if (got == null || Math.abs(got - (H - 80) / 2) > 40) failures.push(`refit overview: ${fits ? 'stack' : '4F'} centred at ${got}, visible centre ${(H - 80) / 2}`);
    await expectOk('configure', { insets: { top: 0, right: R, bottom: 320, left: 0 } });
    await expectOk('showBuilding', { building: 'A3T', floor: '4F', animated: false });
    await expectOk('configure', { insets: { top: 0, right: R, bottom: 80, left: 0 } });
    await expectOk('refit', { animated: false });
    await page.waitForTimeout(600);
    await fixShot('a3t-4f-refit-bottom80');
    const rooms4 = await frame.locator('.label').evaluateAll(els => els
      .filter(e => /^\d{3}/.test(e.textContent) && getComputedStyle(e).visibility !== 'hidden' && Number(getComputedStyle(e).opacity) > .5)
      .map(e => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }));
    const cy = rooms4.length ? (Math.min(...rooms4.map(p => p[1])) + Math.max(...rooms4.map(p => p[1]))) / 2 : null;
    console.log('A3T 4F rooms centre after refit', cy, 'visible centre', (H - 80) / 2, 'in frame', await edgesClear('A3T 4F after refit', 80));
    if (cy === null || Math.abs(cy - (H - 80) / 2) > 60) failures.push(`refit floor: rooms centred at ${cy}, visible centre ${(H - 80) / 2}`);
    await expectOk('configure', { insets: { top: 0, right: 0, bottom: 0, left: 0 } });
  }

  // A timetable right after an un-animated showBuilding / focusRoom: with only CB 4F's rooms, the set of floors
  // with rooms changes, the building is rebuilt and 4F moves in the layout; the camera must follow it.
  // Every combination of {showBuilding, focusRoom} × {no inset, 320 px bottom panel} × {phone 390×844, the app's
  // 402×430 map}: the floor (its room labels) is centred in the visible area, and focusRoom's room is in the middle.
  const cb4 = Object.fromEntries(Object.entries(rooms).filter(([k]) => k.startsWith('CB/4F/')));
  const setFrame = (w, h) => page.evaluate(([w, h]) => {
    for (const el of [document.querySelector('.phone'), document.getElementById('frame')]) { el.style.width = `${w}px`; el.style.height = `${h}px`; }
  }, [w, h]);
  const roomLabels = () => frame.locator('.label').evaluateAll(els => els
    .filter(e => !e.classList.contains('floor-badge') && getComputedStyle(e).opacity === '1' && getComputedStyle(e).visibility !== 'hidden' && /^\d{3}/.test(e.textContent))
    .map(e => { const r = e.getBoundingClientRect(); return { text: e.textContent, x: r.x + r.width / 2, y: r.y + r.height / 2 }; }));
  const matrix = [];
  for (const [w, h] of [[390, 844], [402, 430]]) {
    await setFrame(w, h);
    for (const bottom of [0, h === 844 ? 320 : 180]) {
      await expectOk('configure', { insets: { top: 0, right: 0, bottom, left: 0 } });
      const cx = w / 2, cy = (h - bottom) / 2;
      for (const flow of ['showBuilding', 'focusRoom']) {
        const name = `${flow}-${w}x${h}-bottom${bottom}`;
        await expectOk('setOccupancy', { rooms: null });
        await expectOk('showCampus', { animated: false });
        await expectOk(...(flow === 'showBuilding'
          ? ['showBuilding', { building: 'CB', floor: '4F', animated: false }]
          : ['focusRoom', { room: 'CB/4F/408', animated: false }]));
        const before = (await events()).length;
        await expectOk('setOccupancy', { rooms: cb4 });
        await extra(`then-occupancy-${name}`);
        const cleared = (await events()).slice(before).some(e => e.type === 'select' && e.room === null && e.building === null);
        const labels = await roomLabels();
        const inside = labels.filter(l => l.x >= 0 && l.x <= w && l.y >= 0 && l.y <= h - bottom);
        const mid = inside.length ? { x: (Math.min(...inside.map(l => l.x)) + Math.max(...inside.map(l => l.x))) / 2, y: (Math.min(...inside.map(l => l.y)) + Math.max(...inside.map(l => l.y))) / 2 } : null;
        const problems = [];
        // The whole floor is framed by showBuilding; focusRoom keeps the zoom, so a short map shows only a few rooms.
        if (flow === 'showBuilding' && inside.length < 6) problems.push(`${inside.length} room labels visible`);
        if (flow === 'showBuilding' && mid && (Math.abs(mid.x - cx) > w * .2 || Math.abs(mid.y - cy) > (h - bottom) * .2)) problems.push(`floor centre ${Math.round(mid.x)},${Math.round(mid.y)} vs ${cx},${cy}`);
        if (flow === 'focusRoom') {
          const r = labels.find(l => l.text === '408');
          if (!r || Math.abs(r.x - cx) > 30 || Math.abs(r.y - cy) > 30) problems.push(`408 at ${r ? `${Math.round(r.x)},${Math.round(r.y)}` : 'nowhere'} vs ${cx},${cy}`);
          if (cleared) problems.push('the selection was cleared');
        }
        matrix.push(`${problems.length ? 'FAIL' : 'ok  '} ${name} (${inside.length} rooms visible${mid ? `, centre ${Math.round(mid.x)},${Math.round(mid.y)} vs ${cx},${cy}` : ''})${problems.length ? `: ${problems.join('; ')}` : ''}`);
        if (problems.length) failures.push(`${name}: ${problems.join('; ')}`);
      }
    }
  }
  console.log(matrix.join('\n'));

  // The app's map area (402×430): facility icons show in the default single-floor framing, no zooming needed.
  await setFrame(402, 430);
  // The app's insets there: its floor list covers the right 64 pt (CB 4F's whole-floor framing is then ~2.5 px/m).
  await expectOk('configure', { insets: { top: 0, right: 64, bottom: 0, left: 0 } });
  for (const [bld, fl] of [['CB', '4F'], ['GH', '1F']]) {
    await expectOk('showBuilding', { building: bld, floor: fl, animated: false });
    await shot(`7-app-402x430-${bld}-${fl}`);
    const n = await frame.locator('.label.fac').evaluateAll(els => els.filter(e => getComputedStyle(e).visibility !== 'hidden' && Number(getComputedStyle(e).opacity) > .5).length);
    console.log(`facility icons at 402x430 default ${bld} ${fl}: ${n}`);
    if (n < 4) failures.push(`402x430 ${bld} ${fl}: only ${n} facility icons in the default framing`);
  }
  // facilityStyle 'muted' is a page style (no rebuild); the engine publishes the relative zoom for it.
  await expectOk('configure', { facilityStyle: 'muted' });
  const mutedState = await frame.locator('html').evaluate(h => ({ cls: h.className, zoom: getComputedStyle(h.querySelector('.indoor-map')).getPropertyValue('--im-zoom') }));
  console.log('muted', JSON.stringify(mutedState));
  if (!/fac-muted/.test(mutedState.cls) || !mutedState.zoom) failures.push(`facilityStyle muted not applied: ${JSON.stringify(mutedState)}`);
  await shot('8-app-402x430-GH-1F-muted');
  await expectOk('configure', { facilityStyle: 'full', insets: { top: 0, right: 0, bottom: 0, left: 0 } });
  await setFrame(390, 844);
  await expectOk('configure', { insets: { top: 0, right: 0, bottom: 0, left: 0 } });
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

  // Data is untrusted: names, short names, shortEn, room numbers and space names carrying markup must show as text
  // and never run. A fake campus (one building, one floor) is served to the embed page through ?data=.
  {
    const P = '<img src=x onerror="window.__pwned=1">';
    const sq = (x, y, s) => [[[[x, y], [x + s, y], [x + s, y + s], [x, y + s], [x, y]]]];
    const files = {
      'current.json': { schema_version: 1, revision: 1, manifest: 'manifest.f.json' },
      'manifest.f.json': { files: { 'buildings.json': { path: 'buildings.f.json' }, 'indoor/X/1F.json': { path: 'indoor/X/1F.f.json' } } },
      'buildings.f.json': { schema_version: 1, frame: { crs: 'EPSG:3826', origin: [302800, 2770400], unit: 'cm' }, buildings: [
        { id: 'X', name: `大樓${P}`, short: `簡${P}`, shortEn: `En${P}`, campus: 'A', entrance: { bearing: 0, verified: true }, floors: ['1F'], outline: sq(0, 0, 4000) },
      ] },
      'indoor/X/1F.f.json': { schema_version: 1, building: 'X', floor: '1F', spaces: [
        { id: 'X/1F/a', c: '001', n: `1${P}`, t: `教室${P}`, g: sq(200, 200, 1200) },
        { id: 'X/1F/b', c: '501', t: `男廁${P}`, g: sq(1600, 200, 600) },
        { id: 'X/1F/c', c: '010', t: `餐廳${P}`, g: sq(2400, 200, 1200) },
        { id: 'X/1F/d', c: '505', t: `走道${P}`, g: sq(200, 1600, 3400) },
      ] },
    };
    const p2 = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    p2.on('pageerror', e => failures.push(`untrusted page error: ${e.message}`));
    await p2.route('**/fake-data/**', route => {
      const key = new URL(route.request().url()).pathname.replace(/^\/fake-data\//, '');
      if (files[key]) route.fulfill({ contentType: 'application/json', body: JSON.stringify(files[key]) });
      else route.fulfill({ status: 404, body: '' });
    });
    await p2.route('**/x', route => { failures.push('the injected <img> was requested'); route.fulfill({ status: 404, body: '' }); });
    await p2.goto(`${base}/embed/index.html?data=/fake-data`);
    await p2.waitForFunction(() => window.ntutboxMap, null, { timeout: 20000 });
    await p2.waitForTimeout(1500);
    const texts = new Set();
    const collect = async () => { for (const t of await p2.$$eval('.label', els => els.map(e => e.textContent))) texts.add(t); };
    for (const locale of ['zh-Hant', 'zh-Hans', 'en']) {
      await p2.evaluate(l => window.ntutboxMap.configure({ locale: l }), locale);
      await p2.evaluate(() => window.ntutboxMap.showCampus({ animated: false }));
      await p2.waitForTimeout(600);
      await collect();
      await p2.evaluate(() => window.ntutboxMap.showBuilding({ building: 'X', floor: null, animated: false }));
      await p2.waitForTimeout(600);
      await collect();
      await p2.evaluate(() => window.ntutboxMap.showBuilding({ building: 'X', floor: '1F', animated: false }));
      await p2.waitForTimeout(800);
      await collect();
    }
    const pwned = await p2.evaluate(() => window.__pwned);
    const imgs = await p2.$$eval('img', els => els.length);
    const literal = [...texts].filter(t => t.includes(P));
    console.log('untrusted data: labels with the payload as text', JSON.stringify(literal), 'img elements', imgs, '__pwned', pwned);
    if (pwned !== undefined) failures.push('injected markup ran (__pwned set)');
    if (imgs) failures.push(`${imgs} <img> element(s) in the page`);
    for (const want of [`簡${P}`, `En${P}`, `1${P}`]) if (!literal.includes(want)) failures.push(`label "${want}" not shown literally`);
    await p2.close();
  }

  // The app's map (402×430, right 64 for its floor list, bottom half under the panel), empty-room mode (muted):
  // a single floor is framed on its own spaces, every facility icon shows at 80 % size, full size zoomed in.
  {
    const W = 402, H = 430, R = 64, BOT = 215;
    const p3 = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 3 });
    p3.on('pageerror', e => failures.push(`app-size page error: ${e.message}`));
    await p3.goto(`${base}/embed/index.html?debug`);
    await p3.waitForFunction(() => window.ntutboxMap && window.__indoorDebug, null, { timeout: 20000 });
    await p3.addStyleTag({ content: '.indoor-map-debug{display:none!important}' });
    await p3.evaluate(([r, b]) => window.ntutboxMap.configure({ colorScheme: 'light', locale: 'zh-Hant', facilityStyle: 'muted', insets: { top: 0, right: r, bottom: b, left: 0 } }), [R, BOT]);
    const measure = () => p3.evaluate(([b, f]) => {
      const { layer, camera } = window.__indoorDebug;
      const root = document.querySelector('.indoor-map'), w = root.clientWidth, h = root.clientHeight;
      const box = layer.floorSpacesBox(b, f);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let i = 0; i < 8; i++) {
        const v = box.min.clone().set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).project(camera);
        const sx = (v.x + 1) / 2 * w, sy = (1 - v.y) / 2 * h;
        x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
      }
      const icons = [...document.querySelectorAll('.label.fac')].filter(e => getComputedStyle(e).visibility !== 'hidden' && Number(getComputedStyle(e).opacity) > .5);
      return { pxm: h / ((camera.top - camera.bottom) / camera.zoom), rect: [x0, y0, x1, y1].map(Math.round), icons: icons.length, scale: icons[0] ? getComputedStyle(icons[0]).scale : null };
    }, ['CB', '4F']);
    await p3.evaluate(() => window.ntutboxMap.showBuilding({ building: 'CB', floor: '4F', animated: false }));
    await p3.waitForTimeout(1500);
    const std = await measure();
    await p3.screenshot({ path: join(outDir, '9-app-402x430-CB-4F-muted-standard.png') });
    for (let i = 0; i < 3; i++) { await p3.evaluate(() => document.querySelector('canvas').dispatchEvent(new WheelEvent('wheel', { deltaY: -160, clientX: 169, clientY: 107, bubbles: true, cancelable: true }))); await p3.waitForTimeout(80); }
    await p3.waitForTimeout(1500);
    const zoomed = await measure();
    await p3.screenshot({ path: join(outDir, '9-app-402x430-CB-4F-muted-zoomed.png') });
    console.log('CB 4F at 402x430 (right 64, bottom 215)', JSON.stringify({ std, zoomed }));
    const [x0, y0, x1, y1] = std.rect, aw = W - R, ah = H - BOT;
    if (x0 < 0 || y0 < 0 || x1 > aw || y1 > ah) failures.push(`CB 4F spaces not inside the visible area: ${std.rect} (visible ${aw}×${ah})`);
    if ((x1 - x0) < .8 * aw && (y1 - y0) < .8 * ah) failures.push(`CB 4F spaces fill only ${Math.round(x1 - x0)}×${Math.round(y1 - y0)} of ${aw}×${ah}`);
    if (std.icons < 6) failures.push(`CB 4F standard framing: ${std.icons} facility icons`);
    if (Math.abs(parseFloat(std.scale) - .8) > .02) failures.push(`muted icons at the standard framing are scale ${std.scale}, not 0.8`);
    if (Math.abs(parseFloat(zoomed.scale) - 1) > .02) failures.push(`muted icons zoomed in are scale ${zoomed.scale}, not 1`);

    // Zooming in never hides a shown label and shows it again (GB 1F: the lift beside 103B used to blink out).
    await p3.evaluate(() => window.ntutboxMap.showBuilding({ building: 'GB', floor: '1F', animated: false }));
    await p3.waitForTimeout(1500);
    const lift = await p3.$$eval('.label.fac-elevator', els => {
      const el = els.find(e => getComputedStyle(e).visibility !== 'hidden' && Number(getComputedStyle(e).opacity) > .5);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    const trace = [];
    if (!lift) failures.push('GB 1F: no lift icon at the standard framing');
    else {
      for (let i = 0; i < 14; i++) {
        await p3.evaluate(([x, y]) => document.querySelector('canvas').dispatchEvent(new WheelEvent('wheel', { deltaY: -40, clientX: x, clientY: y, bubbles: true, cancelable: true })), [lift.x, lift.y]);
        await p3.waitForTimeout(300);
        trace.push(await p3.evaluate(([x, y]) => {
          const zoom = getComputedStyle(document.querySelector('.indoor-map')).getPropertyValue('--im-zoom');
          const near = [...document.querySelectorAll('.label.fac-elevator')].map(e => ({ e, r: e.getBoundingClientRect() }))
            .sort((a, b) => Math.hypot(a.r.x + a.r.width / 2 - x, a.r.y + a.r.height / 2 - y) - Math.hypot(b.r.x + b.r.width / 2 - x, b.r.y + b.r.height / 2 - y))[0];
          const cs = getComputedStyle(near.e);
          return [zoom, cs.visibility !== 'hidden' && Number(cs.opacity) > .5 ? 1 : 0];
        }, [lift.x, lift.y]));
      }
      console.log('GB 1F lift while zooming in', JSON.stringify(trace));
      const v = trace.map(t => t[1]);
      if (v.some((x, i) => i > 0 && x === 1 && v.slice(0, i).includes(0)) || v[0] === 0) failures.push(`GB 1F lift flickers while zooming: ${JSON.stringify(trace)}`);
    }

    // Empty-room mode: free / soon room numbers first, shrunk before hidden (CB 4F: 428 and 429 side by side).
    const { parsePeriods, slotAt, buildOccupancy } = await import('../../dev/course-occupancy.js');
    const periods = parsePeriods(JSON.parse(await readFile(new URL('../../dev/fixtures/periods-115-1.json', import.meta.url), 'utf8')));
    const termRooms = JSON.parse(await readFile(new URL('../../dev/fixtures/rooms-115-1.json', import.meta.url), 'utf8'));
    const occ = Object.fromEntries([...buildOccupancy(termRooms, periods, slotAt(periods, 3, '3')).map].map(([k, r]) => [k, r.status]));
    await p3.evaluate(r => window.ntutboxMap.setOccupancy({ rooms: r }), occ);
    await p3.evaluate(() => window.ntutboxMap.showBuilding({ building: 'CB', floor: '4F', animated: false }));
    await p3.waitForTimeout(1500);
    await p3.screenshot({ path: join(outDir, '9-app-402x430-CB-4F-occupancy.png') });
    const nums = await p3.$$eval('.label', els => Object.fromEntries(els.filter(e => /^42[89]$/.test(e.textContent))
      .map(e => [e.textContent, { shown: getComputedStyle(e).visibility !== 'hidden' && Number(getComputedStyle(e).opacity) > .5, scale: e.style.scale || '1', kind: e.className }])));
    console.log('CB 4F 428/429', JSON.stringify(nums), 'statuses', occ['CB/4F/428'], occ['CB/4F/429']);
    for (const n of ['428', '429']) if (!nums[n]?.shown) failures.push(`CB 4F room ${n} is hidden at the standard framing: ${JSON.stringify(nums)}`);
    await p3.close();
  }

  // Places bridge (focusPlace, fitPlaces, setMarkers, selectable, select.place, capabilities) at the app's size.
  {
    const W = 402, H = 430, R = 64;
    const p4 = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 3 });
    p4.on('pageerror', e => failures.push(`places page error: ${e.message}`));
    const got = [];
    await p4.exposeFunction('__ntutboxMapEvent', m => got.push(m));
    await p4.addInitScript(() => { window.webkit = { messageHandlers: { ntutboxMap: { postMessage: m => window.__ntutboxMapEvent(m) } } }; });
    await p4.goto(`${base}/embed/index.html`);
    await p4.waitForFunction(() => window.ntutboxMap, null, { timeout: 20000 });
    await p4.waitForTimeout(1500);
    const pcall = (m, a) => p4.evaluate(([m, a]) => window.ntutboxMap[m](a), [m, a]);
    const pok = async (m, a) => { const r = await pcall(m, a); if (!r?.ok) failures.push(`${m}(${JSON.stringify(a).slice(0, 80)}) → ${JSON.stringify(r)}`); return r; };
    const visible = sel => p4.$$eval(sel, els => els.filter(e => getComputedStyle(e).visibility !== 'hidden' && Number(getComputedStyle(e).opacity) > .5)
      .map(e => { const r = e.getBoundingClientRect(); return { text: e.textContent, cls: e.className, x: r.x + r.width / 2, y: r.y + r.height / 2 }; }));
    const PDIR = '/tmp/places-bridge';
    await mkdir(PDIR, { recursive: true });
    const pshot = name => p4.screenshot({ path: join(PDIR, `${name}.png`) });

    const ready = got.find(e => e.type === 'ready');
    for (const c of ['focusPlace', 'fitPlaces', 'markers', 'markers.target', 'markers.sequence', 'markers.result', 'markers.muted', 'selectable', 'select.place']) {
      if (!ready?.capabilities?.includes(c)) failures.push(`ready lacks capability ${c}`);
    }
    await pok('configure', { insets: { top: 0, right: R, bottom: 0, left: 0 } });
    await pok('setMarkers', { group: 'classes', markers: [
      { id: 'c1', place: 'HR', style: 'sequence', label: '1' },
      { id: 'c2', place: 'A3T/4F/402', style: 'sequence', label: '2' },
      { id: 'done', place: 'CB', style: 'muted', label: '0' },
      { id: 'gate', place: { at: [113000, 20000] }, style: 'target' },
    ] });
    await p4.waitForTimeout(800);
    await pshot('1-campus-markers');
    const seq = (await visible('.label.marker-sequence')).map(m => m.text).sort();
    const pins = await visible('.label.marker-target');
    console.log('campus markers: sequence', JSON.stringify(seq), 'target pins', pins.length);
    if (seq.join() !== '1,2') failures.push(`campus sequence markers ${JSON.stringify(seq)}`);
    if (pins.length !== 1) failures.push(`outdoor target marker: ${pins.length} shown`);

    // Two buildings far apart: the campus frames both (宏裕 top-left, 三教 lower down), inside the visible area.
    await pok('fitPlaces', { places: ['HR', 'A3T'], animated: false });
    await p4.waitForTimeout(1200);
    await pshot('2-fitPlaces-HR-A3T');
    const names = await visible('.label.building, .label.selected-building');
    const inView = n => names.some(l => l.text === n && l.x > 0 && l.x < W - R && l.y > 0 && l.y < H);
    console.log('fitPlaces HR+A3T labels', JSON.stringify(names.map(l => l.text)));
    if (!inView('宏裕') || !inView('三教')) failures.push(`fitPlaces HR+A3T does not show both: ${JSON.stringify(names.map(l => [l.text, Math.round(l.x), Math.round(l.y)]))}`);
    const shownNames = names.filter(l => l.x > 0 && l.x < W - R && l.y > 0 && l.y < H).length;
    console.log('fitPlaces: building names in view', shownNames, 'of', names.length);
    if (shownNames >= names.length) failures.push(`fitPlaces HR+A3T shows the whole campus (${shownNames} names): not zoomed in on the two`);

    // A point outdoors: the campus centred on it.
    await pok('focusPlace', { place: { at: [113000, 20000] }, animated: false });
    await p4.waitForTimeout(1200);
    await pshot('3-focusPlace-point');
    const pin = (await visible('.label.marker-target'))[0];
    if (!pin || Math.hypot(pin.x - (W - R) / 2, pin.y + 14 - H / 2) > 8) failures.push(`focusPlace point: the pin is at ${JSON.stringify(pin)}`);

    // The app's case (main gate, a bottom panel over half the map): centred in the visible area above the panel, not
    // zoomed in too far, and no building highlighted by the framing.
    await pok('configure', { insets: { top: 0, right: 0, bottom: 215, left: 0 } });
    await pok('setMarkers', { group: 'classes', markers: null }); // only the gate pin on screen
    await pok('setMarkers', { group: 'gate', markers: [{ id: 'g', place: { at: [122410, 15070] }, style: 'target' }] });
    const beforeGate = got.length;
    await pok('focusPlace', { place: { at: [122410, 15070] }, animated: true });
    await p4.waitForTimeout(1800);
    await pshot('3b-focusPlace-gate-bottom-panel');
    const gate = (await visible('.label.marker-target'))[0];
    const picked = await visible('.label.selected-building');
    const gateSelects = got.slice(beforeGate).filter(e => e.type === 'select' && e.building);
    console.log('gate with a bottom panel: pin', JSON.stringify(gate), 'visible centre', W / 2, (H - 215) / 2, 'highlighted', JSON.stringify(picked.map(l => l.text)));
    // The pin (28 px tall) stands on its point: its box centre is 14 px above the tip.
    if (!gate || Math.abs(gate.x - W / 2) > 6 || Math.abs(gate.y + 14 - (H - 215) / 2) > 6) failures.push(`focusPlace point with a bottom panel: pin at ${JSON.stringify(gate)}`);
    if (picked.length || gateSelects.length) failures.push(`focusPlace point highlighted a building: ${JSON.stringify({ picked: picked.map(l => l.text), gateSelects })}`);
    await pok('setMarkers', { group: 'gate', markers: null });
    await pok('configure', { insets: { top: 0, right: R, bottom: 0, left: 0 } });

    // A research room (not a classroom): its floor, selected and centred, no select echo; only door numbers on the map.
    const before = got.length;
    await pok('focusPlace', { place: 'CB/4F/402', animated: false });
    await pok('setMarkers', { group: 'search', markers: [{ id: 'r', place: 'CB/4F/402', style: 'result' }] });
    await p4.waitForTimeout(1500);
    await pshot('4-focusPlace-CB-4F-402');
    // The pin on a space of a single floor (the found room): its tip on the room, at the visible centre after focusPlace.
    await pok('setMarkers', { group: 'found', markers: [{ id: 't', place: 'CB/4F/402', style: 'target' }] });
    await p4.waitForTimeout(600);
    await pshot('6-target-on-space-CB-4F-402');
    const onSpace = (await visible('.label.marker-target'))[0];
    if (!onSpace || Math.hypot(onSpace.x - (W - R) / 2, onSpace.y + 14 - H / 2) > 12) failures.push(`target pin on CB/4F/402 at ${JSON.stringify(onSpace)}`);
    // The same room is also a search result (group 'search'): one marker per place, the pin wins.
    const resultsThere = (await visible('.label.marker-result')).length;
    if (resultsThere) failures.push(`CB/4F/402 shows a result dot under its target pin (${resultsThere})`);
    await pok('setMarkers', { group: 'found', markers: null });
    const lastView = got.filter(e => e.type === 'view').at(-1);
    if (lastView?.building !== 'CB' || lastView?.floor !== '4F') failures.push(`focusPlace CB/4F/402 ended at ${JSON.stringify(lastView)}`);
    if (got.slice(before).some(e => e.type === 'select' && e.place)) failures.push('focusPlace echoed a select');
    const dot = (await visible('.label.marker-result'))[0];
    if (!dot || Math.hypot(dot.x - (W - R) / 2, dot.y - H / 2) > 40) failures.push(`focusPlace CB/4F/402 not centred: ${JSON.stringify(dot)}`);
    const texts = (await visible('.label')).map(l => l.text);
    const odd = texts.filter(t => !/^[0-9A-Za-z-]*$/.test(t) && !['stairs', 'elevator', 'restroom', 'water', 'shop', '正門', 'Entrance', '正门'].includes(t));
    console.log('CB 4F labels', JSON.stringify(texts));
    if (odd.length) failures.push(`labels other than door numbers on CB 4F: ${JSON.stringify(odd)}`);

    // selectable: a tap on the research room selects nothing for 'classrooms', and reports place for 'named'.
    await pok('setSelection', { room: null });
    const tapAt = async () => { const n = got.length; await p4.mouse.click(dot.x, dot.y); await p4.waitForTimeout(500); return got.slice(n).filter(e => e.type === 'select'); };
    const asClassrooms = await tapAt();
    await pok('configure', { selectable: 'named' });
    const asNamed = await tapAt();
    console.log('tap on CB/4F/402: classrooms', JSON.stringify(asClassrooms), 'named', JSON.stringify(asNamed));
    if (asClassrooms.some(e => e.place || e.room)) failures.push(`selectable classrooms selected a research room: ${JSON.stringify(asClassrooms)}`);
    if (!asNamed.some(e => e.place === 'CB/4F/402' && e.room === null)) failures.push(`selectable named: tap gave ${JSON.stringify(asNamed)}`);
    await pshot('5-selectable-named-tap');
    await pok('configure', { selectable: 'classrooms' });
    await p4.close();
  }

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
