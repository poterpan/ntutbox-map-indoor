// Bridge v1 against a fake engine: argument checks, how each method drives createIndoorMap's API, and which
// events reach the app. The real engine is exercised by tests/visual/embed-shots.mjs (WebGL).
import test from 'node:test';
import assert from 'node:assert/strict';
import { BRIDGE_MINOR, BridgeArgumentError, CAPABILITIES, createBridge, normalizeOccupancy } from '../embed/src/bridge.js';

const CAMPUS = {
  buildingIndex: { buildings: [{ buildingId: 'A3T', floorIds: ['1F', '2F', '3F'] }, { buildingId: 'CB', floorIds: ['1F', '4F'] }] },
  buildings: { A3T: { name: '第三教學大樓', short: '三教' }, CB: { name: '綜合科館', short: '綜科' } },
};
const VIEW = { campus: 'campus', overview: 'overview', floor: 'floor' };

function fakeEngine({ refuse = 0 } = {}) {
  const maps = [];
  const createMap = (container, opts) => {
    const state = { view: VIEW[opts.initialView] ?? 'overview', building: opts.initialBuilding, floor: null, selected: null, rotated: false };
    const calls = [];
    let refusals = refuse;
    const info = () => ({ view: state.view, building: state.building, floor: state.floor, rotated: state.rotated, floors: [] });
    const map = {
      opts, calls, state, destroyed: false,
      ready: Promise.resolve().then(() => opts.onViewChange(info())),
      setView: async v => {
        calls.push(['setView', v]);
        if (refusals > 0) { refusals--; return false; }
        if (v.building && !opts.buildings[v.building]) return false;
        state.view = v.view; state.building = v.building ?? state.building; state.floor = v.view === 'floor' ? v.floor : null;
        if (state.selected && state.view !== 'floor') { state.selected = null; opts.onRoomSelect(null); }
        opts.onViewChange(info());
        return true;
      },
      selectRoom: async (key, o) => {
        calls.push(['selectRoom', key, o]);
        const [b, f, n] = key.split('/');
        if (state.view !== 'floor' || state.building !== b || state.floor !== f) await map.setView({ building: b, view: 'floor', floor: f });
        if (n === '999') return false;
        state.selected = key;
        opts.onRoomSelect({ key, buildingId: b });
        return true;
      },
      setOccupancy: o => { calls.push(['setOccupancy', o]); if (state.selected) opts.onRoomSelect({ key: state.selected, buildingId: state.building }); },
      clearSelection: () => { calls.push(['clearSelection']); if (state.selected) { state.selected = null; opts.onRoomSelect(null); } },
      highlightBuilding: id => {
        calls.push(['highlightBuilding', id]);
        if (state.view !== 'campus' || (id && !opts.buildings[id])) return false;
        opts.onCampusFocus(id ? { buildingId: id, name: id, via: 'host' } : null);
        return true;
      },
      refreshInsets: () => calls.push(['refreshInsets']),
      refit: async o => { calls.push(['refit', o]); return true; },
      spaceKey: (b, id) => (id.endsWith('/999') ? null : id),
      focusPoint: async (at, o) => { calls.push(['focusPoint', at, o]); state.view = 'campus'; opts.onViewChange(info()); return true; },
      fitCampus: async (spec, o) => { calls.push(['fitCampus', spec, o]); state.view = 'campus'; opts.onViewChange(info()); return true; },
      setMarkers: list => calls.push(['setMarkers', list]),
      resetHeading: o => { calls.push(['resetHeading', o]); state.rotated = false; opts.onViewChange(info()); },
      rotate: () => { state.rotated = true; opts.onViewChange(info()); }, // a two-finger twist
      getView: info,
      destroy: () => { map.destroyed = true; },
      // what a user's tap does inside the engine
      tapRoom: key => { state.selected = key; opts.onRoomSelect({ key, buildingId: key.split('/')[0] }); },
      tapCampus: id => opts.onCampusFocus(id ? { buildingId: id, name: id, via: 'tap' } : null),
    };
    maps.push(map);
    return map;
  };
  return { createMap, maps };
}

