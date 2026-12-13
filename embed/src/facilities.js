// Facilities drawn as small icons on a single floor: stairs, lifts, restrooms, drinking water, and food & shops.
// Nothing else (no text, so nothing to translate). GIS data is mixed: the same kind of space appears under several
// category codes (c) and names (t), so classification uses both. `embed/scripts/facilities-report.mjs` lists what
// each rule matches in the published data.

const A11Y = /無障礙|行動不便|親子/;

// space: { type (t), category (c) } → { kind, a11y } | null
export function facilityOf(space) {
  const t = (space.type || '').trim();
  const c = space.category || '';
  if (!t && !c) return null;
  // Lifts: 503 except freight-only (貨梯); 客貨電梯 carries people too. Lift machine rooms are 502.
  if (c === '503') return /^貨梯/.test(t) ? null : { kind: 'elevator', a11y: A11Y.test(t) };
  // Stairs: 504, plus stairs filed under other codes (樓梯, 室外直通樓梯, 特別安全梯). Not lift lobbies (梯廳),
  // lecture halls (階梯教室) or machine rooms.
  if (c === '504' || (/樓梯|安全梯/.test(t) && !/梯廳|機房|教室|教堂/.test(t))) return { kind: 'stairs', a11y: false };
  // Restrooms by name under any code (a 男廁 is filed under 507); 501 also holds janitor closets and showers.
  if (/廁|洗手間/.test(t)) return { kind: 'restroom', a11y: A11Y.test(t) };
  // Drinking water: tea rooms and water points under any code; not staff-only ones.
  if (/茶水|飲水/.test(t) && !/教職員|員工/.test(t)) return { kind: 'water', a11y: false };
  // Food & shops: restaurants, dining areas, convenience stores, cafés, shops, under 010 / 013. Not private rooms
  // (VIP室, 員工專用) or the car showroom (Lexus 展示／交車區).
  if ((c === '010' || c === '013') && /餐廳|用餐|便利商店|超商|咖啡|美髮|影印行|書局|商店/.test(t) && !/VIP|Lexus|員工/.test(t)) {
    return { kind: 'shop', a11y: false };
  }
  return null;
}

// Facilities of the same kind closer than this (centre to centre, chained) share one icon at the group's centre:
// a men's and a women's restroom side by side, a pair of lifts, a restaurant split into several GIS spaces.
// Tuned on GH 1F and CB 4F (screenshots in tests/visual/embed-shots.mjs).
export const MERGE_DISTANCE_M = 8;

// Vertex average, like the engine's label position (src/layer/geometry.js centroidOfGeometry), in source units.
function centroid(geometry) {
  let sx = 0, sy = 0, n = 0;
  const walk = a => { if (typeof a[0] === 'number') { sx += a[0]; sy += a[1]; n++; } else a.forEach(walk); };
  walk(geometry.coordinates);
  return n ? [sx / n, sy / n] : null;
}

// One floor's facilities → groups. features: the source's floor FeatureCollection features (properties spaceId,
// name, category1; planar-cm geometry). unitsPerMetre: 100 for planar-cm. Same-named water points and shops are one
// group wherever they are on the floor. Returns Map spaceId → { lead, at, a11y }: `lead` is the one space of its
// group that carries the icon (the lowest spaceId, stable across rebuilds), `at` the group centre.
export function groupFacilities(features, { unitsPerMetre = 100, mergeMetres = MERGE_DISTANCE_M } = {}) {
  const items = [];
  for (const f of features) {
    const p = f.properties || {};
    const fac = facilityOf({ type: p.name, category: p.category1 });
    const c = fac && p.spaceId != null && centroid(f.geometry);
    if (c) items.push({ id: String(p.spaceId), kind: fac.kind, a11y: fac.a11y, name: (p.name || '').trim(), c });
  }
  const parent = items.map((_, i) => i);
  const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const join = (a, b) => { parent[find(a)] = find(b); };
  const limit = mergeMetres * unitsPerMetre;
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (a.kind !== b.kind) continue;
      const sameName = (a.kind === 'water' || a.kind === 'shop') && a.name && a.name === b.name;
      if (sameName || Math.hypot(a.c[0] - b.c[0], a.c[1] - b.c[1]) <= limit) join(i, j);
    }
  }
  const groups = new Map();
  items.forEach((it, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(it);
  });
  const out = new Map();
  for (const members of groups.values()) {
    const lead = members.reduce((a, b) => (b.id < a.id ? b : a)).id;
    const at = [members.reduce((s, m) => s + m.c[0], 0) / members.length, members.reduce((s, m) => s + m.c[1], 0) / members.length];
    const a11y = members.some(m => m.a11y);
    for (const m of members) out.set(m.id, { lead: m.id === lead, at, a11y, size: members.length });
  }
  return out;
}

// Wraps a campus source so every floor it delivers is grouped before the engine builds it (the spaceLabel hook is
// synchronous and only sees one space). Same load / floor results otherwise.
export function withFacilityGroups(source, groups = new Map(), options) {
  return {
    ...(source.frame ? { frame: source.frame } : {}),
    load: () => source.load(),
    floor: (building, floor) => Promise.resolve(source.floor(building, floor)).then(doc => {
      if (doc) groups.set(`${building}/${floor}`, groupFacilities(doc.features || [], options));
      return doc;
    }),
    groups,
  };
}

// Icons fade in relative to the level's standard framing (zoom 1, what refit / showBuilding open at): always fully
// shown there, whatever the building's size (CB's whole-floor framing at 402×430 is only ~2.5 px/m); they fade only
// when zoomed out past it (the floor's minimum zoom is 0.9). Density is kept down by merging and by giving way to rooms.
export const FADE_IN_RELATIVE = [0.7, 0.95];

// When two icons would overlap, the more sought-after one stays (room numbers, at 2 and up, always win).
const PRIORITY = { restroom: 1.4, elevator: 1.3, stairs: 1.2, shop: 1.15, water: 1.1 };

// spaceLabel hook: classroom numbers, one facility icon per group (at its centre, accessible if any member is).
export function createSpaceLabel(groups) {
  return space => {
    const f = facilityOf(space);
    // Classrooms keep their number; only stairs win over it (two stairs are filed as classrooms, 001).
    if (space.cls === 'classroom' && f?.kind !== 'stairs') return space.number ? { text: space.number } : null;
    if (!f) return null;
    const g = groups?.get(`${space.buildingId}/${space.floorId}`)?.get(String(space.id));
    if (g && !g.lead) return null;
    const a11y = g ? g.a11y : f.a11y;
    // text: hidden by embed.css (the icon is a background).
    return { text: f.kind, kind: `fac fac-${f.kind}${a11y ? ' a11y' : ''}`, priority: PRIORITY[f.kind], fadeInRelative: FADE_IN_RELATIVE, ...(g ? { at: g.at } : {}) };
  };
}
