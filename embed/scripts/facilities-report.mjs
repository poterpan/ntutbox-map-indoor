// What the facility rules (embed/src/facilities.js) match in the campus data: name → number of spaces, per kind,
// plus the names that look related but are left out. Reads the local snapshot (npm run snapshot:campus).
//   node embed/scripts/facilities-report.mjs [.cache/campus-v1]
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { facilityOf } from '../src/facilities.js';

const root = resolve(process.argv[2] ?? '.cache/campus-v1');
const files = [];
const walk = d => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith('.json')) files.push(p); } };
walk(join(root, 'indoor'));

const KINDS = { stairs: '樓梯', elevator: '電梯', restroom: '廁所', water: '飲水', shop: '餐飲與商店' };
const matched = new Map(Object.keys(KINDS).map(k => [k, new Map()]));
const nearMiss = new Map();
const NEAR = /梯|廁|茶水|飲水|餐|商店|便利|咖啡|美髮|超商|影印|哺乳|升降|飲/;
let spaces = 0;
for (const p of files) {
  const doc = JSON.parse(readFileSync(p, 'utf8'));
  for (const s of doc.spaces) {
    spaces++;
    const space = { type: s.t ?? null, category: s.c ?? null };
    const f = facilityOf(space);
    const name = `${s.t ?? '(無名稱)'} [${s.c ?? '—'}]`;
    if (f) {
      const key = `${name}${f.a11y ? '（無障礙記號）' : ''}`;
      matched.get(f.kind).set(key, (matched.get(f.kind).get(key) ?? 0) + 1);
    } else if (NEAR.test(s.t ?? '') || s.c === '010' || s.c === '013') {
      nearMiss.set(name, (nearMiss.get(name) ?? 0) + 1);
    }
  }
}
const list = m => [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hant')).map(([n, c]) => `  ${n} ×${c}`).join('\n');
console.log(`${files.length} floors, ${spaces} spaces (${root})`);
for (const [kind, label] of Object.entries(KINDS)) {
  const m = matched.get(kind);
  console.log(`\n${label}（${kind}）：${[...m.values()].reduce((a, b) => a + b, 0)} spaces\n${list(m)}`);
}
console.log(`\n未收（名稱或代碼相近）：\n${list(nearMiss)}`);
