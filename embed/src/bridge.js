// Bridge v1 between the 北科盒子 app and the embedded map (embed/BRIDGE.md). DOM-free: the page entry
// (main.js) passes the engine factory, the data source and the message sink, so tests drive it with fakes.
//
//   app → page: window.ntutboxMap.<method>(args), every method returns a Promise of { ok, code? };
//               invalid arguments reject (BridgeArgumentError, code 'invalid-argument').
//   page → app: post({ type: 'ready' | 'view' | 'select' | 'error', … })

export const BRIDGE_MAJOR = 1;
// Compatible additions to v1, announced in ready (an app checks before calling; an older page simply lacks them).
export const BRIDGE_MINOR = 2;
export const CAPABILITIES = Object.freeze([
  'focusPlace', 'fitPlaces', 'markers', 'markers.target', 'markers.sequence', 'markers.result', 'markers.muted',
  'selectable', 'select.place', 'refit', 'resetHeading', 'showBuilding.scrollTo', 'showCampus.frame',
  'setSelection.place', 'configure.floorBadge', 'configure.facilityStyle',
]);
const MARKER_STYLES = ['target', 'sequence', 'result', 'muted'];
const MAX_MARKERS = 200;

const LEVEL = { campus: 'campus', overview: 'building', floor: 'floor' };
const STATUSES = new Set(['free', 'soon', 'busy', 'unknown']);
const SCHEMES = ['light', 'dark'];
const LOCALES = ['zh-Hant', 'zh-Hans', 'en'];
const INSET_SIDES = ['top', 'right', 'bottom', 'left'];
const FLOOR_BADGES = ['counts', 'name'];
const FACILITY_STYLES = ['full', 'muted'];
const SELECTABLE = ['classrooms', 'named', 'all'];
// "building/floor/number"; occupancy-only rooms the GIS cannot place use "building/floor/?code".
const ROOM_KEY = /^[^/\s]+\/[^/\s]+\/[^/\s]+$/;

export class BridgeArgumentError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BridgeArgumentError';
    this.code = 'invalid-argument';
  }
}

const fail = message => { throw new BridgeArgumentError(message); };
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const bool = (v, name, fallback) => (v === undefined ? fallback : typeof v === 'boolean' ? v : fail(`${name} must be a boolean`));

// 'zh-TW' / 'zh-Hant-TW' → 'zh-Hant', 'zh-CN' / 'zh-Hans' / 'zh-SG' → 'zh-Hans', anything else → 'en'.
export function localeFromLanguage(lang) {
  const l = String(lang || '').toLowerCase();
  if (!l.startsWith('zh')) return 'en';
  return /hans|-cn\b|-sg\b|-my\b/.test(l) ? 'zh-Hans' : 'zh-Hant';
}

export function normalizeConfig(args, base) {
  if (!isObject(args)) fail('configure expects an object');
  const out = { ...base, insets: { ...base.insets } };
  if (args.colorScheme !== undefined) {
    if (!SCHEMES.includes(args.colorScheme)) fail(`colorScheme must be one of ${SCHEMES.join(', ')}`);
    out.colorScheme = args.colorScheme;
  }
  if (args.locale !== undefined) {
    if (!LOCALES.includes(args.locale)) fail(`locale must be one of ${LOCALES.join(', ')}`);
    out.locale = args.locale;
  }
  if (args.selectable !== undefined) {
    if (!SELECTABLE.includes(args.selectable)) fail(`selectable must be one of ${SELECTABLE.join(', ')}`);
    out.selectable = args.selectable;
  }
  if (args.facilityStyle !== undefined) {
    if (!FACILITY_STYLES.includes(args.facilityStyle)) fail(`facilityStyle must be one of ${FACILITY_STYLES.join(', ')}`);
    out.facilityStyle = args.facilityStyle;
  }
  if (args.floorBadge !== undefined) {
    if (!FLOOR_BADGES.includes(args.floorBadge)) fail(`floorBadge must be one of ${FLOOR_BADGES.join(', ')}`);
    out.floorBadge = args.floorBadge;
  }
  if (args.insets !== undefined) {
    if (!isObject(args.insets)) fail('insets must be an object');
    for (const side of INSET_SIDES) {
      const v = args.insets[side];
      if (v === undefined) continue;
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) fail(`insets.${side} must be a non-negative number`);
      out.insets[side] = v;
    }
  }
  return out;
}

