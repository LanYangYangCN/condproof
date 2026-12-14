// 门禁 6：外部基准与独立重实现交叉验证。
//
// 判据不能由「自己写的规则」当基准（铁律 7）—— 两个实现一起错就永远发现不了。
// 这里的外部事实是 preconform 语料（MIT，examples/external/preconform/corpus/）与一份
// 独立重写的 RFC 9110 §13 六步参考求值器（不 import src 的求值器，也不读策略 dial）：
//   A  evaluateReference 与外部语料 preconditions.json 50 条逐条一致（outcome / status / ignored）
//   B  parseHttpDate 与外部语料 dates.json 21 条逐条一致（valid / instant）
//   C  parseEntityTagList 与外部语料 etag.json 21 条逐条一致（kind / tag / tags）
//   D  独立重写的六步参考求值器 vs evaluateReference，且标准 dial 的 evaluatePolicy 与之逐格一致
//   E  每一条见证都是真的：用策略求值器与 RFC 参考求值器复核 witness 里记录的两侧判定
//   F  三值结论 / 退出码 / 计数由发现独立重算一致；sound 策略在一批独立扰动请求上没有放行
//
// 退出码：0 全一致 / 1 有不一致 / 2 外部基准不可用。
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluateReference, evaluatePolicy, parseHttpDate, parseEntityTagList, validatePolicy,
  collectWitnesses, auditPolicy, RULES_BY_CODE, RULE_ORDER, WITNESS_KINDS, SCHEMA,
} from '../src/index.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FIX_DIR = join(ROOT, 'examples', 'fixtures');
const CORPUS_DIR = join(ROOT, 'examples', 'external', 'preconform', 'corpus');

const failures = [];
const fail = (m) => failures.push(m);
const count = (prefix) => failures.filter((f) => f.startsWith(`${prefix} `)).length;

let PRECONDITIONS;
let DATES;
let ETAGS;
try {
  PRECONDITIONS = JSON.parse(readFileSync(join(CORPUS_DIR, 'preconditions.json'), 'utf8'));
  DATES = JSON.parse(readFileSync(join(CORPUS_DIR, 'dates.json'), 'utf8'));
  ETAGS = JSON.parse(readFileSync(join(CORPUS_DIR, 'etag.json'), 'utf8'));
} catch (e) {
  process.stderr.write(`外部基准不可用：读不到 preconform 语料（${e.code ?? e.message}）\n`);
  process.exit(2);
}

const D0 = 'Mon, 14 Dec 2026 10:00:00 GMT';
const D1 = 'Mon, 14 Dec 2026 10:00:01 GMT';
const DM = 'Mon, 14 Dec 2026 09:59:50 GMT';

const iso = (seconds) => new Date(seconds * 1000).toISOString().replace('.000Z', 'Z');

// ── A  参考求值器 vs 外部语料 preconditions.json ─────────────────
let aChecked = 0;
for (const c of PRECONDITIONS.cases) {
  aChecked += 1;
  const rep = {
    exists: c.representation.exists !== false,
    etag: c.representation.etag,
    lastModified: c.representation.last_modified,
  };
  const r = evaluateReference({
    method: c.method,
    headers: c.headers,
    representation: rep,
    unconditionalStatus: c.unconditional_status,
  });
  if (r.outcome !== c.expect.outcome) fail(`A ${c.id}: outcome 我们=${r.outcome} 语料=${c.expect.outcome}`);
  if (r.status !== c.expect.status) fail(`A ${c.id}: status 我们=${r.status} 语料=${c.expect.status}`);
  const ours = [...r.ignored].sort();
  const theirs = [...(c.ignored ?? [])].sort();
  if (JSON.stringify(ours) !== JSON.stringify(theirs)) {
    fail(`A ${c.id}: ignored 我们=${JSON.stringify(ours)} 语料=${JSON.stringify(theirs)}`);
  }
}

// ── B  HTTP 日期解析 vs 外部语料 dates.json ──────────────────────
let bChecked = 0;
for (const c of DATES.cases) {
  bChecked += 1;
  const now = c.now ? Math.floor(Date.parse(c.now) / 1000) : undefined;
  const r = parseHttpDate(c.value, now);
  if (r.valid !== c.expect.valid) {
    fail(`B ${c.id}: valid 我们=${r.valid}${r.reason ? `(${r.reason})` : ''} 语料=${c.expect.valid}`);
    continue;
  }
  if (c.expect.valid && iso(r.seconds) !== c.expect.instant) {
    fail(`B ${c.id}: instant 我们=${iso(r.seconds)} 语料=${c.expect.instant}`);
  }
}

