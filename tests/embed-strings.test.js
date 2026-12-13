import test from 'node:test';
import assert from 'node:assert/strict';
import { badgeText, localizeBuildings, stringsFor, toSimplified } from '../embed/src/strings.js';
import { createSpaceLabel, facilityOf, groupFacilities, withFacilityGroups } from '../embed/src/facilities.js';
import { localeFromLanguage } from '../embed/src/bridge.js';

test('locale from the WebView language', () => {
  assert.equal(localeFromLanguage('zh-TW'), 'zh-Hant');
  assert.equal(localeFromLanguage('zh-Hant-TW'), 'zh-Hant');
  assert.equal(localeFromLanguage('zh-HK'), 'zh-Hant');
  assert.equal(localeFromLanguage('zh-CN'), 'zh-Hans');
  assert.equal(localeFromLanguage('zh-Hans'), 'zh-Hans');
  assert.equal(localeFromLanguage('en-US'), 'en');
  assert.equal(localeFromLanguage('ja-JP'), 'en');
  assert.equal(localeFromLanguage(undefined), 'en');
});

test('Traditional → Simplified for building names', () => {
  assert.equal(toSimplified('第三教學大樓'), '第三教学大楼');
  assert.equal(toSimplified('綜科'), '综科');
  assert.equal(toSimplified('先鋒'), '先锋');
  assert.equal(toSimplified('億光'), '亿光');
  assert.equal(toSimplified('圖書館'), '图书馆');
  assert.equal(toSimplified('國百館'), '国百馆');
  assert.equal(toSimplified('A3T 三教'), 'A3T 三教');
});

test('campus labels per locale: short, its Simplified form, or shortEn falling back to short', () => {
  const b = { A3T: { name: '第三教學大樓', short: '三教', shortEn: 'Academic 3' }, CB: { name: '綜合科館', short: '綜科' }, X: { name: '圖書館' } };
  assert.deepEqual(Object.values(localizeBuildings(b, 'zh-Hant')).map(x => x.short), ['三教', '綜科', '圖書館']);
  assert.deepEqual(Object.values(localizeBuildings(b, 'zh-Hans')).map(x => x.short), ['三教', '综科', '图书馆']);
  assert.deepEqual(Object.values(localizeBuildings(b, 'en')).map(x => x.short), ['Academic 3', '綜科', '圖書館']);
  assert.equal(localizeBuildings(b, 'zh-Hans').A3T.name, '第三教學大樓');
  // Today's CDN data has no shortEn: English is unchanged (Chinese short names).
  const today = { A3T: { name: '第三教學大樓', short: '三教' } };
  assert.equal(localizeBuildings(today, 'en').A3T.short, '三教');
});

test('floor badges: counts only with a timetable', () => {
  let has = true;
  const zh = badgeText('zh-Hant', () => has), en = badgeText('en', () => has);
  assert.equal(zh({ id: '3F', total: 12, available: 5 }), '3F · 5/12 沒排課');
  assert.equal(en({ id: '3F', total: 12, available: 5 }), '3F · 5/12 free');
  assert.equal(badgeText('zh-Hans', () => true)({ id: '3F', total: 12, available: 5 }), '3F · 5/12 没排课');
  assert.equal(zh({ id: 'B1', total: 0, available: 0 }), 'B1');
  has = false;
  assert.equal(zh({ id: '3F', total: 12, available: 0 }), '3F');
});

test('labels: classroom numbers, facility icons (one per name and floor for water / shops); entrance per locale', () => {
  const spaceLabel = createSpaceLabel();
  const sp = (key, cls, type, category, number = null) => ({ key, cls, type, category, number, buildingId: key.split('/')[0], floorId: key.split('/')[1] });
  assert.deepEqual(spaceLabel(sp('A/1F/501', 'classroom', '教室', '001', '501')), { text: '501' });
  assert.equal(spaceLabel(sp('A/1F/x', 'classroom', '教室', '001')), null);
  assert.equal(spaceLabel(sp('A/1F/c', 'service', '儲藏室', '005')), null);
  assert.deepEqual(spaceLabel(sp('A/1F/s', 'vertical', '樓梯', '504')), { text: 'stairs', kind: 'fac fac-stairs', priority: 1.2, fadeInRelative: [0.7, 0.95] });
  assert.equal(spaceLabel(sp('A/1F/e', 'vertical', '無障礙電梯', '503')).kind, 'fac fac-elevator a11y');
  assert.equal(spaceLabel(sp('A/1F/w', 'restroom', '行動不便兼親子廁所', '501')).kind, 'fac fac-restroom a11y');
  assert.equal(spaceLabel(sp('A/1F/s2', 'classroom', '室外直通樓梯', '001', '1')).kind, 'fac fac-stairs');
  assert.deepEqual(['zh-Hant', 'zh-Hans', 'en'].map(l => stringsFor(l).entrance), ['正門', '正门', 'Entrance']);
});

