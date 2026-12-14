import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateReference, normalizeRequest, CONDITIONAL_FIELDS } from '../src/index.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CORPUS = join(ROOT, 'examples', 'external', 'preconform', 'corpus', 'preconditions.json');

const D0 = 'Mon, 14 Dec 2026 10:00:00 GMT';
const D1 = 'Mon, 14 Dec 2026 10:00:01 GMT';
const DM = 'Mon, 14 Dec 2026 09:59:50 GMT';
const REP = { exists: true, etag: '"v1"', lastModified: D0 };
const req = (method, headers, rep = REP, extra = {}) => ({
  method, headers, representation: rep, unconditionalStatus: 204, ...extra,
});

test('reference：If-Match 用强比较，不匹配回 412', () => {
  assert.equal(evaluateReference(req('PUT', { 'If-Match': '"v1"' })).status, 204);
  assert.equal(evaluateReference(req('PUT', { 'If-Match': '"v0"' })).status, 412);
  assert.equal(evaluateReference(req('PUT', { 'If-Match': 'W/"v1"' })).status, 412);
  assert.equal(evaluateReference(req('PUT', { 'If-Match': '"v0", "v1"' })).status, 204);
  assert.equal(evaluateReference(req('PUT', { 'If-Match': '*' })).status, 204);
  assert.equal(evaluateReference(req('PUT', { 'If-Match': '*' }, { exists: false })).status, 412);
  assert.equal(evaluateReference(req('PUT', { 'If-Match': '' })).status, 412);
  assert.equal(evaluateReference(req('PUT', { 'If-Match': 'not-a-tag' })).status, 412);
  const r = evaluateReference(req('PUT', { 'If-Match': '"v0"' }));
  assert.equal(r.outcome, 'precondition-failed');
});

test('reference：If-Unmodified-Since 在有 If-Match 时必须被忽略', () => {
  const both = evaluateReference(req('PUT', { 'If-Match': '"v1"', 'If-Unmodified-Since': DM }));
  assert.equal(both.status, 204);
  assert.deepEqual(both.ignored, ['If-Unmodified-Since']);
  assert.equal(evaluateReference(req('PUT', { 'If-Unmodified-Since': D0 })).status, 204);
  assert.equal(evaluateReference(req('PUT', { 'If-Unmodified-Since': D1 })).status, 204);
  assert.equal(evaluateReference(req('PUT', { 'If-Unmodified-Since': DM })).status, 412);
  const bad = evaluateReference(req('PUT', { 'If-Unmodified-Since': 'not a date' }));
  assert.equal(bad.status, 204);
  assert.deepEqual(bad.ignored, ['If-Unmodified-Since']);
  const noLm = evaluateReference(req('PUT', { 'If-Unmodified-Since': DM }, { exists: true, etag: '"v1"' }));
  assert.equal(noLm.status, 204);
  assert.deepEqual(noLm.ignored, ['If-Unmodified-Since']);
  // If-Match 先判且失败 → 412（If-Unmodified-Since 不改变结果）
  const fail = evaluateReference(req('GET', { 'If-Match': '"v0"', 'If-Unmodified-Since': DM }));
  assert.equal(fail.status, 412);
  assert.deepEqual(fail.ignored, ['If-Unmodified-Since']);
});

test('reference：If-None-Match 用弱比较，GET 命中回 304、写方法回 412', () => {
  assert.deepEqual(
    pick(evaluateReference(req('GET', { 'If-None-Match': '"v1"' }, REP, { unconditionalStatus: 200 }))),
    { outcome: 'not-modified', status: 304 },
  );
  assert.equal(evaluateReference(req('GET', { 'If-None-Match': 'W/"v1"' }, REP, { unconditionalStatus: 200 })).status, 304);
  assert.equal(evaluateReference(req('PUT', { 'If-None-Match': '"v1"' })).status, 412);
  assert.equal(evaluateReference(req('PUT', { 'If-None-Match': '*' }, { exists: false }, { unconditionalStatus: 201 })).status, 201);
  assert.equal(evaluateReference(req('PUT', { 'If-None-Match': '*' })).status, 412);
  assert.equal(evaluateReference(req('GET', { 'If-None-Match': '*' }, REP, { unconditionalStatus: 200 })).status, 304);
  assert.equal(evaluateReference(req('GET', { 'If-None-Match': '"v0"' }, REP, { unconditionalStatus: 200 })).status, 200);
  assert.equal(evaluateReference(req('GET', { 'If-None-Match': '' }, REP, { unconditionalStatus: 200 })).status, 200);
  assert.equal(evaluateReference(req('GET', { 'If-None-Match': 'garbage' }, REP, { unconditionalStatus: 200 })).status, 200);
  assert.equal(evaluateReference(req('HEAD', { 'If-None-Match': '"v1"' }, REP, { unconditionalStatus: 200 })).status, 304);
});

test('reference：If-Modified-Since 只在 GET/HEAD 且无 If-None-Match 时求值', () => {
  assert.equal(evaluateReference(req('GET', { 'If-Modified-Since': D0 }, REP, { unconditionalStatus: 200 })).status, 304);
  assert.equal(evaluateReference(req('GET', { 'If-Modified-Since': D1 }, REP, { unconditionalStatus: 200 })).status, 304);
  assert.equal(evaluateReference(req('GET', { 'If-Modified-Since': DM }, REP, { unconditionalStatus: 200 })).status, 200);
  assert.equal(evaluateReference(req('HEAD', { 'If-Modified-Since': D0 }, REP, { unconditionalStatus: 200 })).status, 304);
  const withInm = evaluateReference(req('GET', { 'If-None-Match': '"v0"', 'If-Modified-Since': D0 }, REP, { unconditionalStatus: 200 }));
  assert.equal(withInm.status, 200);
  assert.deepEqual(withInm.ignored, ['If-Modified-Since']);
  const put = evaluateReference(req('PUT', { 'If-Modified-Since': D0 }));
  assert.equal(put.status, 204);
  assert.deepEqual(put.ignored, ['If-Modified-Since']);
  const bad = evaluateReference(req('GET', { 'If-Modified-Since': 'nope' }, REP, { unconditionalStatus: 200 }));
  assert.equal(bad.status, 200);
  assert.deepEqual(bad.ignored, ['If-Modified-Since']);
});