// ── C  实体标签列表解析 vs 外部语料 etag.json ────────────────────
let cChecked = 0;
for (const c of ETAGS.cases) {
  cChecked += 1;
  const r = parseEntityTagList(c.value);
  if (r.kind !== c.expect.kind) {
    fail(`C ${c.id}: kind 我们=${r.kind} 语料=${c.expect.kind}`);
    continue;
  }
  if (c.expect.kind === 'tag') {
    if (r.tags.length !== 1) fail(`C ${c.id}: 单个标签，实得 ${r.tags.length} 个`);
    else if (r.tags[0] !== c.expect.tag) fail(`C ${c.id}: tag 我们=${JSON.stringify(r.tags[0])} 语料=${JSON.stringify(c.expect.tag)}`);
  }
  if (c.expect.kind === 'list' && JSON.stringify(r.tags) !== JSON.stringify(c.expect.tags)) {
    fail(`C ${c.id}: tags 我们=${JSON.stringify(r.tags)} 语料=${JSON.stringify(c.expect.tags)}`);
  }
}

// ── 独立重实现（不 import 任何 src 求值器 / 解析器）───────────────
const MY_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MY_IMF = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) (\d{2}):(\d{2}):(\d{2}) GMT$/;

function myParseDate(value) {
  if (typeof value !== 'string') return null;
  const s = value.replace(/^[ \t]+|[ \t]+$/g, '');
  const m = MY_IMF.exec(s);
  if (!m) return null;
  const day = Number(m[1]);
  const month = MY_MONTHS.indexOf(m[2]);
  const year = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (year < 0 || year > 9999 || month < 0 || month > 11) return null;
  if (day < 1 || day > new Date(Date.UTC(year, month + 1, 0)).getUTCDate()) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  return Math.floor(Date.UTC(year, month, day, hour, minute, second) / 1000);
}

// 返回 { star, tags: [{ weak, opaque }] }；非法 / 空列表一律 { star: false, tags: [] }
function myParseList(value) {
  const bad = { star: false, tags: [] };
  if (typeof value !== 'string') return bad;
  const s = value.replace(/^[ \t]+|[ \t]+$/g, '');
  if (s === '*') return { star: true, tags: [] };
  if (s === '') return bad;
  const tags = [];
  let i = 0;
  while (i < s.length) {
    let weak = false;
    if (s.startsWith('W/', i)) { weak = true; i += 2; }
    if (s[i] !== '"') return bad;
    i += 1;
    let opaque = '';
    while (i < s.length && s[i] !== '"') {
      const code = s.charCodeAt(i);
      if (!(code === 0x21 || (code >= 0x23 && code <= 0x7e) || (code >= 0x80 && code <= 0xff))) return bad;
      opaque += s[i];
      i += 1;
    }
    if (i >= s.length) return bad;
    i += 1;
    tags.push({ weak, opaque });
    while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i += 1;
    if (i === s.length) break;
    if (s[i] !== ',') return bad;
    i += 1;
    while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i += 1;
    if (i === s.length) return bad;
  }
  return { star: false, tags };
}

const myStrong = (a, b) => !a.weak && !b.weak && a.opaque === b.opaque;
const myWeak = (a, b) => a.opaque === b.opaque;

function myIfRangeHolds(value, rep, lastModifiedStrong) {
  if (typeof value !== 'string') return false;
  if (value.startsWith('W/')) return false;
  if (value.startsWith('"')) {
    const t = myParseList(value).tags[0];
    const cur = rep.etag === null ? null : myParseList(rep.etag).tags[0];
    return Boolean(t && cur && myStrong(t, cur));
  }
  const d = myParseDate(value);
  if (d === null) return false;
  if (!lastModifiedStrong) return false;
  const lm = rep.lastModified === null ? null : myParseDate(rep.lastModified);
  if (lm === null) return false;
  return d === lm;
}

