// Map colours per app colour scheme. Light is the engine's default (the course site's /rooms/ map).
// Dark keeps the same status meaning: free green, soon yellow, busy grey, unknown a fainter grey.
// Label colours for dark mode are in embed.css (html.dark).

const DARK_STAGE = {
  bg: 0x121316,
  ground: 0x1a1c20,
  campus: 0x44474e,
  campusSide: 0x2e3036,
  selected: 0x3d6797,
  selectedSide: 0x2b4b70,
};

const DARK_PALETTE = {
  slabTop: 0x2a2c31,
  slabSide: 0x1e2024,
  room: 0x4f535b,
  roomSide: 0x3d4047,
  free: 0x2f9a55,
  freeSide: 0x217540,
  soon: 0xb99428,
  soonSide: 0x8c6f1c,
  unknown: 0x34363c,
  unknownSide: 0x2a2c31,
  corridor: 0x302e2a,
  corridorSide: 0x26241f,
  vertical: 0x2c3a4b,
  verticalSide: 0x223040,
  restroom: 0x37334b,
  restroomSide: 0x2b283b,
  service: 0x2e3035,
  serviceSide: 0x25272b,
  wall: 0x5c6069,
  wallSide: 0x474a52,
  outline: 0x7f8590,
  focusEdge: 0xa3a9b3,
  accent: 0x409cff,
  place: 0x3a3450,
  placeSide: 0x2d2840,
};

export function themeFor(colorScheme) {
  return colorScheme === 'dark' ? { colors: DARK_STAGE, palette: DARK_PALETTE } : { colors: null, palette: null };
}

// CSS background behind the canvas before the first frame, so the WebView never flashes white in dark mode.
export function backgroundFor(colorScheme) {
  const hex = colorScheme === 'dark' ? DARK_STAGE.bg : 0xf0f2f6;
  return `#${hex.toString(16).padStart(6, '0')}`;
}
