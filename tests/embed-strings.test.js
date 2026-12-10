import test from 'node:test';
import assert from 'node:assert/strict';
import { badgeText, localizeBuildings, spaceLabel, stringsFor, toSimplified } from '../embed/src/strings.js';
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

test('campus labels per locale: the short name, or its Simplified form', () => {
  const b = { A3T: { name: '第三教學大樓', short: '三教' }, CB: { name: '綜合科館', short: '綜科' }, X: { name: '圖書館' } };
  assert.deepEqual(Object.values(localizeBuildings(b, 'zh-Hant')).map(x => x.short), ['三教', '綜科', '圖書館']);
  assert.deepEqual(Object.values(localizeBuildings(b, 'zh-Hans')).map(x => x.short), ['三教', '综科', '图书馆']);
  assert.deepEqual(Object.values(localizeBuildings(b, 'en')).map(x => x.short), ['三教', '綜科', '圖書館']);
  assert.equal(localizeBuildings(b, 'zh-Hans').A3T.name, '第三教學大樓');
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

test('labels: classroom numbers only; entrance per locale', () => {
  assert.deepEqual(spaceLabel({ cls: 'classroom', number: '501' }), { text: '501' });
  assert.equal(spaceLabel({ cls: 'classroom', number: null }), null);
  assert.equal(spaceLabel({ cls: 'vertical', number: '1' }), null);
  assert.equal(spaceLabel({ cls: 'restroom', number: null }), null);
  assert.deepEqual(['zh-Hant', 'zh-Hans', 'en'].map(l => stringsFor(l).entrance), ['正門', '正门', 'Entrance']);
});
