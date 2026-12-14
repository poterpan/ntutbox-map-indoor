// Plays the app for embed/index.html: calls window.ntutboxMap in the frame and logs what the page posts back
// (outside a WKWebView the page posts to its parent window). The occupancy comes from the bundled 115-1 course
// snapshot, computed the way a host would (dev/course-occupancy.js); the app computes its own.
import { parsePeriods, slotAt, buildOccupancy } from './course-occupancy.js';
import fixtureRooms from './fixtures/rooms-115-1.json';
import fixturePeriods from './fixtures/periods-115-1.json';

const $ = id => document.getElementById(id);
const frame = $('frame');
const log = $('log');
const periods = parsePeriods(fixturePeriods);
window.__embedEvents = [];

function line(cls, text) {
  const li = document.createElement('li');
  li.className = cls;
  li.textContent = `${new Date().toLocaleTimeString('zh-TW', { hour12: false })}  ${text}`;
  log.appendChild(li);
  li.scrollIntoView({ block: 'nearest' });
}

addEventListener('message', e => {
  if (e.source !== frame.contentWindow || e.origin !== location.origin || !e.data?.ntutboxMap) return;
  const msg = e.data.ntutboxMap;
  window.__embedEvents.push(msg);
  line('event', `← ${JSON.stringify(msg)}`);
});

// "x,y" (two numbers) is a point in the campus data frame; anything else a place id.
const placeArg = s => (/^-?\d+(\.\d+)?\s*[ ;]\s*-?\d+(\.\d+)?$/.test(s) ? { at: s.split(/[ ;]+/).map(Number) } : s);
const insets = () => ({ top: +$('inTop').value || 0, right: +$('inRight').value || 0, bottom: +$('inBottom').value || 0, left: +$('inLeft').value || 0 });
const animated = () => $('animated').checked;

function occupancyRooms() {
  const slot = slotAt(periods, Number($('day').value), $('period').value.trim());
  const { map } = buildOccupancy(fixtureRooms, periods, slot);
  return Object.fromEntries([...map].map(([key, rec]) => [key, rec.status]));
}

function drawCover() {
  const c = $('cover'), i = insets();
  c.hidden = !$('showCover').checked || (!i.top && !i.right && !i.bottom && !i.left);
  // Only the bottom inset is drawn as a panel (the usual native sheet); the others as edges.
  Object.assign(c.style, { left: '0', right: '0', bottom: '0', top: 'auto', height: `${i.bottom}px` });
}
$('showCover').addEventListener('change', drawCover);

const CALLS = {
  configure: () => ['configure', { colorScheme: $('scheme').value, locale: $('locale').value, floorBadge: $('floorBadge').value, selectable: $('selectable').value, insets: insets() }],
  focusPlace: () => ['focusPlace', { place: placeArg($('focusPlace').value.trim()), animated: animated() }],
  fitPlaces: () => ['fitPlaces', { places: $('fitPlaces').value.split(',').map(s => placeArg(s.trim())), animated: animated() }],
  // Two classes in sequence and a point outdoors near 三教 (campus data frame, planar cm).
  markersDemo: () => ['setMarkers', { group: 'demo', markers: [
    { id: 'c1', place: 'HR', style: 'sequence', label: '1' },
    { id: 'c2', place: 'A3T/4F/402', style: 'sequence', label: '2' },
    { id: 'done', place: 'CB', style: 'muted', label: '0' },
    { id: 'gate', place: { at: [113000, 20000] }, style: 'target' },
  ] }],
  markersClear: () => ['setMarkers', { group: 'demo', markers: null }],
  showCampus: () => ['showCampus', { animated: animated() }],
  showBuilding: () => ['showBuilding', { building: $('building').value.trim(), floor: $('floor').value.trim() || null, animated: animated() }],
  focusRoom: () => ['focusRoom', { room: $('room').value.trim(), animated: animated() }],
  resetHeading: () => ['resetHeading', { animated: animated() }],
  setOccupancy: () => ['setOccupancy', { rooms: occupancyRooms() }],
  clearOccupancy: () => ['setOccupancy', { rooms: null }],
  setSelection: () => ['setSelection', { room: $('room').value.trim() }],
  clearSelection: () => ['setSelection', { room: null }],
  selectPlace: () => ['setSelection', { place: $('place').value.trim() }],
  dispose: () => ['dispose', undefined],
};

async function call(name) {
  if (name === 'reload') { line('call', '↻ reload'); frame.contentWindow.location.reload(); return; }
  if (name === 'configure') drawCover();
  const [method, args] = CALLS[name]();
  const shown = method === 'setOccupancy' && args.rooms ? { rooms: `{…${Object.keys(args.rooms).length} rooms}` } : args;
  line('call', `→ ${method}(${args === undefined ? '' : JSON.stringify(shown)})`);
  const bridge = frame.contentWindow.ntutboxMap;
  if (!bridge) { line('fail', '  window.ntutboxMap is not there yet'); return; }
  try {
    const r = await bridge[method](args);
    line(r?.ok === false ? 'fail' : 'call', `  = ${JSON.stringify(r)}`);
  } catch (err) {
    line('fail', `  ✕ ${err.name}: ${err.message}`);
  }
}

for (const b of document.querySelectorAll('[data-call]')) b.addEventListener('click', () => call(b.dataset.call));
$('clearLog').addEventListener('click', () => { log.textContent = ''; });
// Scripted use (tests/visual/embed-shots.mjs): window.__embedCall('showBuilding', {...}).
window.__embedCall = (method, args) => frame.contentWindow.ntutboxMap[method](args);
window.__embedRooms = occupancyRooms;
