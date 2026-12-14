import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SCHEMA, validatePolicy, auditPolicy, checkPolicy, crossCheck, checkRequest, finding,
  PolicyError, RULE_ORDER, WITNESS_KINDS,
} from '../src/index.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FIX = (name) => JSON.parse(readFileSync(join(ROOT, 'examples', 'fixtures', name), 'utf8'));
const strong = { etag: 'strong', lastModified: 'strong' };
const P = (extra = {}) => ({ schema: SCHEMA, validators: strong, ...extra });

// 夹具 → [结论, 退出码, 规则码（按规则表顺序）]
const TABLE = {
  'sound.json': ['sound', 0, []],
  'defaults.json': ['flawed', 1, ['CP110']],
  'no-validators.json': ['flawed', 1, ['CP101']],
  'weak-etag.json': ['flawed', 1, ['CP102']],
  'ifmatch-ignored.json': ['flawed', 1, ['CP111']],
  'inm-ignored.json': ['flawed', 1, ['CP112', 'CP116']],
  'star-always-true.json': ['flawed', 1, ['CP113']],
  'ius-ignored.json': ['flawed', 1, ['CP114']],
  'put-ignored.json': ['flawed', 1, ['CP115']],
  'ifmatch-weak-compare.json': ['flawed', 1, ['CP120']],
  'weak-etag-weak-compare.json': ['flawed', 1, ['CP121']],
  'inm-strong-compare.json': ['flawed', 1, ['CP122']],
  'star-always-false.json': ['flawed', 1, ['CP123']],
  'order-swapped.json': ['flawed', 1, ['CP130']],
  'non2xx-evaluate-first.json': ['flawed', 1, ['CP131']],
  'methods-not-ignored.json': ['flawed', 1, ['CP132']],
  'ims-always.json': ['flawed', 1, ['CP133']],
  'ius-always.json': ['flawed', 1, ['CP134']],
  'ims-ignored.json': ['flawed', 1, ['CP135']],
  'ifrange-weak-etag.json': ['flawed', 1, ['CP140']],
  'ifrange-date-le.json': ['flawed', 1, ['CP141']],
  'ifrange-ignored.json': ['flawed', 1, ['CP142']],
  'ifrange-date-exact-weak-lm.json': ['flawed', 1, ['CP110', 'CP143']],
  'opaque-step.json': ['unproven', 3, ['CP150']],
  'opaque-plus-flaw.json': ['flawed', 1, ['CP114', 'CP150']],
};

test('audit：sound 夹具结论 sound、退出码 0、无发现', () => {
  const r = auditPolicy(FIX('sound.json'));
  assert.equal(r.verdict, 'sound');
  assert.equal(r.exitCode, 0);
  assert.deepEqual(r.findings, []);
  assert.equal(r.proof.status, 'sound');
  assert.equal(r.counts.findings, 0);
  assert.equal(r.counts.witnesses, 0);
  assert.equal(r.schema, 'condproof.policy.v1');
  assert.equal(r.name, 'sound-strong-validators');
});

test('audit：默认 dial 夹具结论 flawed 并由 CP110 给出 lost-update 见证', () => {
  const r = auditPolicy(FIX('defaults.json'));
  assert.equal(r.verdict, 'flawed');
  assert.equal(r.exitCode, 1);
  assert.deepEqual(r.findings.map((f) => f.code), ['CP110']);
  const f = r.findings[0];
  assert.equal(f.layer, 'guard');
  assert.equal(f.severity, 'critical');
  assert.equal(f.title, 'lost-update-if-unmodified-since');
  assert.equal(f.subject, 'rfc-defaults');
  assert.equal(f.witness.kind, 'lost-update');
  assert.equal(r.proof.status, 'unsound');
  assert.equal(r.counts.byKind['lost-update'], 1);
});