function myEvaluateReference(input) {
  const method = String(input.method === undefined ? 'GET' : input.method).toUpperCase();
  const headers = {};
  for (const [k, v] of Object.entries(input.headers ?? {})) headers[k.toLowerCase()] = v;
  const repRaw = input.representation ?? {};
  const exists = repRaw.exists === undefined ? true : Boolean(repRaw.exists);
  const rep = {
    exists,
    etag: exists && typeof repRaw.etag === 'string' && repRaw.etag.length > 0 ? repRaw.etag : null,
    lastModified: exists && typeof repRaw.lastModified === 'string' && repRaw.lastModified.length > 0 ? repRaw.lastModified : null,
  };
  const uncond = input.unconditionalStatus === undefined ? 200 : input.unconditionalStatus;
  const lms = input.lastModifiedStrong === true;
  const has = (name) => Object.prototype.hasOwnProperty.call(headers, name);

  if (method === 'CONNECT' || method === 'OPTIONS' || method === 'TRACE') {
    return { outcome: 'perform', status: uncond, rangeApplied: false, ignored: [] };
  }
  if (!(uncond === 412 || (uncond >= 200 && uncond < 300))) {
    return { outcome: 'perform', status: uncond, rangeApplied: false, ignored: [] };
  }

  const lm = rep.lastModified === null ? null : myParseDate(rep.lastModified);
  const im = has('if-match');
  const ius = has('if-unmodified-since');
  const inm = has('if-none-match');
  const ims = has('if-modified-since');
  const range = has('range');
  const ifRange = has('if-range');

  const ignored = [];
  if (ius) {
    const d = myParseDate(headers['if-unmodified-since']);
    if (im || d === null || lm === null) ignored.push('If-Unmodified-Since');
  }
  if (ims) {
    const d = myParseDate(headers['if-modified-since']);
    if (inm || (method !== 'GET' && method !== 'HEAD') || d === null || lm === null) ignored.push('If-Modified-Since');
  }
  const done = (outcome, status, rangeApplied = false) => ({ outcome, status, rangeApplied, ignored });

  // 1 If-Match（强比较）
  if (im) {
    const list = myParseList(headers['if-match']);
    let ok = false;
    if (list.star) ok = rep.exists;
    else if (list.tags.length > 0 && rep.exists && rep.etag !== null) {
      const cur = myParseList(rep.etag).tags[0];
      ok = Boolean(cur) && list.tags.some((t) => myStrong(t, cur));
    }
    if (!ok) return done('precondition-failed', 412);
  } else if (ius) {
    // 2 If-Unmodified-Since：last-modified <= date 为真
    const d = myParseDate(headers['if-unmodified-since']);
    if (d !== null && lm !== null && !(lm <= d)) return done('precondition-failed', 412);
  }

  // 3 If-None-Match（弱比较）
  if (inm) {
    const list = myParseList(headers['if-none-match']);
    let matched = false;
    if (list.star) matched = rep.exists;
    else if (list.tags.length > 0 && rep.exists && rep.etag !== null) {
      const cur = myParseList(rep.etag).tags[0];
      matched = Boolean(cur) && list.tags.some((t) => myWeak(t, cur));
    }
    if (matched) return (method === 'GET' || method === 'HEAD') ? done('not-modified', 304) : done('precondition-failed', 412);
  } else if ((method === 'GET' || method === 'HEAD') && ims) {
    // 4 If-Modified-Since：last-modified <= date 为「未修改」→ 304
    const d = myParseDate(headers['if-modified-since']);
    if (d !== null && lm !== null && lm <= d) return done('not-modified', 304);
  }

  // 5 If-Range
  if (method === 'GET' && range && ifRange) {
    return myIfRangeHolds(headers['if-range'], rep, lms) ? done('perform', 206, true) : done('perform', 200, false);
  }
  // 6 执行方法
  if (method === 'GET' && range) return done('perform', 206, true);
  return done('perform', uncond, false);
}

