// 门禁 2：规则表 / 依赖分层 / 版本号 / 导出计数 的对账。
//
// 分层表写在 ARCHITECTURE.md 里给人看，但**必须同时被断言** ——
// 表只是散文的话，迟早与代码脱节（铁律 136）。这里把那张表解析成机器可读的
// 层号，再逐条核对 import（含 index 的 re-export）的方向。
//
// 退出码：0 全绿 / 1 有对账失败 / 2 脚本自身跑不起来（读不到文件等）。
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { RULES, LAYERS, SEVERITIES } from '../src/rules.mjs';
import { VERSION } from '../src/version.mjs';
import * as PUBLIC from '../src/index.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SRC = join(ROOT, 'src');
const MODULE_NAME = /^[a-z][a-z-]*$/;

const failures = [];
const notes = [];
const fail = (msg) => failures.push(msg);
const note = (msg) => notes.push(msg);

function read(p) {
  try {
    return readFileSync(p, 'utf8');
  } catch (e) {
    process.stderr.write(`读不到 ${p}：${e.code ?? e.message}\n`);
    process.exit(2);
  }
}

// ── 1. 版本号单点 ────────────────────────────────────────────────
const pkg = JSON.parse(read(join(ROOT, 'package.json')));
if (pkg.version !== VERSION) {
  fail(`版本号分叉：package.json=${pkg.version}，src/version.mjs=${VERSION}`);
} else {
  note(`版本号一致：${VERSION}`);
}

// ── 2. 依赖分层：解析 ARCHITECTURE.md 的分层表 ───────────────────
const arch = read(join(ROOT, 'ARCHITECTURE.md'));
const layerOf = new Map();
// 行格式：`| L0 | errors, etag, httpdate, rules, verdict, version | （无内部依赖） |`
const tableRows = [...arch.matchAll(/^\|\s*(L\d+)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*$/gm)];
if (tableRows.length === 0) {
  fail('ARCHITECTURE.md 里找不到分层表（形如 `| L0 | a, b | 允许的依赖 |`）');
}
tableRows.forEach((row, idx) => {
  for (const m of row[2].split(/[,、\s]+/).map((s) => s.trim()).filter(Boolean)) {
    if (!MODULE_NAME.test(m)) continue;
    if (layerOf.has(m)) fail(`分层表里 ${m} 出现了两次（L${layerOf.get(m)} 与 L${idx}）`);
    layerOf.set(m, idx);
  }
});

const srcFiles = readdirSync(SRC).filter((n) => n.endsWith('.mjs'));
const mods = srcFiles.map((n) => n.replace(/\.mjs$/, ''));
for (const m of mods) {
  if (!layerOf.has(m)) fail(`src/${m}.mjs 不在 ARCHITECTURE.md 的分层表里（新增模块必须同时补表）`);
}
for (const m of layerOf.keys()) {
  if (!mods.includes(m)) fail(`分层表里的 ${m} 在 src/ 下不存在（表比代码旧）`);
}

