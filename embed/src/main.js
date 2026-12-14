// Embedded map page for the 北科盒子 app (WKWebView). Draws the map only: every control, legend and panel
// is native. Contract: embed/BRIDGE.md.
import { createIndoorMap } from '../../src/viewer/indoor-map.js';
import { campusCdnSource } from '../../src/data/sources.js';
import '../../src/viewer/indoor-map.css';
import './embed.css';
import { createBridge, localeFromLanguage, normalizeConfig } from './bridge.js';
import { badgeText, localizeBuildings, stringsFor } from './strings.js';
import { createSpaceLabel, withFacilityGroups } from './facilities.js';
import { backgroundFor, themeFor } from './theme.js';

/* global __EMBED_BUNDLE_VERSION__, __EMBED_ENGINE_VERSION__ */
const versions = {
  bundleVersion: typeof __EMBED_BUNDLE_VERSION__ === 'string' ? __EMBED_BUNDLE_VERSION__ : 'dev',
  engineVersion: typeof __EMBED_ENGINE_VERSION__ === 'string' ? __EMBED_ENGINE_VERSION__ : 'dev',
};

// In the app the native scheme handler serves the campus data (its UA, ETag and offline cache). Outside the app
// (desktop dev page) the Vite proxy /campus-data does, or ?data=<base>.
const IN_APP = location.protocol === 'ntutbox-map:';
const DATA_BASE = IN_APP
  ? 'ntutbox-map://app/data/campus/v1'
  : new URLSearchParams(location.search).get('data') || new URL('/campus-data', location.href).href;

// page → app. Outside the app: the dev page that frames this page, else the console.
const handler = window.webkit?.messageHandlers?.ntutboxMap;
function post(msg) {
  if (handler) handler.postMessage(msg);
  else if (window.parent !== window) window.parent.postMessage({ ntutboxMap: msg }, location.origin);
  else console.info('[ntutboxMap]', msg);
}

// Until the first configure: the app may inject the same object at document start; else the WebView's own
// appearance and language, which normally match the app.
const injected = window.__NTUTBOX_MAP_CONFIG__;
const initialConfig = {
  colorScheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  locale: localeFromLanguage(navigator.language),
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
  floorBadge: 'counts',
  facilityStyle: 'full',
  selectable: 'classrooms',
};

// Which spaces a tap selects (configure selectable), read on every tap: no rebuild when the app switches modes.
// Every drawn space has a key (layer selectable: all), so focusPlace / setMarkers reach any of them.
const TAP_SELECTABLE = {
  classrooms: space => space.cls === 'classroom',
  named: space => space.cls === 'classroom' || (!!space.type && space.cls !== 'corridor'),
  all: () => true,
};

function applyDocument(config) {
  const root = document.documentElement;
  root.classList.toggle('dark', config.colorScheme === 'dark');
  root.lang = config.locale;
  root.style.background = backgroundFor(config.colorScheme);
  root.classList.toggle('fac-muted', config.facilityStyle === 'muted');
}

function optionsFor(config, data) {
  applyDocument(config);
  const { colors, palette } = themeFor(config.colorScheme);
  return {
    buildings: localizeBuildings(data.buildings, config.locale),
    colors,
    palette,
    badgeText: badgeText(config.locale, () => bridge.hasOccupancy, config.floorBadge),
    spaceLabel: createSpaceLabel(source.groups),
    entranceLabel: stringsFor(config.locale).entrance,
    chrome: false,
    overviewPan: 'vertical', // the building overview is a list of floors: scroll it up and down only
    overviewFit: 'width',    // at full width; a tall building scrolls (showBuilding scrollTo picks the opening floor)
    fitMargin: 16,           // nothing touches the screen edge or the native panels
    floorOverscan: 1,        // a single floor opens whole (the app's floor list covers the right edge)
    floorFit: 'spaces',      // framed on the floor's own spaces; the building footprint is only background
    stickyLabels: true,      // no label flickers out and back in while zooming
    selectable: () => true,  // every space can be focused and highlighted (focusPlace); taps are filtered below
    canTapSelect: space => (TAP_SELECTABLE[bridge.config.selectable] ?? TAP_SELECTABLE.classrooms)(space),
    roomLabels: 'available-first', // free / soon room numbers first, shrunk to 80 % before hidden (no effect without a timetable but the shrink)
    ground: (!IN_APP && new URLSearchParams(location.search).get('ground')) || 'shadow', // no rectangle under the campus; shadows fall on the page background (?ground= outside the app: comparisons)
    debug: !IN_APP && new URLSearchParams(location.search).has('debug'), // dev only: engine tuning panel, window.__indoorDebug
    showSelection: true,
  };
}

// Outside the app, ?facilityMerge=<metres> overrides the facility merge distance (tuning; 0 = no merging).
const mergeParam = IN_APP ? null : new URLSearchParams(location.search).get('facilityMerge');
const source = withFacilityGroups(campusCdnSource(DATA_BASE), new Map(), mergeParam === null ? undefined : { mergeMetres: Number(mergeParam) });
const container = document.getElementById('map');

let bridge;
// Uncaught errors: fatal until ready (the page is broken; the app falls back), reported only after it.
const onUncaught = event => {
  const err = event.reason ?? event.error;
  bridge?.send({ type: 'error', code: 'script-error', message: String(err?.message || event.message || err), fatal: !bridge?.readySent });
};
const onWindowError = onUncaught;
const onRejection = onUncaught;
const onOnline = () => bridge?.retryLoad();
addEventListener('error', onWindowError);
addEventListener('unhandledrejection', onRejection);
addEventListener('online', onOnline);

let config = initialConfig;
try {
  if (injected) config = normalizeConfig(injected, initialConfig);
} catch (err) {
  console.error('[ntutboxMap] ignoring __NTUTBOX_MAP_CONFIG__:', err.message);
}
applyDocument(config);

bridge = createBridge({
  container,
  source,
  createMap: createIndoorMap,
  optionsFor,
  post,
  versions,
  config,
  onConfig: applyDocument,
  onDispose: () => {
    removeEventListener('error', onWindowError);
    removeEventListener('unhandledrejection', onRejection);
    removeEventListener('online', onOnline);
  },
});

window.ntutboxMap = Object.freeze({ ...bridge.api });
bridge.start();