// { [room]: status } | null → the engine's occupancy Map (null clears).
export function normalizeOccupancy(rooms) {
  if (rooms === null) return null;
  if (!isObject(rooms)) fail('rooms must be an object or null');
  const map = new Map();
  for (const [key, status] of Object.entries(rooms)) {
    if (!ROOM_KEY.test(key)) fail(`room key "${key}" is not "building/floor/number"`);
    if (!STATUSES.has(status)) fail(`status of ${key} must be one of free, soon, busy, unknown`);
    map.set(key, { status });
  }
  return map;
}

export function viewMessage(info) {
  const level = LEVEL[info.view];
  const msg = { type: 'view', level };
  if (level !== 'campus') msg.building = info.building;
  if (level === 'floor') msg.floor = info.floor;
  msg.rotated = !!info.rotated;
  return msg;
}

// Engine onError payload → error event. Everything the engine reports is about data, never fatal.
export function engineErrorMessage(e) {
  if (e.type === 'load-failed') return { type: 'error', code: 'data-unavailable', message: describe(e.error), fatal: false };
  if (e.type === 'building-load-failed') return { type: 'error', code: 'building-unavailable', message: `${e.building}: ${describe(e.error)}`, fatal: false };
  if (e.type === 'floor-missing') return { type: 'error', code: 'floor-missing', message: `${e.building}/${e.floor}: ${e.status}`, fatal: false };
  return { type: 'error', code: 'engine-error', message: e.type, fatal: false };
}

function describe(err) {
  return String(err?.message || err || 'unknown error');
}

const WEBGL = /webgl/i;

/**
 * @param {object} deps
 * @param {HTMLElement} deps.container   element the engine draws into
 * @param {object} deps.source           campus data source ({ load, floor }); load() is memoised by the source
 * @param {Function} deps.createMap      createIndoorMap
 * @param {Function} deps.optionsFor     (config, campusData) → engine options for theme and locale (buildings, palette, labels…)
 * @param {Function} deps.post           page → app message sink
 * @param {object} deps.versions         { bundleVersion, engineVersion }
 * @param {object} deps.config           initial { colorScheme, locale, insets }
 * @param {Function} [deps.frame]        requestAnimationFrame
 * @param {object} [deps.timing]         { retryMs, retryIntervalMs }: how long a command refused during a flight is retried
 */