// ── D  独立重写六步参考求值器 vs 本实现（网格）───────────────────
const HEADER_SETS = [
  {},
  { 'If-Match': '"v1"' },
  { 'If-Match': '"v0"' },
  { 'If-Match': '*' },
  { 'If-Match': 'W/"v1"' },
  { 'If-Match': '"v0", W/"v1"' },
  { 'If-Unmodified-Since': D0 },
  { 'If-Unmodified-Since': D1 },
  { 'If-Unmodified-Since': DM },
  { 'If-Unmodified-Since': 'garbage' },
  { 'If-None-Match': '"v1"' },
  { 'If-None-Match': 'W/"v1"' },
  { 'If-None-Match': '*' },
  { 'If-None-Match': '"v0"' },
  { 'If-None-Match': '' },
  { 'If-None-Match': '"v1", "v2"' },
  { 'If-Modified-Since': D0 },
  { 'If-Modified-Since': D1 },
  { 'If-Modified-Since': DM },
  { 'If-Modified-Since': 'garbage' },
  { Range: 'bytes=0-1' },
  { Range: 'bytes=0-1', 'If-Range': '"v1"' },
  { Range: 'bytes=0-1', 'If-Range': '"v0"' },
  { Range: 'bytes=0-1', 'If-Range': 'W/"v1"' },
  { Range: 'bytes=0-1', 'If-Range': D0 },
  { Range: 'bytes=0-1', 'If-Range': D1 },
  { Range: 'bytes=0-1', 'If-Range': 'garbage' },
  { 'If-Match': '"v1"', 'If-Unmodified-Since': DM },
  { 'If-Match': '"v0"', 'If-Unmodified-Since': D0 },
  { 'If-None-Match': '"v0"', 'If-Modified-Since': D0 },
  { 'If-None-Match': '"v1"', 'If-Modified-Since': DM },
  { 'If-Match': '"v1"', 'If-None-Match': '"v1"' },
  { 'If-Match': '"v0"', 'If-None-Match': '"v1"', 'If-Modified-Since': D0 },
];
const REPS = [
  { exists: true, etag: '"v1"', lastModified: D0 },
  { exists: true, etag: 'W/"v1"', lastModified: D0 },
  { exists: true, etag: '"v1"' },
  { exists: true, etag: null, lastModified: D0 },
  { exists: false },
];
const METHODS = ['GET', 'HEAD', 'PUT', 'DELETE', 'POST', 'OPTIONS', 'TRACE'];
const UNCOND = [200, 204, 404, 412];
// 标准 dial 的两份配对：Last-Modified 弱（缺省）配 lastModifiedStrong=false，强配 true。
// 策略的 validators.lastModified 与输入里的 lastModifiedStrong 必须同口径，否则 If-Range 日期分支不可比。
const STD_WEAK = validatePolicy({ schema: SCHEMA });
const STD_STRONG = validatePolicy({ schema: SCHEMA, validators: { etag: 'strong', lastModified: 'strong' } });

let dCells = 0;
let dChecked = 0;
for (const method of METHODS) {
  for (const headers of HEADER_SETS) {
    for (const rep of REPS) {
      for (const unconditionalStatus of UNCOND) {
        for (const lastModifiedStrong of [false, true]) {
          dCells += 1;
          const input = { method, headers, representation: rep, unconditionalStatus, lastModifiedStrong };
          const mine = myEvaluateReference(input);
          const ours = evaluateReference(input);
          dChecked += 1;
          if (ours.outcome !== mine.outcome || ours.status !== mine.status || ours.rangeApplied !== mine.rangeApplied
            || JSON.stringify([...ours.ignored].sort()) !== JSON.stringify([...mine.ignored].sort())) {
            fail(`D evaluateReference 与独立重实现不一致：${method} ${JSON.stringify(headers)} ${JSON.stringify(rep)} ${unconditionalStatus} lms=${lastModifiedStrong} 我们=${JSON.stringify({ o: ours.outcome, s: ours.status, r: ours.rangeApplied, i: [...ours.ignored].sort() })} 独立=${JSON.stringify({ o: mine.outcome, s: mine.status, r: mine.rangeApplied, i: [...mine.ignored].sort() })}`);
          }
          const stdPolicy = lastModifiedStrong ? STD_STRONG : STD_WEAK;
          const pol = evaluatePolicy(stdPolicy, input);
          dChecked += 1;
          if (pol.outcome !== mine.outcome || pol.status !== mine.status || pol.rangeApplied !== mine.rangeApplied) {
            fail(`D 标准 dial evaluatePolicy 与独立重实现不一致：${method} ${JSON.stringify(headers)} ${JSON.stringify(rep)} ${unconditionalStatus} lms=${lastModifiedStrong} 我们=${JSON.stringify({ o: pol.outcome, s: pol.status, r: pol.rangeApplied })} 独立=${JSON.stringify({ o: mine.outcome, s: mine.status, r: mine.rangeApplied })}`);
          }
        }
      }
    }
  }
}