// import 与 re-export 都算依赖边：index.mjs 只有 `export { ... } from './x.mjs'`，
// 只匹配 `import` 会让入口模块的依赖方向完全逃过对账。
const importsOf = (m) => [...read(join(SRC, `${m}.mjs`))
  .matchAll(/^(?:import|export)[^;]*?from\s+['"]\.\/([a-z][a-z-]*)\.mjs['"]/gm)].map((x) => x[1]);

let edgeCount = 0;
for (const m of mods) {
  if (!layerOf.has(m)) continue;
  for (const dep of importsOf(m)) {
    edgeCount += 1;
    if (!layerOf.has(dep)) {
      fail(`src/${m}.mjs 依赖了未登记的 ./${dep}.mjs`);
      continue;
    }
    if (layerOf.get(dep) >= layerOf.get(m)) {
      fail(`依赖方向反了：src/${m}.mjs (L${layerOf.get(m)}) → ./${dep}.mjs (L${layerOf.get(dep)})`);
    }
  }
}
note(`依赖分层：${mods.length} 个模块，${edgeCount} 条内部依赖，全部向下`);

// ── 3. 每条规则都要有发射点 ──────────────────────────────────────
// 发射点必须在**规则表以外**的模块里（rules.mjs 自己那张表不算发射点）。
const body = srcFiles
  .filter((n) => n !== 'rules.mjs')
  .map((n) => read(join(SRC, n)))
  .join('\n');
const ruleCodes = new Set(RULES.map((r) => r.code));
for (const r of RULES) {
  const used = body.includes(`'${r.code}'`) || body.includes(`"${r.code}"`);
  if (!used) fail(`规则 ${r.code} 在 src 里没有发射点（永不触发的规则比没有规则更糟）`);
}
for (const m of body.matchAll(/['"](CP\d{3})['"]/g)) {
  if (!ruleCodes.has(m[1])) fail(`src 里用了未登记的规则码 ${m[1]}`);
}
if (ruleCodes.size !== RULES.length) fail(`规则表里有重复规则码（${RULES.length} 条里只有 ${ruleCodes.size} 个不同的码）`);
note(`规则发射点：${RULES.length} 条规则全部在 src 里有字符串字面量（规则表外）`);

// ── 4. 层名、严重度、标题自洽 ────────────────────────────────────
for (const r of RULES) {
  if (!LAYERS.includes(r.layer)) fail(`${r.code} 的 layer=${r.layer} 不在 LAYERS 里`);
  if (!SEVERITIES.includes(r.severity)) fail(`${r.code} 的 severity=${r.severity} 不在 SEVERITIES 里`);
  if (r.witness !== 'fixture' && r.witness !== 'mutation') fail(`${r.code} 的 witness=${r.witness} 不是 fixture / mutation`);
  if (typeof r.title !== 'string' || r.title.length === 0) fail(`${r.code} 没有 title`);
  if (typeof r.summary !== 'string' || r.summary.length === 0) fail(`${r.code} 没有 summary`);
}
const titles = new Set(RULES.map((r) => r.title));
if (titles.size !== RULES.length) fail(`规则标题有重复（${RULES.length} 条里只有 ${titles.size} 个不同的标题）`);
for (const l of LAYERS) {
  if (RULES.filter((r) => r.layer === l).length === 0) fail(`层 ${l} 下没有任何规则`);
}
const sevCount = SEVERITIES.map((s) => `${s} ${RULES.filter((r) => r.severity === s).length}`).join(' · ');
note(`规则表：${RULES.length} 条 / ${LAYERS.length} 层 / 严重度 ${sevCount}`);

// ── 5. 导出计数：index.mjs 的导出必须真的存在 ────────────────────
const exportNames = [...read(join(SRC, 'index.mjs')).matchAll(/export\s+\{([^}]+)\}/g)]
  .flatMap((m) => m[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop().trim()))
  .filter(Boolean);
const actual = Object.keys(PUBLIC).sort();
const declared = [...new Set(exportNames)].sort();
for (const n of declared) {
  if (!actual.includes(n)) fail(`index.mjs 声明导出 ${n}，但运行时拿不到（被删了或改名了）`);
}
for (const n of actual) {
  if (!declared.includes(n)) fail(`index.mjs 实际导出 ${n}，但声明里没有（对账会漏）`);
}
note(`公开导出：${actual.length} 个（声明 ${declared.length} 个，运行时 ${actual.length} 个）`);

// ── 6. bin 入口存在且可执行 ─────────────────────────────────────
try {
  const mode = statSync(join(ROOT, 'bin', 'condproof.mjs')).mode;
  if ((mode & 0o111) === 0) fail('bin/condproof.mjs 没有可执行位（npm link 后会跑不起来）');
} catch {
  fail('bin/condproof.mjs 不存在');
}

// ── 7. 分层表里的「允许 import」列不能写着比实际更严的承诺 ────────
for (const row of tableRows) {
  const layer = row[1];
  const names = row[2].split(/[,、\s]+/).map((s) => s.trim()).filter((s) => MODULE_NAME.test(s));
  const claimed = row[3];
  if (layer === 'L0' && !claimed.includes('无内部依赖')) {
    fail(`分层表 ${layer} 的「允许 import」列应写明「（无内部依赖）」`);
  }
  for (const n of names) {
    if (layer === 'L0' && importsOf(n).length > 0) fail(`分层表说 ${n} 在 L0，但它有内部依赖：${importsOf(n).join(', ')}`);
  }
}

// ── 8. 规则表在 ARCHITECTURE.md 里必须逐条出现（表不能比代码旧）──
for (const r of RULES) {
  if (!arch.includes(`| ${r.code} |`)) fail(`ARCHITECTURE.md 的规则表里缺少 ${r.code}（${r.title}）`);
  if (!arch.includes(r.title)) fail(`ARCHITECTURE.md 里缺少规则标题 ${r.title}`);
}

// ── 9. README 里的数字必须与实测一致（文档不能自己证明自己）──────
// README 写着「公开导出 52 个」「15 个模块 / 41 条内部依赖」「25 条规则（6 层）」「10 个测试文件」——
// 这些数字是给人看的承诺，必须和上面算出来的实测值逐项相等；缺写法也算失败（区分「写错了」与「没写」）。
const readme = read(join(ROOT, 'README.md'));
const testFiles = readdirSync(join(ROOT, 'test')).filter((n) => n.endsWith('.test.mjs')).length;
const readmeNumbers = [
  ['公开导出 N 个', /公开导出\s*(\d+)\s*个/, actual.length],
  ['N 个模块', /(\d+)\s*个模块/, mods.length],
  ['N 条内部依赖', /(\d+)\s*条内部依赖/, edgeCount],
  ['N 条规则（N 层）', /^##\s*(\d+)\s*条规则（(\d+)\s*层）/m, null],
  ['N 个测试文件', /(\d+)\s*个测试文件/, testFiles],
];
const readmeFailuresBefore = failures.length;
for (const [label, re, want] of readmeNumbers) {
  const m = re.exec(readme);
  if (!m) { fail(`README.md 里找不到「${label}」的写法（文档缺）`); continue; }
  if (label === 'N 条规则（N 层）') {
    if (Number(m[1]) !== RULES.length) fail(`README 写「${m[1]} 条规则」，规则表实际 ${RULES.length} 条`);
    if (Number(m[2]) !== LAYERS.length) fail(`README 写「${m[2]} 层」，规则表实际 ${LAYERS.length} 层`);
  } else if (Number(m[1]) !== want) {
    fail(`README 写「${m[1]}」（${label}），实测是 ${want}`);
  }
}
if (failures.length === readmeFailuresBefore) {
  note(`README 数字：导出 ${actual.length} / 模块 ${mods.length} / 内部依赖 ${edgeCount} / 规则 ${RULES.length} 条 ${LAYERS.length} 层 / 测试文件 ${testFiles} 与实测一致`);
}

// ── 输出 ────────────────────────────────────────────────────────
const out = [];
out.push(`condproof ${VERSION} · 规则与分层对账`);
out.push('');
for (const n of notes) out.push(`  ok   ${n}`);
for (const f of failures) out.push(`  FAIL ${f}`);
out.push('');
out.push(failures.length === 0 ? '结论 对账通过' : `结论 有 ${failures.length} 项对账失败`);
out.push(`退出码 ${failures.length === 0 ? 0 : 1}`);
process.stdout.write(`${out.join('\n')}\n`);
process.exitCode = failures.length === 0 ? 0 : 1;