test('audit：unproven 夹具结论 unproven、退出码 3，且不折叠成 sound', () => {
  const r = auditPolicy(FIX('opaque-step.json'));
  assert.equal(r.verdict, 'unproven');
  assert.equal(r.exitCode, 3);
  assert.deepEqual(r.findings.map((f) => f.code), ['CP150']);
  assert.equal(r.findings[0].severity, 'unproven');
  assert.equal(r.findings[0].witness.kind, 'unmodeled');
  assert.equal(r.findings[0].witness.step, 'ifNoneMatch');
  assert.equal(r.proof.status, 'unproven');
  assert.deepEqual(r.policy.opaqueSteps, ['ifNoneMatch']);
});

test('audit：opaque 与缺陷并存时 flawed 优先于 unproven', () => {
  const r = auditPolicy(FIX('opaque-plus-flaw.json'));
  assert.equal(r.verdict, 'flawed');
  assert.equal(r.exitCode, 1);
  assert.deepEqual(r.findings.map((f) => f.code), ['CP114', 'CP150']);
  assert.equal(r.proof.status, 'unsound');
  assert.equal(r.counts.bySeverity.unproven, 1);
  assert.equal(r.counts.bySeverity.critical, 1);
});

test('audit：每个策略夹具的结论与退出码一致', () => {
  const files = readdirSync(join(ROOT, 'examples', 'fixtures'))
    .filter((n) => n.endsWith('.json') && !n.startsWith('request-') && n !== 'invalid-schema.json')
    .sort();
  assert.deepEqual(files, Object.keys(TABLE).sort());
  for (const file of files) {
    const [verdict, exitCode, codes] = TABLE[file];
    const r = auditPolicy(FIX(file));
    assert.equal(r.verdict, verdict, `${file}: verdict`);
    assert.equal(r.exitCode, exitCode, `${file}: exitCode`);
    assert.deepEqual(r.findings.map((f) => f.code), codes, `${file}: codes`);
  }
});

test('audit：findings 按规则表顺序排序', () => {
  for (const file of Object.keys(TABLE)) {
    const r = auditPolicy(FIX(file));
    const idx = r.findings.map((f) => RULE_ORDER.get(f.code));
    for (let i = 1; i < idx.length; i += 1) assert.ok(idx[i - 1] < idx[i], `${file}: 规则顺序`);
  }
  // 规则表里 CP114 在 CP150 之前、CP112 在 CP116 之前
  assert.ok(RULE_ORDER.get('CP114') < RULE_ORDER.get('CP150'));
  assert.ok(RULE_ORDER.get('CP112') < RULE_ORDER.get('CP116'));
});

test('audit：counts 与 findings 一致（bySeverity 求和 = findings 数）', () => {
  for (const file of Object.keys(TABLE)) {
    const r = auditPolicy(FIX(file));
    const c = r.counts;
    assert.equal(c.findings, r.findings.length, file);
    assert.equal(Object.values(c.bySeverity).reduce((a, b) => a + b, 0), c.findings, file);
    assert.equal(Object.values(c.byKind).reduce((a, b) => a + b, 0), c.witnesses, file);
    const concrete = r.findings.filter((f) => WITNESS_KINDS.includes(f.witness?.kind)).length;
    assert.equal(c.witnesses, concrete, file);
    for (const f of r.findings) {
      assert.ok(Object.prototype.hasOwnProperty.call(c.bySeverity, f.severity), `${file}: ${f.severity}`);
      assert.equal(typeof f.message, 'string');
      assert.ok(f.message.length > 0);
    }
  }
});