// ── E  见证真实性 + F  结论独立重算 ──────────────────────────────
const FIXTURES = readdirSync(FIX_DIR)
  .filter((n) => n.endsWith('.json') && !n.startsWith('request-') && n !== 'invalid-schema.json')
  .sort();

let eChecked = 0;
let eWitnesses = 0;
let fChecked = 0;
let soundCells = 0;

for (const name of FIXTURES) {
  const raw = JSON.parse(readFileSync(join(FIX_DIR, name), 'utf8'));
  const policy = validatePolicy(raw);
  const result = auditPolicy(raw);

  // F：整体结论 / 退出码 / 计数独立重算
  fChecked += 1;
  const expectExit = { sound: 0, flawed: 1, unproven: 3 }[result.verdict];
  if (result.exitCode !== expectExit) fail(`F 退出码与结论不一致：${name} verdict=${result.verdict} exitCode=${result.exitCode}`);
  const anyFlawed = result.findings.some((f) => f.severity === 'critical' || f.severity === 'error' || f.severity === 'warning');
  const anyUnproven = result.findings.some((f) => f.severity === 'unproven');
  const expectVerdict = anyFlawed ? 'flawed' : anyUnproven ? 'unproven' : 'sound';
  if (result.verdict !== expectVerdict) fail(`F 结论与发现严重度不一致：${name} 实得=${result.verdict} 独立重算=${expectVerdict}`);

  const c = result.counts;
  if (c.findings !== result.findings.length) fail(`F counts.findings 不一致：${name} ${c.findings} vs ${result.findings.length}`);
  const witnessCount = result.findings.filter((f) => WITNESS_KINDS.includes(f.witness?.kind)).length;
  if (c.witnesses !== witnessCount) fail(`F counts.witnesses 不一致：${name} ${c.witnesses} vs ${witnessCount}`);
  for (const s of ['critical', 'error', 'warning', 'unproven']) {
    const n = result.findings.filter((f) => f.severity === s).length;
    if (c.bySeverity[s] !== n) fail(`F counts.bySeverity.${s} 不一致：${name} ${c.bySeverity[s]} vs ${n}`);
  }
  if (Object.values(c.bySeverity).reduce((a, b) => a + b, 0) !== result.findings.length) fail(`F bySeverity 求和 ≠ findings 数：${name}`);
  for (const k of WITNESS_KINDS) {
    const n = result.findings.filter((f) => f.witness?.kind === k).length;
    if (c.byKind[k] !== n) fail(`F counts.byKind.${k} 不一致：${name} ${c.byKind[k]} vs ${n}`);
  }
  let lastRank = -1;
  for (const f of result.findings) {
    const rank = RULE_ORDER.get(f.code);
    const rule = RULES_BY_CODE.get(f.code);
    if (rank === undefined || rule === undefined) { fail(`F 未登记的规则码：${name} ${f.code}`); continue; }
    if (rank < lastRank) fail(`F findings 未按规则表排序：${name} ${f.code}`);
    lastRank = rank;
    if (rule.severity !== f.severity) fail(`F 发现严重度与规则表不一致：${name} ${f.code} ${f.severity} vs ${rule.severity}`);
  }

  // E：每一条见证都用两个求值器重新问一遍
  for (const w of collectWitnesses(policy)) {
    eChecked += 1;
    eWitnesses += 1;
    const wit = w.witness;
    if (!RULES_BY_CODE.has(w.code)) fail(`E 见证的规则码未登记：${name} ${w.code}`);
    if (!WITNESS_KINDS.includes(wit.kind)) fail(`E 见证 kind 非法：${name} ${w.code} ${wit.kind}`);
    if (typeof wit.reason !== 'string' || wit.reason.length === 0) fail(`E 见证缺少 reason：${name} ${w.code}`);
    if (typeof wit.method !== 'string' || wit.method.length === 0) fail(`E 见证缺少 method：${name} ${w.code}`);
    if (wit.headers === null || typeof wit.headers !== 'object' || Array.isArray(wit.headers)) fail(`E 见证 headers 不是对象：${name} ${w.code}`);
    if (wit.current === null || typeof wit.current !== 'object') fail(`E 见证缺少 current 表示：${name} ${w.code}`);
    const input = {
      method: wit.method,
      headers: wit.headers,
      representation: wit.current,
      unconditionalStatus: wit.unconditionalStatus,
      lastModifiedStrong: policy.validators.lastModified === 'strong',
    };
    const pol = evaluatePolicy(policy, input);
    const ref = evaluateReference(input);
    if (pol.outcome !== wit.policy.outcome || pol.status !== wit.policy.status) {
      fail(`E 见证记录的策略判定复现不了：${name} ${w.code} 记录=${JSON.stringify(wit.policy)} 复算=${JSON.stringify({ outcome: pol.outcome, status: pol.status })}`);
    }
    if (ref.outcome !== wit.reference.outcome || ref.status !== wit.reference.status) {
      fail(`E 见证记录的参考判定复现不了：${name} ${w.code} 记录=${JSON.stringify(wit.reference)} 复算=${JSON.stringify({ outcome: ref.outcome, status: ref.status })}`);
    }
    if (wit.kind === 'lost-update') {
      if (pol.outcome !== 'perform') fail(`E lost-update 见证但策略没有放行：${name} ${w.code} 策略=${pol.outcome} ${pol.status}`);
      if (typeof wit.client !== 'string' || wit.client.length === 0) fail(`E lost-update 见证缺少 client：${name} ${w.code}`);
      if (!wit.read || !wit.concurrent) fail(`E lost-update 见证缺少 read / concurrent 三元组：${name} ${w.code}`);
      const refPerforms = w.code === 'CP101' || w.code === 'CP110';
      if (refPerforms && !(ref.outcome === 'perform' && ref.status === pol.status)) {
        fail(`E ${w.code} 的参考求值器也应放行：${name} 参考=${ref.outcome} ${ref.status} 策略=${pol.status}`);
      }
      if (!refPerforms && !(ref.outcome === 'precondition-failed' && ref.status === 412)) {
        fail(`E ${w.code} 的参考求值器应回 412：${name} 参考=${ref.outcome} ${ref.status}`);
      }
    } else if (wit.kind === 'unusable') {
      if (!(pol.outcome === 'precondition-failed' && pol.status === 412 && ref.status === 412)) {
        fail(`E unusable 见证两侧都应为 412：${name} ${w.code} 策略=${pol.outcome} ${pol.status} 参考=${ref.outcome} ${ref.status}`);
      }
    } else if (wit.kind === 'divergence') {
      if (pol.outcome === ref.outcome && pol.status === ref.status) {
        fail(`E divergence 见证两侧判定相同：${name} ${w.code} ${pol.outcome} ${pol.status}`);
      }
    }
  }
}

