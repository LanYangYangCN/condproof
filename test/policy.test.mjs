import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEMA, RFC_ORDER, RFC_IGNORE_METHODS, validatePolicy, opaqueSteps, PolicyError,
} from '../src/index.mjs';

const raw = (extra = {}) => ({ schema: SCHEMA, ...extra });

test('policy：缺省 dial 就是 RFC 9110 的默认语义', () => {
  const p = validatePolicy(raw());
  assert.equal(p.name, 'unnamed');
  assert.deepEqual(p.validators, { etag: 'strong', lastModified: 'weak' });
  assert.equal(p.ifMatch, 'strong');
  assert.equal(p.ifUnmodifiedSince, 'standard');
  assert.equal(p.ifNoneMatch, 'weak');
  assert.equal(p.ifNoneMatchStar, 'exists');
  assert.equal(p.ifModifiedSince, 'standard');
  assert.equal(p.ifRange, 'standard');
  assert.deepEqual(p.order, RFC_ORDER);
  assert.equal(p.non2xx, 'ignore-preconditions');
  assert.deepEqual(p.ignoreMethods, RFC_IGNORE_METHODS);
});

test('policy：未知字段与非法枚举一律 PolicyError', () => {
  assert.throws(() => validatePolicy(raw({ bogus: 1 })), PolicyError);
  assert.throws(() => validatePolicy(raw({ validators: { etag: 'strong', x: 1 } })), PolicyError);
  assert.throws(() => validatePolicy(raw({ ifMatch: 'sometimes' })), PolicyError);
  assert.throws(() => validatePolicy(raw({ ifNoneMatchStar: 'maybe' })), PolicyError);
  assert.throws(() => validatePolicy(raw({ ifRange: 'date-lt' })), PolicyError);
  assert.throws(() => validatePolicy(raw({ non2xx: 'short-circuit' })), PolicyError);
  assert.throws(() => validatePolicy(raw({ validators: { lastModified: 'medium' } })), PolicyError);
  assert.throws(() => validatePolicy(null), PolicyError);
  assert.throws(() => validatePolicy([]), PolicyError);
  assert.throws(() => validatePolicy(raw({ name: '' })), PolicyError);
  assert.throws(() => validatePolicy(raw({ name: 7 })), PolicyError);
});

test('policy：order 必须是五个步骤的一个排列', () => {
  assert.throws(() => validatePolicy(raw({ order: 'ifMatch' })), PolicyError);
  assert.throws(() => validatePolicy(raw({ order: ['ifMatch', 'ifUnmodifiedSince', 'ifNoneMatch', 'ifModifiedSince'] })), /恰好列出 5 个步骤/);
  assert.throws(() => validatePolicy(raw({ order: ['ifMatch', 'ifMatch', 'ifNoneMatch', 'ifModifiedSince', 'ifRange'] })), /出现了两次/);
  assert.throws(() => validatePolicy(raw({ order: ['ifMatch', 'ifUnmodifiedSince', 'ifNoneMatch', 'ifModifiedSince', 'ifRanges'] })), /不认识的步骤/);
  const ok = validatePolicy(raw({ order: ['ifRange', 'ifModifiedSince', 'ifNoneMatch', 'ifUnmodifiedSince', 'ifMatch'] }));
  assert.deepEqual(ok.order, ['ifRange', 'ifModifiedSince', 'ifNoneMatch', 'ifUnmodifiedSince', 'ifMatch']);
});

test('policy：ignoreMethods 归一为大写并拒绝重复与非法方法名', () => {
  const p = validatePolicy(raw({ ignoreMethods: ['options', 'trace'] }));
  assert.deepEqual(p.ignoreMethods, ['OPTIONS', 'TRACE']);
  assert.deepEqual(validatePolicy(raw({ ignoreMethods: [] })).ignoreMethods, []);
  assert.throws(() => validatePolicy(raw({ ignoreMethods: ['PUT', 'put'] })), /出现了两次/);
  assert.throws(() => validatePolicy(raw({ ignoreMethods: ['P UT'] })), /不是合法方法名/);
  assert.throws(() => validatePolicy(raw({ ignoreMethods: [1] })), /必须是字符串/);
  assert.throws(() => validatePolicy(raw({ ignoreMethods: 'PUT' })), /必须是方法名数组/);
});

test('policy：opaqueSteps 按步骤顺序列出 opaque 步骤', () => {
  assert.deepEqual(opaqueSteps(validatePolicy(raw())), []);
  const p = validatePolicy(raw({ ifRange: 'opaque', ifMatch: 'opaque', ifNoneMatch: 'opaque' }));
  assert.deepEqual(opaqueSteps(p), ['ifMatch', 'ifNoneMatch', 'ifRange']);
  assert.deepEqual(opaqueSteps(validatePolicy(raw({ ifUnmodifiedSince: 'opaque' }))), ['ifUnmodifiedSince']);
});

test('policy：schema 缺失或不匹配被拒绝', () => {
  assert.throws(() => validatePolicy({}), /schema 必须是/);
  assert.throws(() => validatePolicy({ schema: 'condproof.policy.v2' }), PolicyError);
  assert.throws(() => validatePolicy({ schema: 1 }), PolicyError);
});