test('facility rules on the names the campus data uses', () => {
  const kind = (t, c) => facilityOf({ type: t, category: c })?.kind ?? null;
  assert.equal(kind('電梯', '503'), 'elevator');
  assert.equal(kind('客貨電梯L3', '503'), 'elevator');
  assert.equal(kind('貨梯', '503'), null);
  assert.equal(kind('電梯機房', '502'), null);
  assert.equal(kind('特別安全梯', '499'), 'stairs');
  assert.equal(kind('梯廳兼消防排煙室甲', '999'), null);
  assert.equal(kind('階梯教室', '002'), null);
  assert.equal(kind('男廁', '507'), 'restroom');
  assert.equal(kind('洗手間', '501'), 'restroom');
  assert.equal(kind('清潔間', '501'), null);
  assert.equal(kind('淋浴間', '501'), null);
  assert.equal(kind('茶水間', '499'), 'water');
  assert.equal(kind('茶水間', '005'), 'water');
  assert.equal(kind('飲水', '499'), 'water');
  assert.equal(kind('教職員茶水間', '005'), null);
  assert.equal(kind('7-11便利商店', '013'), 'shop');
  assert.equal(kind('瑩娌男女美髮店', '013'), 'shop');
  assert.equal(kind('海音咖啡', '010'), 'shop');
  assert.equal(kind('VIP室', '013'), null);
  assert.equal(kind('Lexus展示區(A區)', '013'), null);
  assert.equal(kind('員工專用', '013'), null);
  assert.equal(kind('哺乳室', '509'), null);
  assert.equal(facilityOf({ type: '緊急升降機L1兼用行動不便電梯', category: '503' }).a11y, true);
  assert.equal(facilityOf({ type: '女廁', category: '501' }).a11y, false);
});

// Square space of side 2 m centred at (x, y) metres, planar cm like the CDN data.
const room = (id, name, c, x, y) => ({ properties: { spaceId: id, name, category1: c },
  geometry: { type: 'MultiPolygon', coordinates: [[[[x * 100 - 100, y * 100 - 100], [x * 100 + 100, y * 100 - 100], [x * 100 + 100, y * 100 + 100], [x * 100 - 100, y * 100 + 100]]]] } });

test('nearby facilities of one kind share one icon at the group centre; accessible if any member is', () => {
  const g = groupFacilities([
    room('W1', '男廁', '501', 0, 0), room('W2', '女廁', '501', 5, 0), room('W3', '無障礙廁所', '501', 10, 0), // chain 0–5–10
    room('W4', '廁所', '501', 30, 0),                                                                       // alone
    room('E1', '電梯', '503', 2, 2),                                                                        // other kind: not merged
    room('R1', '綠光庭園餐廳', '010', 0, 50), room('R2', '綠光庭園餐廳', '010', 40, 50),                    // same name: one
    room('X', '儲藏室', '005', 1, 1),
  ]);
  assert.deepEqual(g.get('W1'), { lead: true, at: [500, 0], a11y: true, size: 3 });
  assert.equal(g.get('W2').lead, false);
  assert.equal(g.get('W3').lead, false);
  assert.deepEqual(g.get('W4'), { lead: true, at: [3000, 0], a11y: false, size: 1 });
  assert.equal(g.get('E1').size, 1);
  assert.deepEqual(g.get('R1'), { lead: true, at: [2000, 5000], a11y: false, size: 2 });
  assert.equal(g.has('X'), false);
  // Threshold: 8 m apart merges, 9 m does not.
  assert.equal(groupFacilities([room('a', '電梯', '503', 0, 0), room('b', '電梯', '503', 8, 0)]).get('a').size, 2);
  assert.equal(groupFacilities([room('a', '電梯', '503', 0, 0), room('b', '電梯', '503', 9, 0)]).get('a').size, 1);
});

test('the wrapped source groups each floor; the hook draws only each group lead, at the centre', async () => {
  const doc = { type: 'FeatureCollection', features: [room('W1', '男廁', '501', 0, 0), room('W2', '無障礙廁所', '501', 4, 0)] };
  const source = withFacilityGroups({ frame: 'planar-cm', load: async () => ({}), floor: async () => doc });
  assert.equal(source.frame, 'planar-cm');
  assert.equal(await source.floor('GH', '1F'), doc);
  const label = createSpaceLabel(source.groups);
  const sp = (id, type) => ({ key: `GH/1F/${id}`, id, cls: 'restroom', type, category: '501', buildingId: 'GH', floorId: '1F' });
  assert.deepEqual(label(sp('W1', '男廁')), { text: 'restroom', kind: 'fac fac-restroom a11y', priority: 1.4, fadeInRelative: [0.7, 0.95], at: [200, 0] });
  assert.equal(label(sp('W2', '無障礙廁所')), null);
  assert.deepEqual(label(sp('W1', '男廁')), label(sp('W1', '男廁')), 'stable across rebuilds');
});

test('floor badges: floor name only when the host lists the counts itself', () => {
  assert.equal(badgeText('zh-Hant', () => true, 'name')({ id: '4F', total: 12, available: 5 }), '4F');
  assert.equal(badgeText('zh-Hant', () => true, 'counts')({ id: '4F', total: 12, available: 5 }), '4F · 5/12 沒排課');
});
