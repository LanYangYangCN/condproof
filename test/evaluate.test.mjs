import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePolicy, evaluatePolicy, evaluateReference, SCHEMA } from '../src/index.mjs';

const D0 = 'Mon, 14 Dec 2026 10:00:00 GMT';
const D1 = 'Mon, 14 Dec 2026 10:00:01 GMT';
const DM = 'Mon, 14 Dec 2026 09:59:50 GMT';

const policy = (extra = {}) => validatePolicy({
  schema: SCHEMA,
  validators: { etag: 'strong', lastModified: 'strong' },
  ...extra,
});

const ignoredOf = (steps) => steps
  .filter((s) => s.action === 'ignored' && s.reason !== 'policy')
  .map((s) => ({
    ifMatch: 'If-Match',
    ifUnmodifiedSince: 'If-Unmodified-Since',
    ifNoneMatch: 'If-None-Match',
    ifModifiedSince: 'If-Modified-Since',
  }[s.step]))
  .filter(Boolean)
  .sort();

test('evaluate：标准 dial 的策略求值器与 RFC 参考在请求网格上逐项一致', () => {
  const std = policy();
  const headerSets = [
    {},
    { 'If-Match': '"v1"' },
    { 'If-Match': '"v0"' },
    { 'If-Match': '*' },
    { 'If-Match': 'W/"v1"' },
    { 'If-Unmodified-Since': D0 },
    { 'If-Unmodified-Since': DM },
    { 'If-Unmodified-Since': 'garbage' },
    { 'If-None-Match': '"v1"' },
    { 'If-None-Match': 'W/"v1"' },
    { 'If-None-Match': '*' },
    { 'If-None-Match': '"v0"' },
    { 'If-None-Match': '' },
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
    { 'If-Match': '"v1"', 'If-Unmodified-Since': DM },
    { 'If-Match': '"v0"', 'If-Unmodified-Since': D0 },
    { 'If-None-Match': '"v0"', 'If-Modified-Since': D0 },
    { 'If-None-Match': '"v1"', 'If-Modified-Since': DM },
    { 'If-Match': '"v1"', 'If-None-Match': '"v1"' },
    { 'If-Match': '"v0"', 'If-None-Match': '"v1"', 'If-Modified-Since': D0 },
  ];
  const reps = [
    { exists: true, etag: '"v1"', lastModified: D0 },
    { exists: true, etag: 'W/"v1"', lastModified: D0 },
    { exists: true, etag: '"v1"', lastModified: D0, note: 'no-lm' },
    { exists: true, etag: null, lastModified: D0 },
    { exists: false, etag: null, lastModified: null },
  ];
  let checked = 0;
  // 策略声明 lastModified=strong ↔ 参考求值器的 lastModifiedStrong=true（见 witness / checkRequest）
  const lastModifiedStrong = std.validators.lastModified === 'strong';
  for (const method of ['GET', 'HEAD', 'PUT', 'DELETE', 'POST', 'OPTIONS']) {
    for (const headers of headerSets) {
      for (const rep of reps) {
        for (const unconditionalStatus of [200, 204, 404, 412]) {
          const cleanRep = rep.note === 'no-lm'
            ? { exists: true, etag: '"v1"' }
            : { exists: rep.exists, etag: rep.etag ?? undefined, lastModified: rep.lastModified ?? undefined };
          const input = { method, headers, representation: cleanRep, unconditionalStatus, lastModifiedStrong };
          const pol = evaluatePolicy(std, input);
          const ref = evaluateReference(input);
          checked += 1;
          assert.equal(pol.outcome, ref.outcome, `${method} ${JSON.stringify(headers)} ${JSON.stringify(rep)} ${unconditionalStatus}`);
          assert.equal(pol.status, ref.status, `${method} ${JSON.stringify(headers)} ${JSON.stringify(rep)} ${unconditionalStatus}`);
          assert.equal(pol.rangeApplied, ref.rangeApplied);
          if (pol.steps.some((s) => s.step === 'perform')) {
            assert.deepEqual(ignoredOf(pol.steps), [...ref.ignored].sort(), `ignored ${method} ${JSON.stringify(headers)}`);
          }
        }
      }
    }
  }
  assert.equal(checked, 6 * headerSets.length * reps.length * 4);
});

