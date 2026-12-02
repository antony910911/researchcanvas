// 部署前準備：找到（或建立）D1 資料庫 researchcanvas，把 ID 寫進 wrangler.toml
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const NAME = 'researchcanvas';
const WRANGLER = ['--yes', 'wrangler@4.160.0'];
const run = (args) => execFileSync('npx', [...WRANGLER, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });

function findDb() {
  const out = run(['d1', 'list', '--json']);
  const list = JSON.parse(out.slice(out.indexOf('['), out.lastIndexOf(']') + 1));
  return list.find((d) => d.name === NAME);
}

let db = findDb();
if (!db) {
  console.log(`建立 D1 資料庫 ${NAME}…`);
  run(['d1', 'create', NAME]);
  db = findDb();
}
const id = db?.uuid ?? db?.id;
if (!id) throw new Error('找不到 D1 資料庫 ID');
const toml = readFileSync('wrangler.toml', 'utf8').replace(/database_id = "[^"]*"/, `database_id = "${id}"`);
writeFileSync('wrangler.toml', toml);
console.log(`D1 ${NAME}: ${id}`);
