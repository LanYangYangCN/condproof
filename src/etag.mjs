// 纯叶子模块：实体标签（RFC 9110 §8.8.3）—— 解析、弱标记、强 / 弱比较。零内部 import。
//
//   entity-tag = [ weak ] opaque-tag
//   weak       = %s"W/"                （大小写敏感：w/"v1" 不是弱标记，是非法值）
//   opaque-tag = DQUOTE *etagc DQUOTE
//   etagc      = %x21 / %x23-7E / obs-text
//
// 列表（#entity-tag）里允许 OWS 与逗号；引号内可以出现逗号（"one,two" 是一个标签），
// 不允许转义引号（"v\"1" 在第二个引号处结束，剩下 1" 是尾随垃圾 → 非法）。

const OWS = (c) => c === ' ' || c === '\t';

function isEtagc(code) {
  return code === 0x21 || (code >= 0x23 && code <= 0x7e) || (code >= 0x80 && code <= 0xff);
}

function trimOws(s) {
  let a = 0;
  let b = s.length;
  while (a < b && OWS(s[a])) a += 1;
  while (b > a && OWS(s[b - 1])) b -= 1;
  return s.slice(a, b);
}

// 单个 entity-tag：{ ok, weak, opaque, tag }；opaque 是引号内的内容（不含引号）。
export function parseEntityTag(text) {
  if (typeof text !== 'string') return { ok: false, reason: 'not-a-string' };
  let i = 0;
  let weak = false;
  if (text.startsWith('W/')) {
    weak = true;
    i = 2;
  }
  if (text[i] !== '"') return { ok: false, reason: 'missing-open-quote' };
  i += 1;
  const start = i;
  while (i < text.length && text[i] !== '"') {
    if (!isEtagc(text.charCodeAt(i))) return { ok: false, reason: 'bad-char' };
    i += 1;
  }
  if (i >= text.length) return { ok: false, reason: 'missing-close-quote' };
  const opaque = text.slice(start, i);
  i += 1;
  if (i !== text.length) return { ok: false, reason: 'trailing-text' };
  return { ok: true, weak, opaque, tag: text };
}

// If-Match / If-None-Match 的字段值：
//   { kind: 'star', tags: [] } | { kind: 'tag' | 'list', tags: [...] } | { kind: 'invalid', tags: [], reason }
// 空串是合法的空列表（kind: 'list', tags: []）—— 语义上「没有任何标签匹配」。
export function parseEntityTagList(value) {
  if (typeof value !== 'string') return { kind: 'invalid', tags: [], reason: 'not-a-string' };
  const s = trimOws(value);
  if (s === '*') return { kind: 'star', tags: [] };
  if (s === '') return { kind: 'list', tags: [] };
  const tags = [];
  let i = 0;
  while (i < s.length) {
    let j = i;
    if (s.startsWith('W/', j)) j += 2;
    if (s[j] !== '"') return { kind: 'invalid', tags: [], reason: 'expected-quote' };
    j += 1;
    while (j < s.length && s[j] !== '"') {
      if (!isEtagc(s.charCodeAt(j))) return { kind: 'invalid', tags: [], reason: 'bad-char' };
      j += 1;
    }
    if (j >= s.length) return { kind: 'invalid', tags: [], reason: 'unterminated' };
    j += 1;
    tags.push(s.slice(i, j));
    while (j < s.length && OWS(s[j])) j += 1;
    if (j === s.length) break;
    if (s[j] !== ',') return { kind: 'invalid', tags: [], reason: 'expected-comma' };
    j += 1;
    while (j < s.length && OWS(s[j])) j += 1;
    if (j === s.length) return { kind: 'invalid', tags: [], reason: 'trailing-comma' };
    i = j;
  }
  return { kind: tags.length === 1 ? 'tag' : 'list', tags };
}

export function isWeakTag(tag) {
  return typeof tag === 'string' && tag.startsWith('W/');
}

// 引号内的不透明串（不含 W/ 与引号）；非法输入返回 null。
export function opaqueTag(tag) {
  const p = parseEntityTag(tag);
  return p.ok ? p.opaque : null;
}

// 强比较（§8.8.3.2）：两者都不弱，且 opaque-tag 逐字符相同。
export function strongMatch(a, b) {
  const pa = parseEntityTag(a);
  const pb = parseEntityTag(b);
  if (!pa.ok || !pb.ok) return false;
  if (pa.weak || pb.weak) return false;
  return pa.opaque === pb.opaque;
}

// 弱比较（§8.8.3.2）：opaque-tag 逐字符相同，不论弱标记。
export function weakMatch(a, b) {
  const pa = parseEntityTag(a);
  const pb = parseEntityTag(b);
  if (!pa.ok || !pb.ok) return false;
  return pa.opaque === pb.opaque;
}