test('reference：If-Range 用强比较，日期必须精确等于 Last-Modified', () => {
  const get = (ifRange, extra = {}) => evaluateReference(req('GET', { Range: 'bytes=0-1', 'If-Range': ifRange }, REP, { unconditionalStatus: 200, ...extra }));
  assert.equal(get('"v1"').status, 206);
  assert.equal(get('"v1"').rangeApplied, true);
  assert.equal(get('"v0"').status, 200);
  assert.equal(get('"v0"').rangeApplied, false);
  assert.equal(get('W/"v1"').status, 200);
  assert.equal(get(D0, { lastModifiedStrong: true }).status, 206);
  assert.equal(get(D1, { lastModifiedStrong: true }).status, 200);
  assert.equal(get(DM, { lastModifiedStrong: true }).status, 200);
  assert.equal(get(D0).status, 200);
  assert.equal(get('not-a-validator').status, 200);
  // 没有 If-Range 的 Range → 206；PUT 上的 If-Range 不求值
  assert.equal(evaluateReference(req('GET', { Range: 'bytes=0-1' }, REP, { unconditionalStatus: 200 })).status, 206);
  assert.equal(evaluateReference(req('PUT', { Range: 'bytes=0-1', 'If-Range': '"v0"' })).status, 204);
});

test('reference：CONNECT/OPTIONS/TRACE 与非 2xx 无条件响应忽略全部前置条件', () => {
  for (const method of ['CONNECT', 'OPTIONS', 'TRACE']) {
    const r = evaluateReference(req(method, { 'If-Match': '"v0"' }, REP, { unconditionalStatus: 200 }));
    assert.equal(r.outcome, 'perform', method);
    assert.equal(r.status, 200, method);
    assert.deepEqual(r.ignored, [], method);
  }
  const notFound = evaluateReference(req('GET', { 'If-Match': '"v0"' }, { exists: false }, { unconditionalStatus: 404 }));
  assert.equal(notFound.status, 404);
  assert.deepEqual(notFound.ignored, []);
  const notFoundStar = evaluateReference(req('GET', { 'If-Match': '*' }, { exists: false }, { unconditionalStatus: 404 }));
  assert.equal(notFoundStar.status, 404);
  // 无条件响应是 412 时不短路：前置条件照常求值
  assert.equal(evaluateReference(req('GET', { 'If-Match': '"v0"' }, REP, { unconditionalStatus: 412 })).status, 412);
  assert.equal(evaluateReference(req('GET', { 'If-Match': '"v1"' }, REP, { unconditionalStatus: 412 })).status, 412);
});

test('reference：非法或空的条件头按无匹配标签处理', () => {
  // If-Match 空 → 假 → 412；If-None-Match 空 → 真 → 继续
  assert.equal(evaluateReference(req('PUT', { 'If-Match': '   ' })).status, 412);
  assert.equal(evaluateReference(req('PUT', { 'If-Match': '"v1",' })).status, 412);
  assert.equal(evaluateReference(req('GET', { 'If-None-Match': '   ' }, REP, { unconditionalStatus: 200 })).status, 200);
  // 头名大小写不敏感
  assert.equal(evaluateReference(req('PUT', { 'if-match': '"v1"' })).status, 204);
  assert.deepEqual(CONDITIONAL_FIELDS, ['If-Match', 'If-Unmodified-Since', 'If-None-Match', 'If-Modified-Since']);
});

test('reference：normalizeRequest 拒绝非法请求并归一字段', () => {
  assert.throws(() => normalizeRequest(null), TypeError);
  assert.throws(() => normalizeRequest({ method: 'PU T' }), /method/);
  assert.throws(() => normalizeRequest({ headers: { 'If-Match': 1 } }), /必须是字符串/);
  assert.throws(() => normalizeRequest({ headers: [] }), /headers 必须是对象/);
  assert.throws(() => normalizeRequest({ unconditionalStatus: 99 }), /unconditionalStatus/);
  assert.throws(() => normalizeRequest({ unconditionalStatus: '200' }), /unconditionalStatus/);
  assert.throws(() => normalizeRequest({ representation: 'x' }), /representation/);
  const n = normalizeRequest({ method: 'put', headers: { 'If-Match': '"v1"' }, representation: { exists: false, etag: '"v9"' } });
  assert.equal(n.method, 'PUT');
  assert.deepEqual(n.headers, { 'if-match': '"v1"' });
  assert.deepEqual(n.representation, { exists: false, etag: null, lastModified: null });
  assert.equal(n.unconditionalStatus, 200);
  assert.equal(n.lastModifiedStrong, false);
});

test('reference：外部语料 preconditions.json 50 条逐条一致', () => {
  const corpus = JSON.parse(readFileSync(CORPUS, 'utf8'));
  assert.equal(corpus.cases.length, 50);
  for (const c of corpus.cases) {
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
    assert.equal(r.outcome, c.expect.outcome, `${c.id}: outcome`);
    assert.equal(r.status, c.expect.status, `${c.id}: status`);
    assert.deepEqual([...r.ignored].sort(), [...(c.ignored ?? [])].sort(), `${c.id}: ignored`);
  }
});

function pick(r) {
  return { outcome: r.outcome, status: r.status };
}