function setup({ load = async () => CAMPUS, createMap, refuse } = {}) {
  const engine = fakeEngine({ refuse });
  const posted = [];
  const optionsSeen = [];
  const bridge = createBridge({
    container: {},
    source: { load },
    createMap: createMap ?? engine.createMap,
    optionsFor: (config, data) => { optionsSeen.push(config); return { buildings: data.buildings, palette: config.colorScheme }; },
    post: m => posted.push(m),
    versions: { bundleVersion: '1.20261211.50309', engineVersion: '0.13.0' },
    config: { colorScheme: 'light', locale: 'zh-Hant', insets: { top: 0, right: 0, bottom: 0, left: 0 } },
    frame: cb => setImmediate(cb),
    timing: { retryMs: 200, retryIntervalMs: 5 },
  });
  return { bridge, api: bridge.api, posted, engine, optionsSeen, map: () => engine.maps.at(-1) };
}

test('start: ready after the first frame, then the campus view', async () => {
  const { bridge, posted, map } = setup();
  await bridge.start();
  assert.deepEqual(posted, [
    { type: 'ready', bundleVersion: '1.20261211.50309', engineVersion: '0.13.0', bridgeMajor: 1, bridgeMinor: BRIDGE_MINOR, capabilities: [...CAPABILITIES] },
    { type: 'view', level: 'campus', rotated: false },
  ]);
  assert.equal(map().opts.initialView, 'campus');
  assert.equal(map().opts.initialBuilding, 'A3T');
  assert.equal(map().opts.tapEmptyToExit, true);
});

test('campus data unreachable: ready (the page is fine), a non-fatal error, and the next command retries', async () => {
  let fail = true;
  const { bridge, api, posted } = setup({ load: async () => { if (fail) throw new Error('offline'); return CAMPUS; } });
  await bridge.start();
  assert.equal(posted[0].type, 'ready');
  assert.deepEqual(posted[1], { type: 'error', code: 'data-unavailable', message: 'offline', fatal: false });
  fail = false;
  assert.deepEqual(await api.showBuilding({ building: 'CB' }), { ok: true });
  assert.deepEqual(posted.slice(2).map(m => m.level), ['campus', 'building']);
});

test('ready does not wait for the data; a configure sent meanwhile needs no rebuild', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const { bridge, api, posted, engine, map } = setup({ load: async () => { await gate; return CAMPUS; } });
  const started = bridge.start();
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(posted.map(m => m.type), ['ready']);
  const configured = api.configure({ colorScheme: 'dark', locale: 'en', insets: { bottom: 200 } });
  const shown = api.showBuilding({ building: 'CB' });
  release();
  await started;
  assert.deepEqual(await configured, { ok: true });
  assert.deepEqual(await shown, { ok: true });
  assert.equal(engine.maps.length, 1, 'built once, already with the new config');
  assert.equal(map().opts.palette, 'dark');
  assert.deepEqual(posted.map(m => m.level ?? m.type), ['ready', 'campus', 'building']);
});

test('an exception while drawing the data is not fatal (data-error), nor while preparing it', async () => {
  const engine = fakeEngine();
  const drawing = setup({ createMap: (c, o) => { const m = engine.createMap(c, o); m.ready = Promise.reject(new TypeError('bad polygon')); return m; } });
  await drawing.bridge.start();
  assert.deepEqual(drawing.posted.map(m => [m.type, m.code, m.fatal]), [['ready', undefined, undefined], ['error', 'data-error', false]]);
  const preparing = setup({ load: async () => ({ ...CAMPUS, buildings: null }) });
  await preparing.bridge.start();
  assert.deepEqual(preparing.posted.map(m => [m.type, m.code, m.fatal]), [['ready', undefined, undefined], ['error', 'data-error', false]]);
});