test('evaluate：ignore 的步骤记入 steps 且不求值', () => {
  const p = policy({ ifMatch: 'ignore' });
  const r = evaluatePolicy(p, { method: 'PUT', headers: { 'If-Match': '"v0"' }, representation: { exists: true, etag: '"v1"' }, unconditionalStatus: 204 });
  assert.equal(r.outcome, 'perform');
  assert.equal(r.status, 204);
  assert.deepEqual(r.steps[0], { step: 'ifMatch', action: 'ignored', outcome: null, reason: 'policy' });
});

test('evaluate：opaque 步骤返回 unknown 并停下', () => {
  const p = policy({ ifNoneMatch: 'opaque' });
  const hit = evaluatePolicy(p, { method: 'GET', headers: { 'If-None-Match': '"v1"' }, representation: { exists: true, etag: '"v1"' }, unconditionalStatus: 200 });
  assert.equal(hit.outcome, 'unknown');
  assert.equal(hit.status, null);
  assert.equal(hit.steps[hit.steps.length - 1].action, 'opaque');
  assert.equal(hit.steps[hit.steps.length - 1].step, 'ifNoneMatch');
  // 请求里没有 If-None-Match 时该步被 skipped，不会进 opaque
  const miss = evaluatePolicy(p, { method: 'GET', headers: {}, representation: { exists: true, etag: '"v1"' }, unconditionalStatus: 200 });
  assert.equal(miss.outcome, 'perform');
  assert.equal(miss.steps.find((s) => s.step === 'ifNoneMatch').action, 'skipped');
  // ifMatch 的 opaque 步骤同样停下，不按普通标签继续求值
  const pm = policy({ ifMatch: 'opaque' });
  const mhit = evaluatePolicy(pm, { method: 'PUT', headers: { 'If-Match': '"v1"' }, representation: { exists: true, etag: '"v1"' }, unconditionalStatus: 204 });
  assert.equal(mhit.outcome, 'unknown');
  assert.equal(mhit.status, null);
  assert.equal(mhit.steps[mhit.steps.length - 1].action, 'opaque');
  assert.equal(mhit.steps[mhit.steps.length - 1].step, 'ifMatch');
});

test('evaluate：ifMatch weak 比较让 W/ 标签通过', () => {
  const input = { method: 'PUT', headers: { 'If-Match': 'W/"v1"' }, representation: { exists: true, etag: '"v1"' }, unconditionalStatus: 204 };
  assert.equal(evaluatePolicy(policy(), input).status, 412);
  const weak = evaluatePolicy(policy({ ifMatch: 'weak' }), input);
  assert.equal(weak.outcome, 'perform');
  assert.equal(weak.status, 204);
  assert.equal(weak.steps[0].outcome, true);
});

test('evaluate：ifNoneMatch strong 比较让弱标签不匹配', () => {
  const input = { method: 'PUT', headers: { 'If-None-Match': 'W/"v1"' }, representation: { exists: true, etag: '"v1"' }, unconditionalStatus: 204 };
  assert.equal(evaluatePolicy(policy(), input).status, 412);
  assert.equal(evaluatePolicy(policy({ ifNoneMatch: 'strong' }), input).status, 204);
  const bothWeak = { method: 'PUT', headers: { 'If-None-Match': 'W/"v1"' }, representation: { exists: true, etag: 'W/"v1"' }, unconditionalStatus: 204 };
  assert.equal(evaluatePolicy(policy({ ifNoneMatch: 'strong' }), bothWeak).status, 204);
  assert.equal(evaluatePolicy(policy(), bothWeak).status, 412);
});

