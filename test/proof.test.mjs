import test from 'node:test';
import assert from 'node:assert/strict';
import { SCHEMA, validatePolicy, provePolicy } from '../src/index.mjs';

const policy = (extra = {}) => validatePolicy({
  schema: SCHEMA,
  validators: { etag: 'strong', lastModified: 'strong' },
  ...extra,
});
const obligation = (proof, id) => proof.obligations.find((o) => o.id === id);
const statusOf = (proof, id) => obligation(proof, id)?.status;

test('proof：sound 策略的全部义务为 sound', () => {
  const proof = provePolicy(policy());
  assert.equal(proof.status, 'sound');
  assert.deepEqual(proof.obligations.map((o) => o.id), ['G-IF-MATCH', 'G-IUS', 'G-INM-STAR', 'G-INM-TAG', 'G-METHODS', 'G-SOME-GUARD']);
  for (const o of proof.obligations) {
    assert.equal(o.status, 'sound', o.id);
    assert.equal(typeof o.claim, 'string');
    assert.equal(typeof o.detail, 'string');
    assert.ok(o.claim.length > 0 && o.detail.length > 0);
  }
});

test('proof：Last-Modified 弱验证器让 G-IUS 为 unsound 且证明结论为 unsound', () => {
  const proof = provePolicy(policy({ validators: { etag: 'strong', lastModified: 'weak' } }));
  assert.equal(statusOf(proof, 'G-IUS'), 'unsound');
  assert.equal(statusOf(proof, 'G-SOME-GUARD'), 'sound');
  assert.equal(proof.status, 'unsound');
  // 不签发 ETag 时，唯一可用的守卫是 If-Unmodified-Since（弱）→ G-SOME-GUARD 也 unsound
  const noEtag = provePolicy(policy({ validators: { etag: 'none', lastModified: 'weak' } }));
  assert.equal(statusOf(noEtag, 'G-IF-MATCH'), 'sound');
  assert.equal(statusOf(noEtag, 'G-INM-TAG'), 'na');
  assert.equal(statusOf(noEtag, 'G-SOME-GUARD'), 'unsound');
});

test('proof：弱 ETag 加 If-Match 弱比较让 G-IF-MATCH 为 unsound', () => {
  const proof = provePolicy(policy({ validators: { etag: 'weak', lastModified: 'strong' }, ifMatch: 'weak' }));
  assert.equal(statusOf(proof, 'G-IF-MATCH'), 'unsound');
  assert.equal(proof.status, 'unsound');
  // 弱 ETag + 强比较：G-IF-MATCH 仍 sound（fail closed，不可用见 CP102）
  const strong = provePolicy(policy({ validators: { etag: 'weak', lastModified: 'strong' } }));
  assert.equal(statusOf(strong, 'G-IF-MATCH'), 'sound');
  assert.equal(strong.status, 'sound');
  // 强 ETag + 弱比较：陈旧标签的 opaque-tag 不同 → 仍 sound
  const weakCompare = provePolicy(policy({ ifMatch: 'weak' }));
  assert.equal(statusOf(weakCompare, 'G-IF-MATCH'), 'sound');
});

test('proof：ifNoneMatch strong 让 G-INM-TAG 为 unsound', () => {
  const proof = provePolicy(policy({ ifNoneMatch: 'strong' }));
  assert.equal(statusOf(proof, 'G-INM-TAG'), 'unsound');
  assert.equal(proof.status, 'unsound');
  assert.equal(statusOf(proof, 'G-INM-STAR'), 'sound');
  const ignore = provePolicy(policy({ ifNoneMatch: 'ignore' }));
  assert.equal(statusOf(ignore, 'G-INM-STAR'), 'unsound');
  assert.equal(statusOf(ignore, 'G-INM-TAG'), 'unsound');
});

test('proof：状态变更方法进 ignoreMethods 让 G-METHODS 为 unsound', () => {
  for (const m of ['PUT', 'PATCH', 'DELETE', 'POST']) {
    const proof = provePolicy(policy({ ignoreMethods: ['CONNECT', 'OPTIONS', 'TRACE', m] }));
    assert.equal(statusOf(proof, 'G-METHODS'), 'unsound', m);
    assert.equal(proof.status, 'unsound', m);
  }
  const readOnly = provePolicy(policy({ ignoreMethods: ['CONNECT', 'OPTIONS', 'TRACE', 'GET', 'HEAD'] }));
  assert.equal(statusOf(readOnly, 'G-METHODS'), 'sound');
  assert.equal(readOnly.status, 'sound');
});

test('proof：opaque 步骤产生 OPAQUE 义务并把结论降为 unproven', () => {
  const proof = provePolicy(policy({ ifRange: 'opaque' }));
  assert.equal(proof.status, 'unproven');
  assert.equal(statusOf(proof, 'OPAQUE-ifRange'), 'unproven');
  assert.equal(proof.obligations[0].id, 'OPAQUE-ifRange');
  const multi = provePolicy(policy({ ifMatch: 'opaque', ifNoneMatch: 'opaque', ifUnmodifiedSince: 'opaque' }));
  assert.deepEqual(multi.obligations.filter((o) => o.id.startsWith('OPAQUE-')).map((o) => o.id), ['OPAQUE-ifMatch', 'OPAQUE-ifUnmodifiedSince', 'OPAQUE-ifNoneMatch']);
  assert.equal(multi.status, 'unproven');
  // unsound 优先于 unproven
  const mixed = provePolicy(policy({ ifMatch: 'opaque', ignoreMethods: ['CONNECT', 'OPTIONS', 'TRACE', 'PUT'] }));
  assert.equal(mixed.status, 'unsound');
  // 非守卫步骤（ifModifiedSince / ifRange）opaque 不影响守卫义务
  assert.equal(statusOf(proof, 'G-SOME-GUARD'), 'sound');
});

test('proof：不签发任何验证器时 G-SOME-GUARD 为 unsound', () => {
  const proof = provePolicy(policy({ validators: { etag: 'none', lastModified: 'none' } }));
  assert.equal(statusOf(proof, 'G-IUS'), 'na');
  assert.equal(statusOf(proof, 'G-INM-TAG'), 'na');
  assert.equal(statusOf(proof, 'G-SOME-GUARD'), 'unsound');
  assert.equal(proof.status, 'unsound');
  // 两条守卫都不可用（ignore）→ G-SOME-GUARD unsound
  const ignored = provePolicy(policy({ ifMatch: 'ignore', ifUnmodifiedSince: 'ignore' }));
  assert.equal(statusOf(ignored, 'G-SOME-GUARD'), 'unsound');
  // 守卫被 opaque 且没有别的可用守卫 → G-SOME-GUARD unproven
  const opaque = provePolicy(policy({ validators: { etag: 'strong', lastModified: 'none' }, ifMatch: 'opaque' }));
  assert.equal(statusOf(opaque, 'G-IF-MATCH'), 'unproven');
  assert.equal(statusOf(opaque, 'G-IUS'), 'na');
  assert.equal(statusOf(opaque, 'G-SOME-GUARD'), 'unproven');
  // Last-Modified 强时 If-Unmodified-Since 仍可用 → G-SOME-GUARD sound
  assert.equal(statusOf(provePolicy(policy({ ifMatch: 'opaque' })), 'G-SOME-GUARD'), 'sound');
});