test('an engine that cannot start is fatal (after ready); missing WebGL is not fatal', async () => {
  const broken = setup({ createMap: () => { throw new TypeError('x is not a function'); } });
  await broken.bridge.start();
  assert.deepEqual(broken.posted.map(m => [m.type, m.code, m.fatal]), [['ready', undefined, undefined], ['error', 'mount-failed', true]]);
  const noGl = setup({ createMap: () => { throw new Error('Error creating WebGL context.'); } });
  await noGl.bridge.start();
  assert.deepEqual(noGl.posted.map(m => [m.type, m.code, m.fatal]), [['ready', undefined, undefined], ['error', 'webgl-unavailable', false]]);
});

test('showCampus / showBuilding drive setView; unknown ids are reported, bad arguments reject', async () => {
  const { bridge, api, posted, map } = setup();
  await bridge.start();
  assert.deepEqual(await api.showBuilding({ building: 'A3T', floor: null, animated: false }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['setView', { building: 'A3T', view: 'overview', floor: null, animate: false }]);
  assert.deepEqual(await api.showBuilding({ building: 'A3T', floor: '2F' }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['setView', { building: 'A3T', view: 'floor', floor: '2F', animate: true }]);
  assert.deepEqual(await api.showCampus({ animated: false }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['setView', { view: 'campus', animate: false }]);
  assert.deepEqual(await api.showBuilding({ building: 'ZZ' }), { ok: false, code: 'unknown-building' });
  assert.deepEqual(await api.showBuilding({ building: 'A3T', floor: '9F' }), { ok: false, code: 'unknown-floor' });
  await assert.rejects(api.showBuilding({}), BridgeArgumentError);
  await assert.rejects(api.showBuilding({ building: 'A3T', animated: 'yes' }), /animated must be a boolean/);
  await assert.rejects(api.showCampus('now'), BridgeArgumentError);
  assert.deepEqual(posted.filter(m => m.type === 'view').map(m => [m.level, m.building, m.floor]), [
    ['campus', undefined, undefined], ['building', 'A3T', undefined], ['floor', 'A3T', '2F'], ['campus', undefined, undefined],
  ]);
});

test('a command refused during a flight is retried until the engine accepts it', async () => {
  const { bridge, api, map } = setup({ refuse: 2 });
  await bridge.start();
  assert.deepEqual(await api.showBuilding({ building: 'CB' }), { ok: true });
  assert.equal(map().calls.filter(c => c[0] === 'setView').length, 3);
});

test('focusRoom: flies, centres and selects without echoing a select; taps do echo', async () => {
  const { bridge, api, posted, map } = setup();
  await bridge.start();
  assert.deepEqual(await api.focusRoom({ room: 'CB/4F/414', animated: false }), { ok: true });
  assert.deepEqual(map().calls.find(c => c[0] === 'selectRoom'), ['selectRoom', 'CB/4F/414', { animate: false, center: true }]);
  assert.equal(posted.filter(m => m.type === 'select').length, 0);
  assert.deepEqual(posted.at(-1), { type: 'view', level: 'floor', building: 'CB', floor: '4F', rotated: false });
  map().tapRoom('CB/4F/415');
  assert.deepEqual(posted.at(-1), { type: 'select', room: 'CB/4F/415', building: 'CB', place: null });
  assert.deepEqual(await api.focusRoom({ room: 'CB/4F/999' }), { ok: false, code: 'unknown-room' });
  assert.deepEqual(await api.focusRoom({ room: 'CB/9F/1' }), { ok: false, code: 'unknown-floor' });
  await assert.rejects(api.focusRoom({ room: 'CB-4F-414' }), BridgeArgumentError);
});

test('campus taps select a building; leaving the campus is not a tap', async () => {
  const { bridge, api, posted, map } = setup();
  await bridge.start();
  map().tapCampus('CB');
  assert.deepEqual(posted.at(-1), { type: 'select', room: null, building: 'CB' });
  map().tapCampus(null);
  assert.deepEqual(posted.at(-1), { type: 'select', room: null, building: null });
  map().tapCampus('A3T');
  await api.showBuilding({ building: 'A3T' });
  map().tapCampus(null); // the engine clears its campus card after the flight
  assert.deepEqual(posted.filter(m => m.type === 'select').map(m => m.building), ['CB', null, 'A3T']);
});

test('setOccupancy passes a Map of { status }; null clears; bad statuses reject', async () => {
  const { bridge, api, map } = setup();
  await bridge.start();
  assert.equal(bridge.hasOccupancy, false);
  assert.deepEqual(await api.setOccupancy({ rooms: { 'A3T/2F/201': 'free', 'A3T/2F/?C9': 'busy' } }), { ok: true });
  const sent = map().calls.at(-1)[1];
  assert.ok(sent instanceof Map);
  assert.deepEqual([...sent], [['A3T/2F/201', { status: 'free' }], ['A3T/2F/?C9', { status: 'busy' }]]);
  assert.equal(bridge.hasOccupancy, true);
  await api.setOccupancy({ rooms: null });
  assert.equal(map().calls.at(-1)[1], null);
  await assert.rejects(api.setOccupancy({ rooms: { 'A3T/2F/201': 'empty' } }), /status of A3T\/2F\/201/);
  await assert.rejects(api.setOccupancy({}), /rooms is required/);
  assert.throws(() => normalizeOccupancy({ 'A3T 201': 'free' }), /not "building\/floor\/number"/);
});

test('setOccupancy keeps the selection without a duplicate select event', async () => {
  const { bridge, api, posted, map } = setup();
  await bridge.start();
  await api.showBuilding({ building: 'A3T', floor: '2F' });
  map().tapRoom('A3T/2F/201');
  const n = posted.length;
  await api.setOccupancy({ rooms: { 'A3T/2F/201': 'busy' } });
  assert.equal(posted.length, n);
});

test('setSelection highlights only on the shown floor; null clears without an echo', async () => {
  const { bridge, api, posted, map } = setup();
  await bridge.start();
  assert.deepEqual(await api.setSelection({ room: 'A3T/2F/201' }), { ok: false, code: 'not-visible' });
  await api.showBuilding({ building: 'A3T', floor: '2F' });
  assert.deepEqual(await api.setSelection({ room: 'A3T/2F/201' }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['selectRoom', 'A3T/2F/201', { animate: false }]);
  assert.deepEqual(await api.setSelection({ room: null }), { ok: true });
  assert.equal(posted.filter(m => m.type === 'select').length, 0);
  await assert.rejects(api.setSelection({ room: 5 }), BridgeArgumentError);
});

test('configure: insets refresh the framing; colour scheme or locale rebuilds the map where it was', async () => {
  const { bridge, api, posted, engine, map, optionsSeen } = setup();
  await bridge.start();
  await api.focusRoom({ room: 'CB/4F/414' });
  const first = map();
  assert.deepEqual(await api.configure({ insets: { bottom: 300 } }), { ok: true });
  assert.deepEqual(first.calls.at(-1), ['refreshInsets']);
  assert.deepEqual(first.opts.getInsets(), { top: 0, right: 0, bottom: 300, left: 0 });
  const before = posted.length;
  assert.deepEqual(await api.configure({ colorScheme: 'dark', locale: 'en' }), { ok: true });
  assert.equal(engine.maps.length, 2);
  assert.ok(first.destroyed);
  assert.deepEqual(optionsSeen.at(-1), { colorScheme: 'dark', locale: 'en', insets: { top: 0, right: 0, bottom: 300, left: 0 } });
  assert.equal(map().opts.palette, 'dark');
  assert.equal(map().opts.initialBuilding, 'CB');
  assert.deepEqual(map().state, { view: 'floor', building: 'CB', floor: '4F', selected: 'CB/4F/414', rotated: false });
  assert.equal(posted.length, before, 'the rebuilt map is where the app already knows it is: no events');
  assert.deepEqual(await api.configure({ colorScheme: 'dark' }), { ok: true });
  assert.equal(engine.maps.length, 2, 'same scheme: no rebuild');
  await assert.rejects(api.configure({ locale: 'fr' }), /locale must be one of/);
  await assert.rejects(api.configure({ insets: { top: -1 } }), /insets.top/);
});

test('dispose releases the engine; later calls resolve disposed', async () => {
  const { bridge, api, map } = setup();
  await bridge.start();
  assert.deepEqual(await api.dispose(), { ok: true });
  assert.ok(map().destroyed);
  assert.deepEqual(await api.showCampus({}), { ok: false, code: 'disposed' });
  assert.deepEqual(await api.dispose(), { ok: true });
});

test('rotation: view events carry rotated; resetHeading turns back (no-op when not rotated)', async () => {
  const { bridge, api, posted, map } = setup();
  await bridge.start();
  await api.showBuilding({ building: 'A3T', floor: '2F' });
  assert.deepEqual(await api.resetHeading({ animated: false }), { ok: true });
  assert.ok(!map().calls.some(c => c[0] === 'resetHeading'), 'not rotated: nothing to do');
  map().rotate();
  assert.deepEqual(posted.at(-1), { type: 'view', level: 'floor', building: 'A3T', floor: '2F', rotated: true });
  assert.deepEqual(await api.resetHeading({ animated: false }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['resetHeading', { animate: false }]);
  assert.deepEqual(posted.at(-1), { type: 'view', level: 'floor', building: 'A3T', floor: '2F', rotated: false });
  await assert.rejects(api.resetHeading({ animated: 1 }), BridgeArgumentError);
});

test('configure floorBadge: validated; switching it rebuilds like the locale does', async () => {
  const { bridge, api, engine, optionsSeen } = setup();
  await bridge.start();
  assert.deepEqual(await api.configure({ floorBadge: 'name' }), { ok: true });
  assert.equal(engine.maps.length, 2);
  assert.equal(optionsSeen.at(-1).floorBadge, 'name');
  assert.deepEqual(await api.configure({ floorBadge: 'name' }), { ok: true });
  assert.equal(engine.maps.length, 2, 'unchanged: no rebuild');
  await assert.rejects(api.configure({ floorBadge: 'none' }), /floorBadge must be one of/);
});

test('setSelection place: a building is highlighted on the campus without a select echo; null clears it', async () => {
  const { bridge, api, posted, map } = setup();
  await bridge.start();
  assert.deepEqual(await api.setSelection({ place: 'CB' }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['highlightBuilding', 'CB']);
  assert.equal(posted.filter(m => m.type === 'select').length, 0);
  map().tapCampus('A3T'); // a tap afterwards still reports
  assert.deepEqual(posted.at(-1), { type: 'select', room: null, building: 'A3T' });
  assert.deepEqual(await api.setSelection({ place: null }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['highlightBuilding', null]);
  assert.equal(posted.filter(m => m.type === 'select').length, 1);
  assert.deepEqual(await api.setSelection({ place: 'ZZ' }), { ok: false, code: 'unknown-building' });
  assert.deepEqual(await api.setSelection({ place: 'A3T/2F' }), { ok: false, code: 'unsupported-place' });
  await api.showBuilding({ building: 'A3T' });
  assert.deepEqual(await api.setSelection({ place: 'A3T' }), { ok: false, code: 'not-visible' });
  await api.showBuilding({ building: 'A3T', floor: '2F' });
  assert.deepEqual(await api.setSelection({ place: 'A3T/2F/201' }), { ok: true }, 'a room place works like room');
  await assert.rejects(api.setSelection({ room: 'A3T/2F/201', place: 'A3T' }), /either room or place/);
  await assert.rejects(api.setSelection({}), /either room or place/);
});

test('showBuilding scrollTo: passed to the engine for the overview, validated, ignored for a single floor', async () => {
  const { bridge, api, map } = setup();
  await bridge.start();
  assert.deepEqual(await api.showBuilding({ building: 'CB', scrollTo: '4F', animated: false }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['setView', { building: 'CB', view: 'overview', floor: null, animate: false, scrollTo: '4F' }]);
  assert.deepEqual(await api.showBuilding({ building: 'CB', scrollTo: '9F' }), { ok: false, code: 'unknown-floor' });
  await assert.rejects(api.showBuilding({ building: 'CB', scrollTo: 4 }), /scrollTo must be/);
  assert.deepEqual(await api.showBuilding({ building: 'CB', floor: '1F', scrollTo: '4F', animated: false }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['setView', { building: 'CB', view: 'floor', floor: '1F', animate: false }]);
});

test('showCampus frame: campus asks the engine for the whole campus; default lands on the building', async () => {
  const { bridge, api, map } = setup();
  await bridge.start();
  await api.showBuilding({ building: 'CB' });
  assert.deepEqual(await api.showCampus({ animated: false, frame: 'campus' }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['setView', { view: 'campus', animate: false, campusFrame: 'campus' }]);
  await api.showBuilding({ building: 'CB' });
  await api.showCampus({ animated: false });
  assert.deepEqual(map().calls.at(-1), ['setView', { view: 'campus', animate: false }]);
  await assert.rejects(api.showCampus({ frame: 'all' }), /frame must be/);
});

test('refit: passes animated to the engine', async () => {
  const { bridge, api, map } = setup();
  await bridge.start();
  assert.deepEqual(await api.refit({ animated: false }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['refit', { animate: false }]);
  await assert.rejects(api.refit({ animated: 'no' }), /animated must be a boolean/);
});

test('configure facilityStyle: validated, applied to the page without a rebuild', async () => {
  const seen = [];
  const engine = fakeEngine();
  const posted = [];
  const bridge = createBridge({
    container: {}, source: { load: async () => CAMPUS }, createMap: engine.createMap,
    optionsFor: (config, data) => ({ buildings: data.buildings }), post: m => posted.push(m),
    versions: { bundleVersion: '1.2.3', engineVersion: '0' },
    config: { colorScheme: 'light', locale: 'zh-Hant', insets: { top: 0, right: 0, bottom: 0, left: 0 }, facilityStyle: 'full' },
    frame: cb => setImmediate(cb), onConfig: c => seen.push(c.facilityStyle),
  });
  await bridge.start();
  assert.deepEqual(await bridge.api.configure({ facilityStyle: 'muted' }), { ok: true });
  assert.deepEqual(seen, ['muted']);
  assert.equal(engine.maps.length, 1);
  await assert.rejects(bridge.api.configure({ facilityStyle: 'loud' }), /facilityStyle must be one of/);
});

test('focusPlace: building → overview, floor → floor, space → selected and centred, point → campus; unknown places', async () => {
  const { bridge, api, posted, map } = setup();
  await bridge.start();
  assert.deepEqual(await api.focusPlace({ place: 'CB', animated: false }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['setView', { building: 'CB', view: 'overview', floor: null, animate: false }]);
  assert.deepEqual(await api.focusPlace({ place: 'A3T/2F', animated: false }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['setView', { building: 'A3T', view: 'floor', floor: '2F', animate: false }]);
  assert.deepEqual(await api.focusPlace({ place: 'CB/4F/416A', animated: false }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['selectRoom', 'CB/4F/416A', { animate: false, center: true }]);
  assert.equal(posted.filter(m => m.type === 'select').length, 0, 'a command selection is not echoed');
  assert.deepEqual(await api.focusPlace({ place: { at: [120000, -30000] }, animated: false }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['focusPoint', [120000, -30000], { animate: false }]);
  assert.deepEqual(await api.focusPlace({ place: 'CB/4F/999' }), { ok: false, code: 'unknown-place', places: ['CB/4F/999'] });
  assert.deepEqual(await api.focusPlace({ place: 'ZZ' }), { ok: false, code: 'unknown-place', places: ['ZZ'] });
  assert.deepEqual(await api.focusPlace({ place: 'poi:main-gate' }), { ok: false, code: 'unknown-place', places: ['poi:main-gate'] });
  await assert.rejects(api.focusPlace({ place: { at: [1] } }), /at: \[x, y\]/);
  await assert.rejects(api.focusPlace({ place: 'A3T//1' }), /empty segment/);
});

test('fitPlaces: one floor, one building, several buildings or points', async () => {
  const { bridge, api, map } = setup();
  await bridge.start();
  assert.deepEqual(await api.fitPlaces({ places: ['A3T/2F/201', 'A3T/2F/202'], animated: false }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['setView', { building: 'A3T', view: 'floor', floor: '2F', animate: false }]);
  assert.deepEqual(await api.fitPlaces({ places: ['CB/4F/414', 'CB/1F/101'], animated: false }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['setView', { building: 'CB', view: 'overview', floor: null, animate: false, scrollTo: '4F' }]);
  assert.deepEqual(await api.fitPlaces({ places: ['CB/4F/414', 'A3T/2F/201', { at: [1, 2] }], animated: false }), { ok: true });
  assert.deepEqual(map().calls.at(-1), ['fitCampus', { buildings: ['CB', 'A3T'], points: [[1, 2]] }, { animate: false }]);
  assert.deepEqual(await api.fitPlaces({ places: ['A3T', 'XX', 'A3T/9F'] }), { ok: false, code: 'unknown-place', places: ['XX', 'A3T/9F'] });
  await assert.rejects(api.fitPlaces({ places: [] }), /non-empty array/);
});

test('setMarkers: groups replace independently, survive a rebuild; styles, labels and the limit are checked', async () => {
  const { bridge, api, engine, map } = setup();
  await bridge.start();
  assert.deepEqual(await api.setMarkers({ group: 'classes', markers: [
    { id: 'a', place: 'CB/4F/414', style: 'sequence', label: '1' },
    { id: 'b', place: 'A3T', style: 'sequence', label: '2' },
  ] }), { ok: true });
  assert.deepEqual(await api.setMarkers({ markers: [{ id: 'gate', place: { at: [5, 6] }, style: 'target' }] }), { ok: true });
  assert.deepEqual(map().calls.at(-1)[1].map(m => [m.id, m.style, m.label, m.building, m.floor, m.spaceId, m.at]), [
    ['classes:a', 'sequence', '1', 'CB', '4F', 'CB/4F/414', null],
    ['classes:b', 'sequence', '2', 'A3T', null, null, null],
    ['default:gate', 'target', '', null, null, null, [5, 6]],
  ]);
  await api.configure({ colorScheme: 'dark' });
  assert.equal(engine.maps.length, 2);
  assert.equal(map().calls.find(c => c[0] === 'setMarkers')?.[1].length, 3, 'a rebuilt map gets the markers back');
  assert.deepEqual(await api.setMarkers({ group: 'classes', markers: null }), { ok: true });
  assert.deepEqual(map().calls.at(-1)[1].map(m => m.id), ['default:gate']);
  await assert.rejects(api.setMarkers({ markers: [{ id: 'x', place: 'CB', style: 'star' }] }), /style must be one of/);
  await assert.rejects(api.setMarkers({ markers: [{ id: 'x', place: 'CB', style: 'sequence', label: '1234' }] }), /at most 3/);
  assert.deepEqual(await api.setMarkers({ markers: [{ id: 'x', place: 'QQ/1F', style: 'result' }] }), { ok: false, code: 'unknown-place', places: ['QQ/1F'] });
  const many = Array.from({ length: 201 }, (_, i) => ({ id: i, place: 'CB', style: 'result' }));
  assert.deepEqual(await api.setMarkers({ group: 'search', markers: many }), { ok: false, code: 'too-many' });
});

test('configure selectable: validated, no rebuild', async () => {
  const { bridge, api, engine } = setup();
  await bridge.start();
  assert.deepEqual(await api.configure({ selectable: 'named' }), { ok: true });
  assert.equal(engine.maps.length, 1);
  assert.equal(bridge.config.selectable, 'named');
  await assert.rejects(api.configure({ selectable: 'rooms' }), /selectable must be one of/);
});
