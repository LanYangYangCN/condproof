import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SCHEMA, validatePolicy, collectWitnesses, evaluatePolicy, evaluateReference, WITNESS_KINDS,
} from '../src/index.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FIX = (name) => JSON.parse(readFileSync(join(ROOT, 'examples', 'fixtures', name), 'utf8'));
const D0 = 'Mon, 14 Dec 2026 10:00:00 GMT';
const D1 = 'Mon, 14 Dec 2026 10:00:01 GMT';

const policy = (extra = {}) => validatePolicy({
  schema: SCHEMA,
  validators: { etag: 'strong', lastModified: 'strong' },
  ...extra,
});

// 夹具 → 必须由见证搜索构造出的规则码（CP150 / CP151 属 meta 层，不出具体请求见证）
const EXPECTED = {
  'sound.json': [],
  'defaults.json': ['CP110'],
  'no-validators.json': ['CP101'],
  'weak-etag.json': ['CP102'],
  'ifmatch-ignored.json': ['CP111'],
  'inm-ignored.json': ['CP112', 'CP116'],
  'star-always-true.json': ['CP113'],
  'ius-ignored.json': ['CP114'],
  'put-ignored.json': ['CP115'],
  'ifmatch-weak-compare.json': ['CP120'],
  'weak-etag-weak-compare.json': ['CP121'],
  'inm-strong-compare.json': ['CP122'],
  'star-always-false.json': ['CP123'],
  'order-swapped.json': ['CP130'],
  'non2xx-evaluate-first.json': ['CP131'],
  'methods-not-ignored.json': ['CP132'],
  'ims-always.json': ['CP133'],
  'ius-always.json': ['CP134'],
  'ims-ignored.json': ['CP135'],
  'ifrange-weak-etag.json': ['CP140'],
  'ifrange-date-le.json': ['CP141'],
  'ifrange-ignored.json': ['CP142'],
  'ifrange-date-exact-weak-lm.json': ['CP110', 'CP143'],
  'opaque-step.json': [],
  'opaque-plus-flaw.json': ['CP114'],
};

test('witness：sound 策略没有任何见证', () => {
  assert.deepEqual(collectWitnesses(policy()), []);
  assert.deepEqual(collectWitnesses(validatePolicy(FIX('sound.json'))), []);
});

test('witness：lost-update 见证带 read / concurrent / client 三元组', () => {
  const ws = collectWitnesses(validatePolicy(FIX('defaults.json')));
  assert.equal(ws.length, 1);
  const { code, witness } = ws[0];
  assert.equal(code, 'CP110');
  assert.equal(witness.kind, 'lost-update');
  assert.equal(witness.client, 'if-unmodified-since');
  assert.equal(witness.method, 'PUT');
  assert.deepEqual(witness.headers, { 'If-Unmodified-Since': D0 });
  assert.deepEqual(witness.read, { at: D0, etag: '"v1"', lastModified: D0 });
  assert.deepEqual(witness.concurrent, { at: D0, etag: '"v2"', lastModified: D0 });
  assert.deepEqual(witness.current, { exists: true, etag: '"v2"', lastModified: D0 });
  assert.equal(witness.unconditionalStatus, 204);
  assert.deepEqual(witness.policy, { outcome: 'perform', status: 204 });
  // 弱验证器下 RFC 参考同样执行（last-modified <= date 为真）—— 缺陷在验证器强度，不在求值
  assert.deepEqual(witness.reference, { outcome: 'perform', status: 204 });
  assert.equal(typeof witness.reason, 'string');
});

test('witness：weak-etag 给出 unusable 见证且不是 lost-update', () => {
  const ws = collectWitnesses(validatePolicy(FIX('weak-etag.json')));
  assert.equal(ws.length, 1);
  const { code, witness } = ws[0];
  assert.equal(code, 'CP102');
  assert.equal(witness.kind, 'unusable');
  assert.equal(witness.client, 'if-match');
  assert.equal(witness.method, 'PUT');
  assert.deepEqual(witness.headers, { 'If-Match': 'W/"v1"' });
  assert.equal(witness.current.etag, 'W/"v1"');
  assert.deepEqual(witness.policy, { outcome: 'precondition-failed', status: 412 });
  assert.deepEqual(witness.reference, { outcome: 'precondition-failed', status: 412 });
  assert.equal(WITNESS_KINDS.includes(witness.kind), true);
});

test('witness：每个 flawed 夹具都能构造出对应规则码的见证', () => {
  assert.equal(Object.keys(EXPECTED).length, 25);
  for (const [file, codes] of Object.entries(EXPECTED)) {
    const ws = collectWitnesses(validatePolicy(FIX(file)));
    assert.deepEqual(ws.map((w) => w.code).sort(), [...codes].sort(), file);
  }
});

test('witness：见证是具体请求，策略求值器真的放行或真的分歧', () => {
  let checked = 0;
  for (const file of Object.keys(EXPECTED)) {
    const raw = FIX(file);
    const p = validatePolicy(raw);
    for (const { code, witness } of collectWitnesses(p)) {
      const input = {
        method: witness.method,
        headers: witness.headers,
        representation: witness.current,
        unconditionalStatus: witness.unconditionalStatus,
        lastModifiedStrong: p.validators.lastModified === 'strong',
      };
      const pol = evaluatePolicy(p, input);
      const ref = evaluateReference(input);
      checked += 1;
      assert.deepEqual({ outcome: pol.outcome, status: pol.status }, witness.policy, `${file} ${code} policy`);
      assert.deepEqual({ outcome: ref.outcome, status: ref.status }, witness.reference, `${file} ${code} reference`);
      if (witness.kind === 'lost-update') {
        assert.equal(pol.outcome, 'perform', `${file} ${code}: 策略真的执行了陈旧写`);
        if (code === 'CP101' || code === 'CP110') {
          // 没有可用验证器 / 验证器是弱验证器：RFC 参考也只能执行，缺陷在验证器而不在求值
          assert.equal(ref.outcome, 'perform', `${file} ${code}: 参考同样只能执行`);
        } else {
          assert.equal(ref.status, 412, `${file} ${code}: RFC 要求 412`);
        }
      } else if (witness.kind === 'unusable') {
        assert.equal(pol.status, 412, `${file} ${code}`);
        assert.equal(ref.status, 412, `${file} ${code}`);
      } else {
        assert.ok(pol.outcome !== ref.outcome || pol.status !== ref.status, `${file} ${code}: 真的分歧`);
      }
    }
  }
  assert.ok(checked >= 25, `checked=${checked}`);
});

test('witness：时间戳固定，不读系统时钟', () => {
  const p = validatePolicy(FIX('defaults.json'));
  const a = collectWitnesses(p);
  const b = collectWitnesses(p);
  assert.deepEqual(a, b);
  assert.equal(a[0].witness.read.at, D0);
  assert.equal(a[0].witness.concurrent.at, D0);
  const ws = collectWitnesses(validatePolicy(FIX('ius-ignored.json')));
  assert.equal(ws[0].witness.current.lastModified, D1);
  const order = collectWitnesses(validatePolicy(FIX('order-swapped.json')));
  assert.equal(order[0].witness.kind, 'divergence');
  assert.equal(order[0].witness.current.lastModified, D0);
});
