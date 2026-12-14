import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REFERENCE_NOW, parseHttpDate, formatHttpDate } from '../src/index.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CORPUS = join(ROOT, 'examples', 'external', 'preconform', 'corpus', 'dates.json');

const iso = (seconds) => new Date(seconds * 1000).toISOString().replace('.000Z', 'Z');

test('httpdate：parseHttpDate 解析 IMF-fixdate / RFC 850 / asctime 三种格式', () => {
  const a = parseHttpDate('Sun, 06 Nov 1994 08:49:37 GMT');
  assert.equal(a.valid, true);
  assert.equal(a.format, 'imf');
  assert.equal(iso(a.seconds), '1994-11-06T08:49:37Z');
  const b = parseHttpDate('Sunday, 06-Nov-94 08:49:37 GMT');
  assert.equal(b.valid, true);
  assert.equal(b.format, 'rfc850');
  assert.equal(iso(b.seconds), '1994-11-06T08:49:37Z');
  const c = parseHttpDate('Sun Nov  6 08:49:37 1994');
  assert.equal(c.valid, true);
  assert.equal(c.format, 'asctime');
  assert.equal(c.seconds, a.seconds);
  assert.equal(parseHttpDate('  Sun, 06 Nov 1994 08:49:37 GMT  ').seconds, a.seconds);
  assert.equal(parseHttpDate('Sun, 06 Nov 1994 08:49:37 GMT', 0).seconds, a.seconds);
});

test('httpdate：parseHttpDate 拒绝非法日期与畸形格式', () => {
  const bad = [
    'Sun, 30 Feb 1994 08:49:37 GMT',
    'Sun, 06 Nov 1994 24:00:00 GMT',
    'Sun, 06 Nov 1994 08:60:00 GMT',
    'Sun, 06 Nov 1994 08:49:60 GMT',
    'Sun, 06 nov 1994 08:49:37 GMT',
    'Sun, 06 Nov 1994 08:49:37 gmt',
    'Sun, 06 Nov 1994 08:49:37 UTC',
    'Sun, 6 Nov 1994 08:49:37 GMT',
    'Sun, 06 Nov 1994 08:49:37 GMT, Mon, 07 Nov 1994 08:49:37 GMT',
    'Mon, 29 Feb 1995 00:00:00 GMT',
    '',
    'not a date',
  ];
  for (const v of bad) assert.equal(parseHttpDate(v).valid, false, JSON.stringify(v));
  assert.equal(parseHttpDate(12345).valid, false);
  assert.equal(parseHttpDate('Sun, 06 Nov 1994 08:49:37 GMT, Mon, 07 Nov 1994 08:49:37 GMT').reason, 'unrecognized-format');
  assert.equal(parseHttpDate('Mon, 29 Feb 1995 00:00:00 GMT').reason, 'bad-day');
  assert.equal(parseHttpDate('Sun, 06 Nov 1994 24:00:00 GMT').reason, 'bad-hour');
});

test('httpdate：RFC 850 两位年按 50 年规则展开', () => {
  assert.equal(iso(parseHttpDate('Sunday, 06-Nov-94 08:49:37 GMT', REFERENCE_NOW).seconds), '1994-11-06T08:49:37Z');
  assert.equal(iso(parseHttpDate('Sunday, 06-Nov-77 08:49:37 GMT', REFERENCE_NOW).seconds), '1977-11-06T08:49:37Z');
  assert.equal(iso(parseHttpDate('Sunday, 06-Nov-69 08:49:37 GMT', REFERENCE_NOW).seconds), '2069-11-06T08:49:37Z');
  assert.equal(iso(parseHttpDate('Sunday, 06-Nov-76 08:49:37 GMT', REFERENCE_NOW).seconds), '2076-11-06T08:49:37Z');
  // 不传 now 时用固定基准，不读系统时钟
  assert.equal(iso(parseHttpDate('Sunday, 06-Nov-69 08:49:37 GMT').seconds), '2069-11-06T08:49:37Z');
  assert.equal(parseHttpDate('Sunday, 06-Nov-76 08:49:37 GMT').seconds, parseHttpDate('Sunday, 06-Nov-76 08:49:37 GMT', REFERENCE_NOW).seconds);
});

test('httpdate：formatHttpDate 输出 IMF-fixdate 且与 parseHttpDate 往返一致', () => {
  const t = Date.UTC(2026, 11, 14, 10, 0, 0) / 1000;
  assert.equal(formatHttpDate(t), 'Mon, 14 Dec 2026 10:00:00 GMT');
  assert.equal(formatHttpDate(0), 'Thu, 01 Jan 1970 00:00:00 GMT');
  for (const s of [0, t, t + 1, t - 86400, Date.UTC(1994, 10, 6, 8, 49, 37) / 1000]) {
    const p = parseHttpDate(formatHttpDate(s));
    assert.equal(p.valid, true);
    assert.equal(p.seconds, s);
  }
});

test('httpdate：外部语料 dates.json 21 条逐条一致', () => {
  const corpus = JSON.parse(readFileSync(CORPUS, 'utf8'));
  assert.equal(corpus.cases.length, 21);
  for (const c of corpus.cases) {
    const now = c.now ? Math.floor(Date.parse(c.now) / 1000) : undefined;
    const r = parseHttpDate(c.value, now);
    assert.equal(r.valid, c.expect.valid, `${c.id}: valid`);
    if (c.expect.valid) assert.equal(iso(r.seconds), c.expect.instant, `${c.id}: instant`);
  }
});
