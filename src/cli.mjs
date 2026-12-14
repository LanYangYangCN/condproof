// L6：CLI 层 —— 只做参数解析与输出，不做判定。
// 铁律：不用 process.exit()（管道场景会丢 stdout），一律 process.exitCode + 自然退出；
// 人类可读输出一律经 withExit() 把「退出码 N」追加到最后一行，退出码与屏幕同源；
// --json 输出是纯 JSON（退出码在 JSON 的 exitCode 字段里），不追加文本行。
import { readFileSync } from 'node:fs';
import { auditPolicy, checkRequest } from './audit.mjs';
import { RULES } from './rules.mjs';
import { renderAudit, renderCheckRequest, renderRules, withExit, toJson } from './report.mjs';
import { VERSION } from './version.mjs';
import { UsageError, PolicyError } from './errors.mjs';

const USAGE = `condproof ${VERSION} —— 审一份 HTTP 条件请求前置条件处理策略：并发写下是否守得住 lost update？与 RFC 9110 §13 参考是否一致？

用法：
  condproof audit <policy.json|-> [--json] [--quiet]
  condproof check-request <policy.json|-> <request.json|-> [--json]
  condproof rules [--json]
  condproof --help | --version

输入形状（策略）：
  { "schema": "condproof.policy.v1",
    "name": "可选",
    "validators": { "etag": "strong | weak | none", "lastModified": "strong | weak | none" },
    "ifMatch": "strong | weak | ignore | opaque",
    "ifUnmodifiedSince": "standard | always | ignore | opaque",
    "ifNoneMatch": "weak | strong | ignore | opaque",
    "ifNoneMatchStar": "exists | always-true | always-false",
    "ifModifiedSince": "standard | always | ignore | opaque",
    "ifRange": "standard | weak-etag | date-le | date-exact | ignore | opaque",
    "order": ["ifMatch", "ifUnmodifiedSince", "ifNoneMatch", "ifModifiedSince", "ifRange"],
    "non2xx": "ignore-preconditions | evaluate-first",
    "ignoreMethods": ["CONNECT", "OPTIONS", "TRACE"] }

输入形状（请求，check-request）：
  { "method": "PUT",
    "headers": { "If-Match": "\\"v1\\"" },
    "representation": { "exists": true, "etag": "\\"v1\\"", "lastModified": "Mon, 14 Dec 2026 10:00:00 GMT" },
    "unconditionalStatus": 204,
    "lastModifiedStrong": false }

退出码：
  0  sound     没有任何缺陷见证（lost-update / divergence / unusable），且证明义务闭环
  1  flawed    至少存在一条可复现的缺陷见证
  3  unproven  策略把某步标为 opaque（CP150），或两层证据矛盾（CP151）—— 弃权，不冒充 sound
  2  用法错误 / 策略或请求文件不合法

check-request 的退出码：0 agree / 1 diverge / 3 unknown（走到 opaque 步骤）
`;

const FLAGS = {
  audit: new Set(['json', 'quiet']),
  'check-request': new Set(['json']),
  rules: new Set(['json']),
};

const BOOL_FLAGS = new Set(['json', 'quiet', 'help', 'version']);

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-h') { out.help = true; continue; }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        out[a.slice(2, eq)] = a.slice(eq + 1);
        continue;
      }
      const key = a.slice(2);
      if (BOOL_FLAGS.has(key)) { out[key] = true; continue; }
      const nxt = argv[i + 1];
      if (nxt !== undefined && !nxt.startsWith('--')) { out[key] = nxt; i += 1; } else out[key] = true;
      continue;
    }
    if (a.startsWith('-') && a !== '-') throw new UsageError(`不认识标志 ${a}`);
    out._.push(a);
  }
  return out;
}

function assertKnownFlags(cmd, args) {
  const allowed = FLAGS[cmd];
  if (!allowed) return;
  for (const k of Object.keys(args)) {
    if (k === '_' || k === 'help' || k === 'version') continue;
    if (!allowed.has(k)) {
      throw new UsageError(`子命令 ${cmd} 不认识标志 --${k}（可用：${[...allowed].map((x) => `--${x}`).join(' ') || '无'}）`);
    }
  }
}

function readJson(p) {
  let text;
  if (p === undefined || p === '-') {
    text = readFileSync(0, 'utf8');
  } else {
    try {
      text = readFileSync(p, 'utf8');
    } catch (e) {
      throw new UsageError(`读不到输入文件：${p}（${e.code ?? e.message}）`);
    }
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new UsageError(`输入不是合法 JSON：${e.message}`);
  }
}

export function main(argv) {
  try {
    const args = parseArgs(argv);
    const cmd = args._[0];

    if (args.version || cmd === 'version') {
      process.stdout.write(`condproof ${VERSION}\n`);
      process.exitCode = 0;
      return;
    }
    if (args.help || cmd === undefined || cmd === 'help') {
      process.stdout.write(USAGE);
      process.exitCode = (args.help || cmd === 'help') ? 0 : 2;
      return;
    }

    if (!FLAGS[cmd]) throw new UsageError(`未知子命令：${cmd}`);
    assertKnownFlags(cmd, args);

    if (cmd === 'rules') {
      process.stdout.write(args.json ? toJson({ rules: RULES }) : withExit(renderRules(), 0));
      process.exitCode = 0;
      return;
    }

    if (cmd === 'audit') {
      if (args._[1] === undefined) throw new UsageError('audit 需要第一个参数：策略文件路径（或 - 读 stdin）');
      const r = auditPolicy(readJson(args._[1]));
      process.stdout.write(args.json ? toJson(r) : withExit(renderAudit(r, { quiet: args.quiet === true }), r.exitCode));
      process.exitCode = r.exitCode;
      return;
    }

    if (cmd === 'check-request') {
      if (args._[1] === undefined) throw new UsageError('check-request 需要第一个参数：策略文件路径（或 - 读 stdin）');
      if (args._[2] === undefined) throw new UsageError('check-request 需要第二个参数：请求文件路径（或 - 读 stdin）');
      const info = checkRequest(readJson(args._[1]), readJson(args._[2]));
      process.stdout.write(args.json ? toJson(info) : withExit(renderCheckRequest(info), info.exitCode));
      process.exitCode = info.exitCode;
      return;
    }
  } catch (e) {
    if (e instanceof UsageError) {
      process.stderr.write(`用法错误：${e.message}\n\n${USAGE}`);
      process.exitCode = 2;
      return;
    }
    if (e instanceof PolicyError) {
      process.stderr.write(`策略错误：${e.message}\n`);
      process.exitCode = 2;
      return;
    }
    process.stderr.write(`内部错误：${e.stack ?? e.message}\n`);
    process.exitCode = 2;
  }
}