// F（续）：sound 夹具在一批独立扰动请求上既不放行该拦截的写，也与参考求值器逐条一致
const soundRaw = JSON.parse(readFileSync(join(FIX_DIR, 'sound.json'), 'utf8'));
const soundPolicy = validatePolicy(soundRaw);
const SOUND_HEADERS = [
  {},
  { 'If-Match': '"v0"' },
  { 'If-Match': 'W/"v1"' },
  { 'If-Match': '"v1"' },
  { 'If-Match': '*' },
  { 'If-Unmodified-Since': DM },
  { 'If-Unmodified-Since': D0 },
  { 'If-None-Match': '*' },
  { 'If-None-Match': '"v1"' },
  { 'If-None-Match': '"v0"' },
  { 'If-Match': '"v0"', 'If-None-Match': '"v1"' },
];
const SOUND_REPS = [
  { exists: true, etag: '"v1"', lastModified: D0 },
  { exists: true, etag: '"v1"', lastModified: D1 },
  { exists: false },
];

function independentShouldBlock(headers, rep) {
  if (Object.prototype.hasOwnProperty.call(headers, 'If-Match')) {
    const v = headers['If-Match'];
    if (v === '*') return !rep.exists;
    if (v === '"v1"') return !(rep.exists && rep.etag === '"v1"');
    return true; // 陈旧标签或弱标签：强比较必然失败
  }
  if (Object.prototype.hasOwnProperty.call(headers, 'If-Unmodified-Since')) {
    if (!rep.exists || !rep.lastModified) return false;
    const lm = myParseDate(rep.lastModified);
    const d = myParseDate(headers['If-Unmodified-Since']);
    if (lm === null || d === null) return false;
    return !(lm <= d);
  }
  if (Object.prototype.hasOwnProperty.call(headers, 'If-None-Match')) {
    const v = headers['If-None-Match'];
    if (v === '*') return rep.exists;
    if (v === '"v1"') return rep.exists && (rep.etag === '"v1"' || rep.etag === 'W/"v1"');
    return false;
  }
  return false;
}

