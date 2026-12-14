import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  screenText, show, withExit, renderAudit, renderCheckRequest, renderRules, toJson,
  auditPolicy, checkRequest, RULES, LAYERS, VERSION,
} from '../src/index.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FIX = (name) => JSON.parse(readFileSync(join(ROOT, 'examples', 'fixtures', name), 'utf8'));

test('report：screenText 转义控制字符', () => {
  assert.equal(screenText('a\nb'), 'a\\nb');
  assert.equal(screenText('a\rb'), 'a\\rb');
  assert.equal(screenText('a\tb'), 'a\\tb');
  assert.equal(screenText('a\u0000b'), 'a\\u0000b');
  assert.equal(screenText('a\u007fb'), 'a\\u007Fb');
  assert.equal(screenText('a\u0085b'), 'a\\u0085b');
  assert.equal(screenText('普通文本 "引号"'), '普通文本 "引号"');
});

test('report：show 输出带引号的字符串字面量', () => {
  assert.equal(show('abc'), '"abc"');
  assert.equal(show('a"b'), '"a\\"b"');
  assert.equal(show('x\ny'), '"x\\ny"');
  assert.equal(show('a\u0085b'), '"a\\u0085b"');
  assert.equal(show(''), '""');
});

test('report：withExit 把退出码追加到最后一行', () => {
  assert.equal(withExit('x', 3), 'x\n退出码 3\n');
  assert.equal(withExit('x\n', 3), 'x\n退出码 3\n');
  assert.equal(withExit('a\nb', 0).split('\n').pop() === '', true);
  assert.equal(withExit('a\nb', 0).replace(/\n$/, '').split('\n').pop(), '退出码 0');
});

test('report：renderAudit --quiet 只输出结论词', () => {
  const r = auditPolicy(FIX('defaults.json'));
  assert.equal(renderAudit(r, { quiet: true }), 'flawed\n');
  assert.equal(renderAudit(auditPolicy(FIX('sound.json')), { quiet: true }), 'sound\n');
  assert.equal(renderAudit(auditPolicy(FIX('opaque-step.json')), { quiet: true }), 'unproven\n');
});

test('report：renderAudit 打印策略汇总、证明义务与发现', () => {
  const r = auditPolicy(FIX('defaults.json'));
  const text = renderAudit(r);
  assert.match(text, /^condproof 0\.1\.0 · HTTP 条件请求前置条件策略审计/);
  assert.match(text, /策略 rfc-defaults · 验证器 ETag=strong Last-Modified=weak/);
  assert.match(text, /结构证明 unsound（6 条义务）：/);
  assert.match(text, /\[unsound \] G-IUS/);
  assert.match(text, /发现（1）：/);
  assert.match(text, /\[critical\] CP110 {2}lost-update-if-unmodified-since/);
  assert.match(text, /见证 1 条（lost-update 1 · divergence 0 · unusable 0）/);
  assert.match(text, /结论 flawed —— /);
  assert.equal(text.includes('退出码'), false);
  assert.equal(text.endsWith('\n'), true);
  const clean = renderAudit(auditPolicy(FIX('sound.json')));
  assert.match(clean, /发现（0）：无/);
  assert.match(clean, /结论 sound —— /);
  const unproven = renderAudit(auditPolicy(FIX('opaque-step.json')));
  assert.match(unproven, /\[unproven\] CP150/);
  assert.match(unproven, /结论 unproven —— /);
});

test('report：renderCheckRequest 打印决策、规则码与 RFC 参考结果', () => {
  const info = checkRequest(FIX('ifmatch-ignored.json'), FIX('request-put-stale-if-match.json'));
  const text = renderCheckRequest(info);
  assert.match(text, /^condproof 0\.1\.0 · 单个请求的判定对照/);
  assert.match(text, /请求 PUT · 请求头 if-match: "v1"/);
  assert.match(text, /策略判定 perform 204（6 步）：/);
  assert.match(text, /\[ignored  \] ifMatch（policy）/);
  assert.match(text, /RFC 9110 §13 参考 precondition-failed 412 · ignored：（无）/);
  assert.match(text, /结论 diverge（CP111） —— /);
  const agree = renderCheckRequest(checkRequest(FIX('sound.json'), FIX('request-put-stale-if-match.json')));
  assert.match(agree, /结论 agree —— 策略判定与 RFC 9110 §13 参考一致：precondition-failed 412/);
  const unknown = renderCheckRequest(checkRequest(FIX('opaque-step.json'), FIX('request-get-if-none-match.json')));
  assert.match(unknown, /策略判定 unknown （无状态码）/);
  assert.match(unknown, /结论 unknown（CP150） —— /);
});

test('report：renderRules 覆盖全部规则码与层', () => {
  const text = renderRules();
  assert.match(text, /规则表（25 条 \/ 6 层）/);
  for (const layer of LAYERS) assert.match(text, new RegExp(`\\[${layer}\\]`));
  for (const r of RULES) {
    assert.match(text, new RegExp(`${r.code}  `), r.code);
    assert.ok(text.includes(r.title), r.title);
  }
  const listed = text.split('\n').filter((l) => /^  CP\d{3}  /.test(l)).length;
  assert.equal(listed, RULES.length);
});

test('report：toJson 带 version 与原始结果', () => {
  const r = auditPolicy(FIX('defaults.json'));
  const text = toJson(r);
  assert.equal(text.endsWith('\n'), true);
  const obj = JSON.parse(text);
  assert.equal(obj.version, VERSION);
  assert.equal(obj.verdict, 'flawed');
  assert.equal(obj.exitCode, 1);
  assert.equal(obj.findings.length, 1);
  assert.equal(obj.findings[0].code, 'CP110');
  assert.equal(text.includes('退出码'), false);
});
