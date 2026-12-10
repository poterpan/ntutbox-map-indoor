// Text the embedded map draws, per app locale. Only what people decide with: room numbers (not translated),
// floor badges, the entrance marker and the campus building names. Facility labels (stairs, lifts, WC) and
// the "xF–yF 沒有教室" markers are left out (embed.css hides the markers).

const STRINGS = {
  'zh-Hant': { entrance: '正門', available: '沒排課' },
  'zh-Hans': { entrance: '正门', available: '没排课' },
  en: { entrance: 'Entrance', available: 'free' },
};

export function stringsFor(locale) {
  return STRINGS[locale] ?? STRINGS['zh-Hant'];
}

// Floor badge in the building overview. Without a timetable the counts mean nothing, so only the floor.
// hasOccupancy() is read on every call: the layer asks again after each setOccupancy.
export function badgeText(locale, hasOccupancy) {
  const word = stringsFor(locale).available;
  return f => (hasOccupancy() && f.total ? `${f.id} · ${f.available}/${f.total} ${word}` : f.id);
}

// Classrooms keep their number; every other space gets no label.
export function spaceLabel(space) {
  return space.cls === 'classroom' && space.number ? { text: space.number } : null;
}

// Building names on the campus white model come from options.buildings[id].short (三教, 綜科…). The campus data
// has no short English names (only long official ones, which covered the whole campus at phone size), so English
// keeps the Chinese short names, as on the campus signs, until the data gets English short names.
export function localizeBuildings(buildings, locale) {
  const out = {};
  for (const [id, b] of Object.entries(buildings)) {
    const short = b.short || b.name;
    out[id] = { ...b, short: locale === 'zh-Hans' ? toSimplified(short) : short };
  }
  return out;
}

// Character-level Traditional → Simplified for building names (the app converts its own copy the same way).
// Covers the characters of the current campus names plus common ones in building and department names;
// a character missing here stays Traditional, which still reads.
const T2S_PAIRS =
  '學学樓楼館馆綜综鋒锋國国際际發发動动設设計计億亿華华圖图書书資资車车場场紅红驗验電电機机產产業业實实體体藝艺術术' +
  '廳厅號号門门廣广廠厂氣气飛飞環环經经濟济營营會会議议屬属礎础數数統统網网絡络線线層层間间東东區区處处務务衛卫運运' +
  '師师範范歷历創创傳传備备儲储兒儿劇剧啟启壓压壽寿夢梦對对導导將将島岛帶带應应標标樂乐檢检歡欢檔档灣湾無无為为狀状' +
  '獎奖現现確确種种積积節节簡简紀纪約约級级組组結结給给維维練练總总織织習习職职聯联腦脑與与舉举蘭兰製制複复視视覺觉' +
  '觀观認认語语調调論论貨货費费質质輪轮輔辅轉转農农這这進进達达遠远適适選选遺遗醫医鐵铁長长開开閱阅陽阳隊队階阶雜杂' +
  '離离雲云靜静頂顶項项題题類类顯显風风點点齊齐龍龙沒没課课還还樣样體体歐欧鄉乡館馆園园藥药醫医軟软硬硬礦矿鋼钢' +
  '纖纤維维紡纺織织漿浆試试測测儀仪廈厦舊旧倉仓庫库樁桩鍋锅爐炉釀酿貯贮槽槽幫帮浦浦湯汤餐餐廚厨飲饮'
;
const T2S = new Map();
for (let i = 0; i + 1 < T2S_PAIRS.length; i += 2) T2S.set(T2S_PAIRS[i], T2S_PAIRS[i + 1]);

export function toSimplified(text) {
  let out = '';
  for (const ch of String(text)) out += T2S.get(ch) ?? ch;
  return out;
}