export function createBridge(deps) {
  const { container, source, createMap, optionsFor, post, versions } = deps;
  const frame = deps.frame ?? (cb => requestAnimationFrame(cb));
  const timing = { retryMs: 2500, retryIntervalMs: 100, ...(deps.timing || {}) };
  const sleep = ms => new Promise(r => setTimeout(r, ms));

  let config = normalizeConfig({}, deps.config);
  let data = null;
  let map = null;
  let occupancy = null;
  let disposed = false;
  let readySent = false;
  let quiet = false;          // remounting: the new map replays views the app already knows
  let lastView = '';
  let selectedRoom = null;    // last room the app knows is selected
  let focusedBuilding = null; // last campus building the app knows is selected
  let expectedSelect;         // a selection a command is about to make: not echoed as a tap
  let mountedConfig = null;   // the config the current map was built with
  const markerGroups = new Map(); // group → [{ id, style, label, place }] as given
  let startup = Promise.resolve();

  const send = msg => {
    if (disposed && msg.type !== 'error') return;
    try { post(msg); } catch (err) { console.error('[ntutboxMap] post failed', err); }
  };

  function emitView(info) {
    if (quiet || !readySent) return; // views before ready are summed up by the one sent right after it
    const msg = viewMessage(info);
    const sig = JSON.stringify(msg);
    if (sig === lastView) return;
    lastView = sig;
    send(msg);
  }

  const callbacks = {
    onViewChange: info => emitView(info),
    onRoomSelect: room => {
      const key = room?.key ?? null;
      if (expectedSelect !== undefined && key === expectedSelect) { expectedSelect = undefined; selectedRoom = key; return; }
      if (quiet || key === selectedRoom) { selectedRoom = key; return; }
      selectedRoom = key;
      // place: the campus spaceId (the room key differs for split or merged spaces); room stays a classroom key only.
      send({ type: 'select', room: room && room.cls !== undefined && room.cls !== 'classroom' ? null : key, building: room?.buildingId ?? null, place: room?.spaceId ?? null });
    },
    onCampusFocus: focus => {
      const id = focus?.buildingId ?? null;
      if (id === focusedBuilding) return;
      // The engine also clears the focus when a flight leaves the campus; that is not a tap.
      if (quiet || (!id && map?.getView().view !== 'campus')) { focusedBuilding = id; return; }
      focusedBuilding = id;
      send({ type: 'select', room: null, building: id });
    },
    onError: e => send(engineErrorMessage(e)),
  };

  // One command at a time: a configure that rebuilds the map must not interleave with a flight.
  let chain = Promise.resolve();
  const serial = fn => {
    const p = chain.then(fn);
    chain = p.catch(() => {});
    return p;
  };

  const nextFrames = n => new Promise(done => {
    const step = () => (--n <= 0 ? done() : frame(step));
    frame(step);
  });

  function defaultBuilding(buildings) {
    return buildings.A3T ? 'A3T' : Object.keys(buildings)[0];
  }

  // Build the engine for the current config. restore = the view (and room) to come back to after a rebuild.
  // Which step failed decides the error (mountErrorMessage): 'data' fetching, 'options' / 'render' working on the
  // data (a malformed file, not a broken bundle), 'engine' creating the engine (the bundle itself).
  let stage = null;
  async function mount(restore = null) {
    stage = 'data';
    data ??= await source.load();
    mountedConfig = config;
    stage = 'options';
    const options = optionsFor(config, data);
    const building = restore?.building && options.buildings[restore.building] ? restore.building : defaultBuilding(options.buildings);
    stage = 'engine';
    const m = createMap(container, {
      ...options,
      source,
      occupancy,
      initialBuilding: building,
      initialView: restore?.view ?? 'campus',
      getInsets: () => config.insets,
      tapEmptyToExit: true,
      ...callbacks,
    });
    map = m;
    m.setMarkers?.(engineMarkers()); // markers outlive a rebuild
    stage = 'render';
    await m.ready;
    if (disposed || map !== m) return;
    if (restore?.view === 'floor' && restore.floor) await m.setView({ building, view: 'floor', floor: restore.floor, animate: false });
    if (restore?.room) {
      expectedSelect = restore.room;
      if (!(await m.selectRoom(restore.room, { animate: false }))) expectedSelect = undefined;
    }
    await nextFrames(2); // the first complete frame is on screen
  }

  // fatal (the app marks the bundle bad) only for an exception creating the engine; anything about the data is not.
  function mountErrorMessage(err) {
    const message = describe(err);
    if (stage === 'data' || !data) return { type: 'error', code: 'data-unavailable', message, fatal: false };
    if (WEBGL.test(message)) return { type: 'error', code: 'webgl-unavailable', message, fatal: false };
    if (stage === 'engine') return { type: 'error', code: 'mount-failed', message, fatal: true };
    return { type: 'error', code: 'data-error', message, fatal: false };
  }

  // Not mounted (data was unreachable): try again before running a command.
  async function ensureMap() {
    if (map) return true;
    try {
      await mount();
      if (map) emitView(map.getView());
      return !!map;
    } catch (err) {
      map?.destroy?.();
      map = null;
      send(mountErrorMessage(err));
      return false;
    }
  }

  // ready does not wait for the campus data: it says the page loaded and painted (two frames), so a slow network
  // never looks like a broken bundle to the app. The map follows: a view event once it is drawn, or an error
  // (data / WebGL: not fatal; an engine exception: fatal).
  function start() {
    let error = null;
    startup = mount().catch(err => {
      map?.destroy?.();
      map = null;
      error = mountErrorMessage(err);
    });
    const painted = nextFrames(2).then(() => {
      if (disposed) return;
      readySent = true;
      send({ type: 'ready', bundleVersion: versions.bundleVersion, engineVersion: versions.engineVersion, bridgeMajor: BRIDGE_MAJOR, bridgeMinor: BRIDGE_MINOR, capabilities: [...CAPABILITIES] });
    });
    return Promise.all([startup, painted]).then(() => {
      if (disposed) return;
      if (error) send(error);
      else if (map) emitView(map.getView());
    });
  }

  const result = (ok, code) => (ok ? { ok: true } : { ok: false, code });

  // Commands the engine refuses during a flight are retried until it lands.
  async function retry(fn) {
    const deadline = Date.now() + timing.retryMs;
    for (;;) {
      if (disposed) return 'disposed';
      const r = await fn();
      if (r === true) return true;
      if (typeof r === 'string') return r;
      if (Date.now() >= deadline) return 'busy';
      await sleep(timing.retryIntervalMs);
    }
  }

  // Place IDs, the same as campus/v1 places.json: "A3T" building, "A3T/4F" floor, "A3T/4F/402" / "CB/3F/301#2" / "GH/1F/~…"
  // space (campus spaceId), or { at: [x, y], building?, floor? } a point in the campus data frame (planar cm, the
  // frame of the geometry). "poi:…" are resolved by the app from places.json (to a space or a point).
  function parsePlace(p) {
    if (isObject(p)) {
      const at = p.at;
      if (!Array.isArray(at) || at.length !== 2 || !at.every(n => typeof n === 'number' && Number.isFinite(n))) fail('a point place needs at: [x, y]');
      if (p.building !== undefined && (typeof p.building !== 'string' || !p.building)) fail('point building must be a string');
      if (p.floor !== undefined && (typeof p.floor !== 'string' || !p.floor)) fail('point floor must be a string');
      return { kind: 'point', at: [at[0], at[1]], building: p.building ?? null, floor: p.floor ?? null };
    }
    if (typeof p !== 'string' || !p || /\s/.test(p)) fail('place must be a place id or { at: [x, y] }');
    if (p.startsWith('poi:')) return { kind: 'poi', id: p };
    const parts = p.split('/');
    if (parts.some(x => !x)) fail(`place "${p}" has an empty segment`);
    if (parts.length === 1) return { kind: 'building', building: p, floor: null };
    if (parts.length === 2) return { kind: 'floor', building: parts[0], floor: parts[1] };
    return { kind: 'space', building: parts[0], floor: parts[1], spaceId: p };
  }
  // Known to the campus data (a space is only checked once its building is loaded).
  function placeKnown(pl) {
    if (pl.kind === 'poi') return false;
    if (pl.kind === 'point' && !pl.building) return true;
    const floors = floorsOf(pl.building);
    if (!floors) return false;
    return !pl.floor || floors.includes(pl.floor);
  }
  function placeLabel(p) { return typeof p === 'string' ? p : JSON.stringify(p); }
  function engineMarkers() {
    const out = [];
    for (const [group, list] of markerGroups) for (const mk of list) {
      const pl = mk.pl;
      out.push({ id: `${group}:${mk.id}`, style: mk.style, label: mk.label, building: pl.building ?? null, floor: pl.floor ?? null, spaceId: pl.spaceId ?? null, at: pl.at ?? null });
    }
    return out;
  }

  function floorsOf(building) {
    return data?.buildingIndex.buildings.find(b => b.buildingId === building)?.floorIds ?? null;
  }

  const guard = fn => args => {
    if (args != null && !isObject(args)) return Promise.reject(new BridgeArgumentError('arguments must be an object'));
    if (disposed) return Promise.resolve({ ok: false, code: 'disposed' });
    return serial(async () => {
      await startup; // commands sent right after ready wait for the first map
      if (disposed) return { ok: false, code: 'disposed' };
      return fn(args ?? {});
    });
  };

  const applyConfig = guard(async ({ insetsChanged = true } = {}) => {
    if (!map) return result(true);
    if (mountedConfig.colorScheme === config.colorScheme && mountedConfig.locale === config.locale && mountedConfig.floorBadge === config.floorBadge) {
      if (insetsChanged) map.refreshInsets(); // a mode switch (selectable, facilityStyle) leaves the view alone
      return result(true);
    }
    // Colours and label text (badges too) are fixed when the engine is built: rebuild it where it was.
    const v = map.getView();
    const restore = { building: v.building, view: v.view, floor: v.floor, room: selectedRoom };
    quiet = true;
    try {
      map.destroy();
      map = null;
      await mount(restore);
    } catch (err) {
      map?.destroy?.();
      map = null;
      send(mountErrorMessage(err));
      return result(false, 'mount-failed');
    } finally {
      quiet = false;
    }
    if (map) emitView(map.getView());
    return result(true);
  });

  const api = {
    // Applied at once (a map still being built picks it up without a rebuild); the map follows in turn.
    configure: args => {
      if (disposed) return Promise.resolve({ ok: false, code: 'disposed' });
      const before = config.insets;
      try {
        config = normalizeConfig(args ?? {}, config);
      } catch (err) {
        return Promise.reject(err);
      }
      const insetsChanged = INSET_SIDES.some(k => config.insets[k] !== before[k]);
      deps.onConfig?.(config); // page-level styling (facilityStyle) needs no rebuild
      return applyConfig({ insetsChanged });
    },

    // frame 'campus': the whole campus (a "back to campus" button); 'building' (default): land on the building just
    // left, as zooming out of it does.
    showCampus: guard(async args => {
      const animate = bool(args.animated, 'animated', true);
      if (args.frame !== undefined && args.frame !== 'campus' && args.frame !== 'building') fail('frame must be "campus" or "building"');
      if (!(await ensureMap())) return result(false, 'not-loaded');
      const extra = args.frame === 'campus' ? { campusFrame: 'campus' } : {};
      return result(...okOrCode(await retry(() => map.setView({ view: 'campus', animate, ...extra }))));
    }),

    // A building, floor, space or point (see parsePlace). A space is shown on its floor, selected (any named space,
    // not only classrooms) and centred; a point without a building centres the campus on it.
    focusPlace: guard(async args => {
      const animate = bool(args.animated, 'animated', true);
      const pl = parsePlace(args.place);
      if (!(await ensureMap())) return result(false, 'not-loaded');
      if (!placeKnown(pl)) return { ok: false, code: 'unknown-place', places: [placeLabel(args.place)] };
      if (pl.kind === 'point' && !pl.building) return result(...okOrCode(await retry(() => map.focusPoint(pl.at, { animate }))));
      if (pl.kind === 'building' || (pl.kind === 'point' && !pl.floor)) {
        return result(...okOrCode(await retry(() => map.setView({ building: pl.building, view: 'overview', floor: null, animate }))));
      }
      if (pl.kind === 'floor' || pl.kind === 'point') {
        return result(...okOrCode(await retry(() => map.setView({ building: pl.building, view: 'floor', floor: pl.floor, animate }))));
      }
      const shown = await retry(() => map.setView({ building: pl.building, view: 'floor', floor: pl.floor, animate }));
      if (shown !== true) return result(...okOrCode(shown));
      const key = map.spaceKey(pl.building, pl.spaceId);
      if (!key) return { ok: false, code: 'unknown-place', places: [pl.spaceId] };
      const r = await retry(async () => {
        expectedSelect = key;
        if (await map.selectRoom(key, { animate, center: true })) return true;
        expectedSelect = undefined;
        return false;
      });
      return result(...okOrCode(r));
    }),

    // The smallest level holding every place: one floor → that floor; one building → its overview (opening at the
    // first place's floor); several buildings or points → the campus framing them all.
    fitPlaces: guard(async args => {
      const animate = bool(args.animated, 'animated', true);
      if (!Array.isArray(args.places) || !args.places.length) fail('places must be a non-empty array');
      const list = args.places.map(parsePlace);
      if (!(await ensureMap())) return result(false, 'not-loaded');
      const unknown = list.map((pl, i) => (placeKnown(pl) ? null : placeLabel(args.places[i]))).filter(Boolean);
      if (unknown.length) return { ok: false, code: 'unknown-place', places: unknown };
      const buildings = [...new Set(list.map(pl => pl.building).filter(Boolean))];
      const loosePoints = list.filter(pl => pl.kind === 'point' && !pl.building).map(pl => pl.at);
      if (buildings.length === 1 && !loosePoints.length) {
        const floors = [...new Set(list.map(pl => pl.floor))];
        if (floors.length === 1 && floors[0]) {
          return result(...okOrCode(await retry(() => map.setView({ building: buildings[0], view: 'floor', floor: floors[0], animate }))));
        }
        const first = list.find(pl => pl.floor)?.floor ?? null;
        return result(...okOrCode(await retry(() => map.setView({ building: buildings[0], view: 'overview', floor: null, animate, ...(first ? { scrollTo: first } : {}) }))));
      }
      return result(...okOrCode(await retry(() => map.fitCampus({ buildings, points: loosePoints }, { animate }))));
    }),

    // Replaces one group of markers (null clears it). Groups are independent of each other, of occupancy and of the
    // selection, and survive a rebuild. style: target | sequence (label = its number) | result | muted.
    setMarkers: guard(async args => {
      const group = args.group === undefined ? 'default' : args.group;
      if (typeof group !== 'string' || !group) fail('group must be a string');
      if (args.markers !== null && !Array.isArray(args.markers)) fail('markers must be an array or null');
      if (args.markers === null) { markerGroups.delete(group); map?.setMarkers(engineMarkers()); return result(true); }
      const list = args.markers.map((m, i) => {
        if (!isObject(m)) fail(`marker ${i} must be an object`);
        if (typeof m.id !== 'string' && typeof m.id !== 'number') fail(`marker ${i} needs an id`);
        if (!MARKER_STYLES.includes(m.style)) fail(`marker ${m.id}: style must be one of ${MARKER_STYLES.join(', ')}`);
        if (m.label !== undefined && (typeof m.label !== 'string' || m.label.length > 3)) fail(`marker ${m.id}: label is at most 3 characters`);
        return { id: String(m.id), style: m.style, label: m.label ?? '', place: m.place, pl: parsePlace(m.place) };
      });
      const total = list.length + [...markerGroups].filter(([g]) => g !== group).reduce((n, [, l]) => n + l.length, 0);
      if (total > MAX_MARKERS) return result(false, 'too-many');
      if (data) {
        const unknown = list.filter(m => !placeKnown(m.pl)).map(m => placeLabel(m.place));
        if (unknown.length) return { ok: false, code: 'unknown-place', places: unknown };
      }
      markerGroups.set(group, list);
      map?.setMarkers(engineMarkers());
      return result(true);
    }),

    // The standard view of the current level for the current insets (call after a panel changed size).
    refit: guard(async args => {
      const animate = bool(args.animated, 'animated', true);
      if (!(await ensureMap())) return result(false, 'not-loaded');
      return result(...okOrCode(await retry(() => map.refit({ animate }))));
    }),

    // Back to entrance-down (floor) / north-up (campus). A view event with rotated:false follows once it lands.
    resetHeading: guard(async args => {
      const animate = bool(args.animated, 'animated', true);
      if (!(await ensureMap())) return result(false, 'not-loaded');
      if (!map.getView().rotated) return result(true);
      map.resetHeading({ animate });
      return result(true);
    }),

    showBuilding: guard(async args => {
      const animate = bool(args.animated, 'animated', true);
      if (typeof args.building !== 'string' || !args.building) fail('building must be a string');
      if (args.floor !== undefined && args.floor !== null && typeof args.floor !== 'string') fail('floor must be a string or null');
      if (args.scrollTo !== undefined && args.scrollTo !== null && typeof args.scrollTo !== 'string') fail('scrollTo must be a floor id or null');
      if (!(await ensureMap())) return result(false, 'not-loaded');
      const floors = floorsOf(args.building);
      if (!floors) return result(false, 'unknown-building');
      const floor = args.floor ?? null;
      if (floor && !floors.includes(floor)) return result(false, 'unknown-floor');
      const scrollTo = floor ? null : args.scrollTo ?? null;
      if (scrollTo && !floors.includes(scrollTo)) return result(false, 'unknown-floor');
      return result(...okOrCode(await retry(() => map.setView({ building: args.building, view: floor ? 'floor' : 'overview', floor, animate, ...(scrollTo ? { scrollTo } : {}) }))));
    }),

    focusRoom: guard(async args => {
      const animate = bool(args.animated, 'animated', true);
      if (typeof args.room !== 'string' || !ROOM_KEY.test(args.room)) fail('room must be "building/floor/number"');
      if (!(await ensureMap())) return result(false, 'not-loaded');
      const [building, floor] = args.room.split('/');
      const floors = floorsOf(building);
      if (!floors) return result(false, 'unknown-building');
      if (!floors.includes(floor)) return result(false, 'unknown-floor');
      const r = await retry(async () => {
        expectedSelect = args.room;
        const ok = await map.selectRoom(args.room, { animate, center: true });
        if (ok) return true;
        expectedSelect = undefined;
        const v = map.getView();
        // On the right floor and still no polygon: the room is not on the map (an occupancy-only "?code" room).
        if (v.view === 'floor' && v.building === building && v.floor === floor) return 'unknown-room';
        return false;
      });
      return result(...okOrCode(r));
    }),

    setOccupancy: guard(async args => {
      if (!('rooms' in args)) fail('rooms is required (null clears)');
      occupancy = normalizeOccupancy(args.rooms);
      map?.setOccupancy(occupancy);
      return result(true);
    }),

    // { room } (a room key) or { place } (a place id: building "A3T" or room "A3T/4F/402"; floors are not
    // selectable). null clears the selection, room or building. A room is selected only on the floor being shown, a
    // building only on the campus view (highlighted as a tap does). Not echoed as select.
    setSelection: guard(async args => {
      const hasRoom = 'room' in args, hasPlace = 'place' in args;
      if (hasRoom === hasPlace) fail('give either room or place');
      let room, building;
      if (hasRoom) {
        if (args.room !== null && (typeof args.room !== 'string' || !ROOM_KEY.test(args.room))) fail('room must be "building/floor/number" or null');
        room = args.room;
      } else {
        const p = args.place;
        if (p !== null && (typeof p !== 'string' || !p || /\s/.test(p))) fail('place must be a place id or null');
        if (p === null) room = null;
        else if (!p.includes('/')) building = p;
        else if (ROOM_KEY.test(p)) room = p;
        else return result(false, 'unsupported-place');
      }
      if (!map) return result(false, 'not-loaded');
      const v = map.getView();
      if (room === null) {
        if (selectedRoom !== null) expectedSelect = null;
        map.clearSelection();
        selectedRoom = null;
        if (focusedBuilding !== null && v.view === 'campus') { focusedBuilding = null; map.highlightBuilding(null); }
        return result(true);
      }
      if (building !== undefined) {
        if (!floorsOf(building)) return result(false, 'unknown-building');
        if (v.view !== 'campus') return result(false, 'not-visible');
        const previous = focusedBuilding;
        focusedBuilding = building; // the engine's onCampusFocus for it is then not a tap
        if (!map.highlightBuilding(building)) { focusedBuilding = previous; return result(false, 'unknown-building'); }
        return result(true);
      }
      // Only highlights a room on the floor being shown; focusRoom is the one that moves the map.
      const [b, floor] = room.split('/');
      if (v.view !== 'floor' || v.building !== b || v.floor !== floor) return result(false, 'not-visible');
      expectedSelect = room;
      const ok = await map.selectRoom(room, { animate: false });
      if (!ok) { expectedSelect = undefined; return result(false, 'unknown-room'); }
      return result(true);
    }),

    dispose: () => {
      if (disposed) return Promise.resolve(result(true));
      disposed = true;
      map?.destroy();
      map = null;
      deps.onDispose?.();
      return Promise.resolve(result(true));
    },
  };

  return {
    api,
    start,
    retryLoad: () => serial(() => (disposed || map ? undefined : ensureMap())),
    get readySent() { return readySent; },
    get hasOccupancy() { return occupancy !== null; },
    get config() { return config; },
    get map() { return map; },
    send,
  };
}

function okOrCode(r) {
  return r === true ? [true] : [false, r === false ? 'busy' : r];
}