test('evaluate：ifNoneMatchStar always-true 与 always-false 的语义', () => {
  const exists = { exists: true, etag: '"v1"' };
  const missing = { exists: false };
  const put = (rep) => ({ method: 'PUT', headers: { 'If-None-Match': '*' }, representation: rep, unconditionalStatus: 201 });
  const alwaysTrue = policy({ ifNoneMatchStar: 'always-true' });
  const alwaysFalse = policy({ ifNoneMatchStar: 'always-false' });
  assert.equal(evaluatePolicy(alwaysTrue, put(exists)).status, 201);
  assert.equal(evaluatePolicy(alwaysFalse, put(missing)).status, 412);
  assert.equal(evaluatePolicy(alwaysFalse, put(exists)).status, 412);
  assert.equal(evaluatePolicy(policy(), put(missing)).status, 201);
  assert.equal(evaluatePolicy(policy(), put(exists)).status, 412);
  const get = { method: 'GET', headers: { 'If-None-Match': '*' }, representation: exists, unconditionalStatus: 200 };
  assert.equal(evaluatePolicy(alwaysTrue, get).status, 200);
  assert.equal(evaluatePolicy(policy(), get).status, 304);
});

test('evaluate：ifRange 的 date-le 用小于等于、date-exact 用精确相等', () => {
  const get = (ifRange) => ({ method: 'GET', headers: { Range: 'bytes=0-1', 'If-Range': ifRange }, representation: { exists: true, etag: '"v1"', lastModified: D0 }, unconditionalStatus: 200 });
  assert.equal(evaluatePolicy(policy({ ifRange: 'date-le' }), get(D1)).status, 206);
  assert.equal(evaluatePolicy(policy({ ifRange: 'date-le' }), get(DM)).status, 200);
  assert.equal(evaluatePolicy(policy({ ifRange: 'date-exact' }), get(D1)).status, 200);
  assert.equal(evaluatePolicy(policy({ ifRange: 'date-exact' }), get(D0)).status, 206);
  assert.equal(evaluatePolicy(policy(), get(D0)).status, 206);
  assert.equal(evaluatePolicy(policy({ ifRange: 'weak-etag' }), get('W/"v1"')).status, 206);
  assert.equal(evaluatePolicy(policy(), get('W/"v1"')).status, 200);
  const weakLm = policy({ validators: { etag: 'strong', lastModified: 'weak' } });
  assert.equal(evaluatePolicy(weakLm, get(D0)).status, 200);
});

test('evaluate：ignoreMethods 命中时直接 perform，不记任何步骤求值', () => {
  const p = policy({ ignoreMethods: ['CONNECT', 'OPTIONS', 'TRACE', 'PUT'] });
  const r = evaluatePolicy(p, { method: 'PUT', headers: { 'If-Match': '"v0"' }, representation: { exists: true, etag: '"v1"' }, unconditionalStatus: 204 });
  assert.equal(r.outcome, 'perform');
  assert.equal(r.status, 204);
  assert.deepEqual(r.steps, [{ step: 'gate', action: 'skipped', outcome: null, reason: 'method-ignored' }]);
});

test('evaluate：non2xx 与 ifModifiedSince / ifUnmodifiedSince 的 always 模式', () => {
  const notFound = { method: 'GET', headers: { 'If-Match': '"v0"' }, representation: { exists: false }, unconditionalStatus: 404 };
  assert.equal(evaluatePolicy(policy(), notFound).status, 404);
  assert.equal(evaluatePolicy(policy({ non2xx: 'evaluate-first' }), notFound).status, 412);
  const ims = { method: 'GET', headers: { 'If-None-Match': '"v0"', 'If-Modified-Since': D0 }, representation: { exists: true, etag: '"v1"', lastModified: D0 }, unconditionalStatus: 200 };
  assert.equal(evaluatePolicy(policy({ ifModifiedSince: 'always' }), ims).status, 304);
  const ius = { method: 'PUT', headers: { 'If-Match': '"v1"', 'If-Unmodified-Since': DM }, representation: { exists: true, etag: '"v1"', lastModified: D0 }, unconditionalStatus: 204 };
  assert.equal(evaluatePolicy(policy(), ius).status, 204);
  assert.equal(evaluatePolicy(policy({ ifUnmodifiedSince: 'always' }), ius).status, 412);
});