test('audit：crossCheck 在 proof=sound 但存在 lost-update 见证时给出 CP151', () => {
  const r = auditPolicy(FIX('ifmatch-ignored.json'), { prove: () => ({ status: 'sound', obligations: [] }) });
  assert.equal(r.proof.status, 'sound');
  assert.deepEqual(r.findings.map((f) => f.code), ['CP111', 'CP151']);
  assert.equal(r.findings[1].witness.source, 'proof:witness-mismatch');
  assert.equal(r.verdict, 'flawed');
  // 直接调 crossCheck：sound + divergence 见证不算矛盾
  const divergence = [finding('CP141', 'p', 'x', { kind: 'divergence' })];
  assert.deepEqual(crossCheck({ status: 'sound', obligations: [] }, divergence, 'p'), []);
  assert.equal(crossCheck({ status: 'sound', obligations: [] }, [finding('CP110', 'p', 'x', { kind: 'lost-update' })], 'p')[0].code, 'CP151');
});

test('audit：crossCheck 在 proof=unsound 但无守卫见证时给出 CP151', () => {
  const r = auditPolicy(FIX('sound.json'), { prove: () => ({ status: 'unsound', obligations: [] }) });
  assert.deepEqual(r.findings.map((f) => f.code), ['CP151']);
  assert.equal(r.findings[0].witness.source, 'proof:missing-witness');
  assert.equal(r.verdict, 'unproven');
  assert.equal(r.exitCode, 3);
  // CP122 是守卫缺陷见证（条件写被放行），即使 kind=divergence 也不算矛盾
  const guard = [finding('CP122', 'p', 'x', { kind: 'divergence' })];
  assert.deepEqual(crossCheck({ status: 'unsound', obligations: [] }, guard, 'p'), []);
  // CP102 是 fail-closed 的 unusable，不算守卫缺陷见证
  const unusable = [finding('CP102', 'p', 'x', { kind: 'unusable' })];
  assert.equal(crossCheck({ status: 'unsound', obligations: [] }, unusable, 'p')[0].code, 'CP151');
});

test('audit：crossCheck 在 proof=unproven 且无 CP150 时给出 CP151', () => {
  const r = auditPolicy(FIX('sound.json'), { prove: () => ({ status: 'unproven', obligations: [] }) });
  assert.deepEqual(r.findings.map((f) => f.code), ['CP151']);
  assert.equal(r.findings[0].witness.source, 'proof:no-reason');
  assert.equal(r.verdict, 'unproven');
  assert.equal(r.exitCode, 3);
  // 有 CP150 的 unproven 不追加 CP151
  const withReason = [finding('CP150', 'p', 'x', { kind: 'unmodeled', step: 'ifMatch' })];
  assert.deepEqual(crossCheck({ status: 'unproven', obligations: [] }, withReason, 'p'), []);
  assert.deepEqual(crossCheck({ status: 'unproven', obligations: [] }, [], 'p')[0].witness.source, 'proof:no-reason');
});

test('audit：checkPolicy 不抛异常地报告合法与非法策略', () => {
  assert.deepEqual(checkPolicy(FIX('sound.json')), { ok: true, errors: [] });
  const bad = checkPolicy({ schema: 'nope' });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors.length, 1);
  assert.match(bad.errors[0], /schema 必须是/);
  assert.equal(checkPolicy(null).ok, false);
  assert.throws(() => auditPolicy({ schema: 'nope' }), PolicyError);
});

test('audit：validatePolicy 拒绝未知字段、重复步骤与非法 schema', () => {
  assert.throws(() => validatePolicy(P({ unknown: true })), PolicyError);
  assert.throws(() => validatePolicy(P({ order: ['ifMatch', 'ifMatch', 'ifNoneMatch', 'ifModifiedSince', 'ifRange'] })), PolicyError);
  assert.throws(() => validatePolicy({ schema: 'x' }), PolicyError);
  assert.throws(() => validatePolicy(P({ ignoreMethods: ['PUT', 'PUT'] })), PolicyError);
});

test('audit：auditPolicy 不修改传入的策略对象', () => {
  const raw = FIX('defaults.json');
  const snapshot = JSON.stringify(raw);
  const r = auditPolicy(raw);
  assert.equal(JSON.stringify(raw), snapshot);
  assert.equal(r.verdict, 'flawed');
  const rawOpaque = FIX('opaque-step.json');
  const snap2 = JSON.stringify(rawOpaque);
  auditPolicy(rawOpaque);
  assert.equal(JSON.stringify(rawOpaque), snap2);
});

