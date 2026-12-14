import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseEntityTag, parseEntityTagList, isWeakTag, opaqueTag, strongMatch, weakMatch,
} from '../src/index.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CORPUS = join(ROOT, 'examples', 'external', 'preconform', 'corpus', 'etag.json');

test('etag：parseEntityTag 接受强标签、弱标签与空 opaque-tag', () => {
  assert.deepEqual(parseEntityTag('"v1"'), { ok: true, weak: false, opaque: 'v1', tag: '"v1"' });
  assert.deepEqual(parseEntityTag('W/"v1"'), { ok: true, weak: true, opaque: 'v1', tag: 'W/"v1"' });
  assert.deepEqual(parseEntityTag('""'), { ok: true, weak: false, opaque: '', tag: '""' });
  assert.deepEqual(parseEntityTag('"one,two"'), { ok: true, weak: false, opaque: 'one,two', tag: '"one,two"' });
  assert.equal(parseEntityTag('"v\\"1"').ok, false);
  assert.equal(parseEntityTag('"v1').ok, false);
  assert.equal(parseEntityTag('"v1"x').ok, false);
  assert.equal(parseEntityTag('v1').ok, false);
  assert.equal(parseEntityTag(null).ok, false);
});

test('etag：parseEntityTag 拒绝大小写错误的 w/、转义引号与未闭合引号', () => {
  assert.equal(parseEntityTag('w/"v1"').ok, false);
  assert.equal(parseEntityTag('W/v1').ok, false);
  // 反斜杠本身是合法 etagc（%x5C 落在 %x23-7E 内），但 \" 不是转义：第二个引号提前结束标签，剩下 1" 是尾随垃圾
  assert.equal(parseEntityTag('"a\\b"').ok, true);
  assert.equal(parseEntityTag('"v\\"1"').ok, false);
  assert.equal(parseEntityTag('"v\\"1"').reason, 'trailing-text');
  assert.equal(parseEntityTag('"v1').reason, 'missing-close-quote');
  assert.equal(parseEntityTag('"v1"x').reason, 'trailing-text');
  assert.equal(parseEntityTag('"a b"').ok, false);
});

test('etag：parseEntityTagList 区分 star / tag / list / invalid', () => {
  assert.deepEqual(parseEntityTagList('*'), { kind: 'star', tags: [] });
  assert.deepEqual(parseEntityTagList(' * '), { kind: 'star', tags: [] });
  assert.deepEqual(parseEntityTagList('"v1"'), { kind: 'tag', tags: ['"v1"'] });
  assert.deepEqual(parseEntityTagList('"v1", W/"v2"'), { kind: 'list', tags: ['"v1"', 'W/"v2"'] });
  assert.deepEqual(parseEntityTagList(''), { kind: 'list', tags: [] });
  assert.deepEqual(parseEntityTagList('   '), { kind: 'list', tags: [] });
  assert.equal(parseEntityTagList('"v1",').kind, 'invalid');
  assert.equal(parseEntityTagList('"v1", , "v2"').kind, 'invalid');
  assert.equal(parseEntityTagList('*,"v1"').kind, 'invalid');
  assert.equal(parseEntityTagList('"v1" "v2"').kind, 'invalid');
  assert.equal(parseEntityTagList('W/"v1').kind, 'invalid');
  assert.equal(parseEntityTagList(42).kind, 'invalid');
});

test('etag：strongMatch 要求两者都不弱且 opaque-tag 相同', () => {
  assert.equal(strongMatch('"v1"', '"v1"'), true);
  assert.equal(strongMatch('"v1"', '"v2"'), false);
  assert.equal(strongMatch('W/"v1"', '"v1"'), false);
  assert.equal(strongMatch('"v1"', 'W/"v1"'), false);
  assert.equal(strongMatch('W/"v1"', 'W/"v1"'), false);
  assert.equal(strongMatch('bad', '"v1"'), false);
});

test('etag：weakMatch 只比较 opaque-tag（忽略弱标记）', () => {
  assert.equal(weakMatch('W/"v1"', '"v1"'), true);
  assert.equal(weakMatch('W/"v1"', 'W/"v1"'), true);
  assert.equal(weakMatch('"v1"', '"v1"'), true);
  assert.equal(weakMatch('W/"v1"', '"v2"'), false);
  assert.equal(weakMatch('W/"v1"', 'bad'), false);
});

test('etag：isWeakTag 与 opaqueTag', () => {
  assert.equal(isWeakTag('W/"v1"'), true);
  assert.equal(isWeakTag('"v1"'), false);
  assert.equal(isWeakTag('w/"v1"'), false);
  // 只认前缀 W/：单字母 W 或 Wx/ 都不是弱标记
  assert.equal(isWeakTag('W'), false);
  assert.equal(isWeakTag('Wx/"v1"'), false);
  assert.equal(isWeakTag(null), false);
  assert.equal(opaqueTag('W/"v1"'), 'v1');
  assert.equal(opaqueTag('"one,two"'), 'one,two');
  assert.equal(opaqueTag('nope'), null);
});

test('etag：外部语料 etag.json 21 条逐条一致', () => {
  const corpus = JSON.parse(readFileSync(CORPUS, 'utf8'));
  assert.equal(corpus.cases.length, 21);
  for (const c of corpus.cases) {
    const r = parseEntityTagList(c.value);
    assert.equal(r.kind, c.expect.kind, `${c.id}: kind`);
    if (c.expect.kind === 'tag') {
      assert.equal(r.tags.length, 1, `${c.id}: 单个标签`);
      assert.equal(r.tags[0], c.expect.tag, `${c.id}: tag`);
    }
    if (c.expect.kind === 'list') assert.deepEqual(r.tags, c.expect.tags, `${c.id}: tags`);
  }
});
