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

// spaceLabel hook: classroom numbers, facility icons. A restaurant or tea room split into several GIS spaces with
// the same name on one floor gets one icon (the first space seen; stable across rebuilds).
export function createSpaceLabel() {
  const firstOf = new Map(); // "building/floor/name" → space key
  return space => {
    const f = facilityOf(space);
    // Classrooms keep their number; only stairs win over it (two stairs are filed as classrooms, 001).
    if (space.cls === 'classroom' && f?.kind !== 'stairs') return space.number ? { text: space.number } : null;
    if (!f) return null;
    if (f.kind === 'water' || f.kind === 'shop') {
      const k = `${space.buildingId}/${space.floorId}/${(space.type || '').trim()}`;
      if (!firstOf.has(k)) firstOf.set(k, space.key);
      if (firstOf.get(k) !== space.key) return null;
    }
    // text: hidden by embed.css (the icon is a background); collision and density fading treat it like the
    // engine's facility labels (fade in between 6 and 8.5 px per metre, after the room numbers).
    return { text: f.kind, kind: `fac fac-${f.kind}${f.a11y ? ' a11y' : ''}`, priority: 1, fadeIn: [6, 8.5] };
  };
}
