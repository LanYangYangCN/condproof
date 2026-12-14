import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const BIN = join(ROOT, 'bin', 'condproof.mjs');
const FIX = (name) => join(ROOT, 'examples', 'fixtures', name);
const lastLine = (s) => s.replace(/\n$/, '').split('\n').pop();

function run(args, opts = {}) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env,
    input: opts.input,
    maxBuffer: 16 * 1024 * 1024,
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test('cli：--version 打印版本并退出 0', () => {
  const r = run(['--version']);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'condproof 0.1.0\n');
  assert.equal(run(['version']).stdout, 'condproof 0.1.0\n');
});

test('cli：--help 打印用法并退出 0', () => {
  const r = run(['--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /用法：/);
  assert.match(r.stdout, /audit <policy\.json\|-> \[--json\] \[--quiet\]/);
  assert.match(r.stdout, /check-request <policy\.json\|-> <request\.json\|->/);
  assert.match(r.stdout, /退出码：/);
  assert.equal(run(['help']).status, 0);
});

test('cli：无参数打印用法并退出 2', () => {
  const r = run([]);
  assert.equal(r.status, 2);
  assert.match(r.stdout, /用法：/);
});

test('cli：未知子命令退出 2 并给出用法错误', () => {
  const r = run(['frobnicate']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /用法错误：未知子命令：frobnicate/);
});

test('cli：audit sound 夹具 —— 退出码 0，末行 退出码 0', () => {
  const r = run(['audit', FIX('sound.json')]);
  assert.equal(r.status, 0);
  assert.equal(lastLine(r.stdout), '退出码 0');
  assert.match(r.stdout, /结论 sound —— /);
  assert.match(r.stdout, /发现（0）：无/);
  assert.equal(r.stderr, '');
});

test('cli：audit flawed 夹具 —— 退出码 1，末行 退出码 1', () => {
  const r = run(['audit', FIX('defaults.json')]);
  assert.equal(r.status, 1);
  assert.equal(lastLine(r.stdout), '退出码 1');
  assert.match(r.stdout, /CP110/);
  assert.match(r.stdout, /结论 flawed —— /);
  assert.equal(r.stderr, '');
});

test('cli：audit unproven 夹具 —— 退出码 3，屏幕上的退出码行与真实退出码一致', () => {
  const r = run(['audit', FIX('opaque-step.json')]);
  assert.equal(r.status, 3);
  assert.equal(lastLine(r.stdout), '退出码 3');
  assert.match(r.stdout, /结论 unproven —— /);
  assert.match(r.stdout, /CP150/);
});

test('cli：audit --quiet 只输出结论词与退出码行', () => {
  const r = run(['audit', FIX('defaults.json'), '--quiet']);
  assert.equal(r.status, 1);
  assert.equal(r.stdout, 'flawed\n退出码 1\n');
  assert.equal(run(['audit', FIX('sound.json'), '--quiet']).stdout, 'sound\n退出码 0\n');
  assert.equal(run(['audit', FIX('opaque-step.json'), '--quiet']).stdout, 'unproven\n退出码 3\n');
});

test('cli：audit --json 输出纯 JSON 且带 version 与 exitCode', () => {
  const r = run(['audit', FIX('inm-ignored.json'), '--json']);
  assert.equal(r.status, 1);
  assert.equal(r.stdout.includes('退出码'), false);
  const obj = JSON.parse(r.stdout);
  assert.equal(obj.version, '0.1.0');
  assert.equal(obj.verdict, 'flawed');
  assert.equal(obj.exitCode, 1);
  assert.deepEqual(obj.findings.map((f) => f.code), ['CP112', 'CP116']);
});

test('cli：audit 非法策略 → 退出 2 并给出策略错误', () => {
  const r = run(['audit', FIX('invalid-schema.json')]);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /策略错误：schema 必须是 "condproof\.policy\.v1"/);
});

test('cli：读不到策略文件 → 退出 2', () => {
  const r = run(['audit', FIX('no-such-file.json')]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /用法错误：读不到输入文件/);
});

test('cli：从 stdin 读策略（-）', () => {
  const text = readFileSync(FIX('sound.json'), 'utf8');
  const r = run(['audit', '-'], { input: text });
  assert.equal(r.status, 0);
  assert.equal(lastLine(r.stdout), '退出码 0');
  const bad = run(['audit', '-'], { input: '{not json' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /用法错误：输入不是合法 JSON/);
});

test('cli：子命令不接受不属于它的标志（rules 不认识 --quiet）', () => {
  const r = run(['rules', '--quiet']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /用法错误：子命令 rules 不认识标志 --quiet/);
  const r2 = run(['audit', FIX('sound.json'), '--bogus']);
  assert.equal(r2.status, 2);
  assert.match(r2.stderr, /用法错误：子命令 audit 不认识标志 --bogus/);
});

test('cli：audit 缺少参数 → 退出 2', () => {
  const r = run(['audit']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /用法错误：audit 需要第一个参数/);
});

test('cli：check-request 给出 agree / diverge / unknown 与对应退出码', () => {
  const agree = run(['check-request', FIX('sound.json'), FIX('request-put-stale-if-match.json')]);
  assert.equal(agree.status, 0);
  assert.equal(lastLine(agree.stdout), '退出码 0');
  assert.match(agree.stdout, /结论 agree —— /);
  const diverge = run(['check-request', FIX('ifmatch-ignored.json'), FIX('request-put-stale-if-match.json')]);
  assert.equal(diverge.status, 1);
  assert.equal(lastLine(diverge.stdout), '退出码 1');
  assert.match(diverge.stdout, /结论 diverge（CP111） —— /);
  const unknown = run(['check-request', FIX('opaque-step.json'), FIX('request-get-if-none-match.json')]);
  assert.equal(unknown.status, 3);
  assert.equal(lastLine(unknown.stdout), '退出码 3');
  assert.match(unknown.stdout, /结论 unknown（CP150） —— /);
});

test('cli：check-request 缺少请求参数 → 退出 2', () => {
  const r = run(['check-request', FIX('sound.json')]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /用法错误：check-request 需要第二个参数/);
  const r2 = run(['check-request']);
  assert.equal(r2.status, 2);
  assert.match(r2.stderr, /用法错误：check-request 需要第一个参数/);
});

test('cli：check-request --json 输出带 decision 与 exitCode', () => {
  const r = run(['check-request', FIX('ifrange-date-le.json'), FIX('request-get-if-range-late-date.json'), '--json']);
  assert.equal(r.status, 1);
  assert.equal(r.stdout.includes('退出码'), false);
  const obj = JSON.parse(r.stdout);
  assert.equal(obj.version, '0.1.0');
  assert.equal(obj.decision, 'diverge');
  assert.equal(obj.code, 'CP141');
  assert.equal(obj.exitCode, 1);
  assert.equal(obj.policyResult.status, 206);
  assert.equal(obj.referenceResult.status, 200);
});

test('cli：rules 列出全部规则并退出 0', () => {
  const r = run(['rules']);
  assert.equal(r.status, 0);
  assert.equal(lastLine(r.stdout), '退出码 0');
  assert.match(r.stdout, /规则表（25 条 \/ 6 层）/);
  for (const code of ['CP101', 'CP110', 'CP120', 'CP130', 'CP140', 'CP150', 'CP151']) {
    assert.ok(r.stdout.includes(code), code);
  }
  const j = run(['rules', '--json']);
  assert.equal(j.status, 0);
  const obj = JSON.parse(j.stdout);
  assert.equal(obj.version, '0.1.0');
  assert.equal(obj.rules.length, 25);
});