for (const method of ['PUT', 'POST', 'DELETE', 'PATCH']) {
  for (const headers of SOUND_HEADERS) {
    for (const rep of SOUND_REPS) {
      for (const unconditionalStatus of [200, 201, 204]) {
        soundCells += 1;
        fChecked += 1;
        const input = { method, headers, representation: rep, unconditionalStatus, lastModifiedStrong: true };
        const pol = evaluatePolicy(soundPolicy, input);
        const ref = evaluateReference(input);
        if (pol.outcome !== ref.outcome || pol.status !== ref.status || pol.rangeApplied !== ref.rangeApplied) {
          fail(`F sound 策略在扰动请求上与参考不一致：${method} ${JSON.stringify(headers)} ${JSON.stringify(rep)} ${unconditionalStatus} 策略=${pol.outcome} ${pol.status} 参考=${ref.outcome} ${ref.status}`);
        }
        const block = independentShouldBlock(headers, rep);
        if (block && !(pol.outcome === 'precondition-failed' && pol.status === 412)) {
          fail(`F sound 策略放行了应当被拦截的写：${method} ${JSON.stringify(headers)} ${JSON.stringify(rep)} 策略=${pol.outcome} ${pol.status}`);
        }
        if (!block && !(pol.outcome === 'perform' && pol.status === unconditionalStatus)) {
          fail(`F sound 策略拦截了不应被拦截的写：${method} ${JSON.stringify(headers)} ${JSON.stringify(rep)} 策略=${pol.outcome} ${pol.status} 期望=${unconditionalStatus}`);
        }
      }
    }
  }
}

// ── 输出 ─────────────────────────────────────────────────────────
const out = [];
out.push('condproof · 外部基准与独立重实现交叉验证');
out.push('');
out.push(`外部基准：preconform 语料（MIT）preconditions.json ${PRECONDITIONS.cases.length} 条 · dates.json ${DATES.cases.length} 条 · etag.json ${ETAGS.cases.length} 条；独立重写的 RFC 9110 §13 六步参考求值器`);
out.push('');
out.push(`A  参考求值器 vs 外部语料 preconditions.json（${aChecked} 条）一致：${aChecked - count('A')} / ${aChecked}`);
out.push(`B  HTTP 日期解析 vs 外部语料 dates.json（${bChecked} 条）一致：${bChecked - count('B')} / ${bChecked}`);
out.push(`C  实体标签列表解析 vs 外部语料 etag.json（${cChecked} 条）一致：${cChecked - count('C')} / ${cChecked}`);
out.push(`D  独立重写六步参考求值器 vs evaluateReference / 标准 dial evaluatePolicy（${dCells} 格 × 2）一致：${dChecked - count('D')} / ${dChecked}`);
out.push(`E  见证真实性（${FIXTURES.length} 份夹具的 ${eWitnesses} 条见证由两个求值器复核）通过：${eChecked - count('E')} / ${eChecked}`);
out.push(`F  结论 / 退出码 / 计数独立重算 + sound 夹具扰动请求（${soundCells} 条）通过：${fChecked - count('F')} / ${fChecked}`);
out.push('');
if (failures.length === 0) {
  out.push('结论 外部基准与独立重实现完全一致');
} else {
  out.push(`不一致 ${failures.length} 项：`);
  for (const f of failures.slice(0, 20)) out.push(`  - ${f}`);
  if (failures.length > 20) out.push(`  ...（还有 ${failures.length - 20} 项）`);
  out.push('');
  out.push('结论 外部基准发现不一致');
}
out.push(`退出码 ${failures.length === 0 ? 0 : 1}`);
process.stdout.write(`${out.join('\n')}\n`);
process.exitCode = failures.length === 0 ? 0 : 1;