test('audit：checkRequest 给出 agree / diverge / unknown 三种决策', () => {
  const agree = checkRequest(FIX('sound.json'), FIX('request-put-stale-if-match.json'));
  assert.equal(agree.decision, 'agree');
  assert.equal(agree.code, null);
  assert.equal(agree.exitCode, 0);
  assert.equal(agree.agrees, true);
  assert.equal(agree.policyResult.outcome, 'precondition-failed');
  assert.equal(agree.policyResult.status, 412);
  assert.equal(agree.policyResult.rangeApplied, false);
  assert.equal(agree.request.method, 'PUT');
  assert.equal(agree.request.headers['if-match'], '"v1"');

  const diverge = checkRequest(FIX('ifmatch-ignored.json'), FIX('request-put-stale-if-match.json'));
  assert.equal(diverge.decision, 'diverge');
  assert.equal(diverge.code, 'CP111');
  assert.equal(diverge.exitCode, 1);
  assert.equal(diverge.agrees, false);
  assert.equal(diverge.policyResult.outcome, 'perform');
  assert.equal(diverge.referenceResult.status, 412);
  assert.equal(diverge.policyResult.steps[0].action, 'ignored');

  const unknown = checkRequest(FIX('opaque-step.json'), FIX('request-get-if-none-match.json'));
  assert.equal(unknown.decision, 'unknown');
  assert.equal(unknown.code, 'CP150');
  assert.equal(unknown.exitCode, 3);
  assert.equal(unknown.policyResult.outcome, 'unknown');
  assert.equal(unknown.policyResult.status, null);
});

test('audit：checkRequest 对策略与参考分歧给出对应规则码', () => {
  const table = [
    ['order-swapped.json', 'request-get-match-vs-none-match.json', 'CP130'],
    ['ifrange-date-le.json', 'request-get-if-range-late-date.json', 'CP141'],
    ['ifrange-weak-etag.json', 'request-get-if-range-weak.json', 'CP140'],
    ['ims-ignored.json', 'request-get-imf.json', 'CP135'],
    ['inm-ignored.json', 'request-get-if-none-match.json', 'CP116'],
    ['star-always-true.json', 'request-put-stale-if-match.json', null],
  ];
  for (const [p, r, code] of table) {
    const info = checkRequest(FIX(p), FIX(r));
    assert.equal(info.code, code, `${p} + ${r}`);
    if (code === null) {
      assert.equal(info.decision, 'agree', `${p} + ${r}`);
      assert.equal(info.exitCode, 0, `${p} + ${r}`);
    } else {
      assert.equal(info.decision, 'diverge', `${p} + ${r}`);
      assert.equal(info.exitCode, 1, `${p} + ${r}`);
    }
  }
  // 弱验证器下的同秒写：RFC 参考同样执行 → agree（缺陷在验证器强度，不在求值）
  const sameSecond = checkRequest(FIX('defaults.json'), FIX('request-put-ius-same-second.json'));
  assert.equal(sameSecond.decision, 'agree');
  assert.equal(sameSecond.policyResult.status, 204);
  assert.equal(sameSecond.referenceResult.status, 204);
});

test('audit：checkRequest 对非法请求抛 PolicyError', () => {
  assert.throws(() => checkRequest(FIX('sound.json'), { method: 'B@D' }), PolicyError);
  assert.throws(() => checkRequest(FIX('sound.json'), { unconditionalStatus: 42 }), PolicyError);
  assert.throws(() => checkRequest({ schema: 'nope' }, FIX('request-put-stale-if-match.json')), PolicyError);
  assert.throws(() => checkRequest(FIX('sound.json'), null), PolicyError);
});
