import test from 'node:test';
import assert from 'node:assert/strict';
import { badgeText, localizeBuildings, stringsFor, toSimplified } from '../embed/src/strings.js';
import { createSpaceLabel, facilityOf } from '../embed/src/facilities.js';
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
  assert.deepEqual(spaceLabel(sp('A/1F/s', 'vertical', '樓梯', '504')), { text: 'stairs', kind: 'fac fac-stairs', priority: 1, fadeIn: [6, 8.5] });
  assert.equal(spaceLabel(sp('A/1F/e', 'vertical', '無障礙電梯', '503')).kind, 'fac fac-elevator a11y');
  assert.equal(spaceLabel(sp('A/1F/w', 'restroom', '行動不便兼親子廁所', '501')).kind, 'fac fac-restroom a11y');
  assert.equal(spaceLabel(sp('A/1F/s2', 'classroom', '室外直通樓梯', '001', '1')).kind, 'fac fac-stairs');
  // A restaurant split into many spaces on one floor: one icon, the same one after a rebuild.
  assert.equal(spaceLabel(sp('A/1F/r1', 'service', '綠光庭園餐廳', '010')).kind, 'fac fac-shop');
  assert.equal(spaceLabel(sp('A/1F/r2', 'service', '綠光庭園餐廳', '010')), null);
  assert.equal(spaceLabel(sp('A/1F/r1', 'service', '綠光庭園餐廳', '010')).kind, 'fac fac-shop');
  assert.equal(spaceLabel(sp('A/2F/r3', 'service', '綠光庭園餐廳', '010')).kind, 'fac fac-shop');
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
