// L3：见证搜索 —— 为每条规则构造一个**具体请求**，同时问策略求值器与 RFC 参考求值器，
// 只有「策略真的放行（或真的分歧）」才产出见证。
//
// 三条见证类型：
//   lost-update  并发写场景：A 读 → B 写 → A 带着自己读到的验证器去写，策略仍执行了 A 的写（覆盖 B）
//   divergence   同一请求上策略判定与 RFC 9110 §13 参考判定不同（状态码或结果不同）
//   unusable     策略签发的验证器过不了自己的比较：条件写恒失败（fail closed，不是丢失更新）
//
// 所有时间戳都是固定常量（2026-12-14T10:00:00Z 起），不读系统时钟 —— 输出可逐字节复现。
import { evaluatePolicy } from './evaluate.mjs';
import { evaluateReference } from './reference.mjs';
import { formatHttpDate } from './httpdate.mjs';
import { RFC_ORDER, WRITE_METHODS } from './policy.mjs';

export const WITNESS_KINDS = ['lost-update', 'divergence', 'unusable'];

const T0 = Math.floor(Date.UTC(2026, 11, 14, 10, 0, 0) / 1000);
const T1 = T0 + 1;
const D0 = formatHttpDate(T0);
const D1 = formatHttpDate(T1);
const D0_MINUS = formatHttpDate(T0 - 10);

function issuedTag(policy, version) {
  const e = policy.validators.etag;
  if (e === 'strong') return `"v${version}"`;
  if (e === 'weak') return `W/"v${version}"`;
  return null;
}

function issuedLm(policy, at) {
  return policy.validators.lastModified === 'none' ? null : formatHttpDate(at);
}

function currentOf(policy, { exists = true, version = 1, at = T0 } = {}) {
  return {
    exists,
    etag: exists ? issuedTag(policy, version) : null,
    lastModified: exists ? issuedLm(policy, at) : null,
  };
}

function stateOf(policy, version, at) {
  return { at: formatHttpDate(at), etag: issuedTag(policy, version), lastModified: issuedLm(policy, at) };
}

const hdr = (headers) => Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('；');

// 顺序偏差探针用的请求组：每条都在 RFC 顺序下有一个明确判定，用来抓「步骤被换位」的分歧。
const ORDER_BATTERY = [
  {
    id: 'if-match-stale-vs-if-none-match-match',
    method: 'GET',
    headers: { 'If-Match': '"v2"', 'If-None-Match': '"v1"' },
    unconditionalStatus: 200,
    why: 'If-Match 先判且失败 → 412（If-None-Match 不该有机会给 304）',
  },
  {
    id: 'if-none-match-match-vs-if-unmodified-since-stale',
    method: 'GET',
    headers: { 'If-None-Match': '"v1"', 'If-Unmodified-Since': D0_MINUS },
    unconditionalStatus: 200,
    why: 'If-Unmodified-Since 先于 If-None-Match 判且失败 → 412',
  },
  {
    id: 'if-modified-since-fresh-vs-if-unmodified-since-stale',
    method: 'GET',
    headers: { 'If-Modified-Since': D0, 'If-Unmodified-Since': D0_MINUS },
    unconditionalStatus: 200,
    why: 'If-Unmodified-Since 先于 If-Modified-Since 判且失败 → 412',
  },
  {
    id: 'if-range-match-vs-if-match-stale',
    method: 'GET',
    headers: { Range: 'bytes=0-1', 'If-Range': '"v1"', 'If-Match': '"v2"' },
    unconditionalStatus: 200,
    why: 'If-Match 先于 If-Range 判且失败 → 412（不该回 206）',
  },
  {
    id: 'if-range-match-vs-if-unmodified-since-stale',
    method: 'GET',
    headers: { Range: 'bytes=0-1', 'If-Range': '"v1"', 'If-Unmodified-Since': D0_MINUS },
    unconditionalStatus: 200,
    why: 'If-Unmodified-Since 先于 If-Range 判且失败 → 412（不该回 206）',
  },
  {
    id: 'if-range-match-vs-if-none-match-match',
    method: 'GET',
    headers: { Range: 'bytes=0-1', 'If-Range': '"v1"', 'If-None-Match': '"v1"' },
    unconditionalStatus: 200,
    why: 'If-None-Match 先于 If-Range 判且命中 → 304（不该回 206）',
  },
  {
    id: 'if-range-match-vs-if-modified-since-fresh',
    method: 'GET',
    headers: { Range: 'bytes=0-1', 'If-Range': '"v1"', 'If-Modified-Since': D0 },
    unconditionalStatus: 200,
    why: 'If-Modified-Since 先于 If-Range 判且未修改 → 304（不该回 206）',
  },
  {
    id: 'if-modified-since-fresh-vs-if-none-match-miss',
    method: 'GET',
    headers: { 'If-Modified-Since': D0, 'If-None-Match': '"v2"' },
    unconditionalStatus: 200,
    why: '有 If-None-Match 时 If-Modified-Since 必须被忽略 → 200',
  },
  {
    id: 'if-match-fresh-vs-if-unmodified-since-stale',
    method: 'PUT',
    headers: { 'If-Match': '"v1"', 'If-Unmodified-Since': D0_MINUS },
    unconditionalStatus: 204,
    why: '有 If-Match 时 If-Unmodified-Since 必须被忽略 → 204',
  },
];

const ORDER_CURRENT = { exists: true, etag: '"v1"', lastModified: D0 };

const PROBES = [
  // ── validator ────────────────────────────────────────────────
  {
    code: 'CP101',
    when: (p) => p.validators.etag === 'none' && p.validators.lastModified === 'none',
    build: (p) => ({
      expect: 'performed',
      kind: 'lost-update',
      client: 'unconditional',
      method: 'PUT',
      headers: {},
      current: currentOf(p, { version: 1, at: T1 }),
      read: { at: D0, etag: null, lastModified: null },
      concurrent: { at: D1, etag: null, lastModified: null },
      unconditionalStatus: 204,
      reason: '策略不签发任何验证器：A 读不到可回送的验证器，只能无条件写',
      message: (pol) => `策略既不签发 ETag 也不签发 Last-Modified：A 读后 B 写，A 的 PUT 不带任何条件头被直接执行（${pol.status}），覆盖 B 的修改`,
    }),
  },
  {
    code: 'CP102',
    when: (p) => p.validators.etag === 'weak' && p.ifMatch === 'strong',
    build: (p) => ({
      expect: 'unusable',
      kind: 'unusable',
      client: 'if-match',
      method: 'PUT',
      headers: { 'If-Match': 'W/"v1"' },
      current: currentOf(p, { version: 1, at: T0 }),
      read: { at: D0, etag: 'W/"v1"', lastModified: issuedLm(p, T0) },
      unconditionalStatus: 204,
      reason: '策略签发弱 ETag 而 If-Match 用强比较：强比较要求两者都不弱，任何 If-Match 都恒为假 → 412',
      message: (pol, ref) => `策略签发弱 ETag（W/"v1"）而 If-Match 用强比较：即使表示没变，PUT + If-Match: W/"v1" 也恒得 ${pol.status}（RFC 参考同为 ${ref.status}）—— 条件写 fail closed，不可用`,
    }),
  },

  // ── guard ────────────────────────────────────────────────────
  {
    code: 'CP110',
    when: (p) => p.validators.lastModified === 'weak' && p.ifUnmodifiedSince !== 'ignore' && p.ifUnmodifiedSince !== 'opaque' && !p.ignoreMethods.includes('PUT'),
    build: (p) => ({
      expect: 'performed',
      kind: 'lost-update',
      client: 'if-unmodified-since',
      method: 'PUT',
      headers: { 'If-Unmodified-Since': D0 },
      current: currentOf(p, { version: 2, at: T0 }),
      read: stateOf(p, 1, T0),
      concurrent: stateOf(p, 2, T0),
      unconditionalStatus: 204,
      reason: 'B 的写与 A 的读落在同一秒：两者 Last-Modified 相同（1 秒粒度），If-Unmodified-Since 的 <= 比较为真',
      message: (pol) => `Last-Modified 是弱验证器（1 秒粒度）：B 在同一秒（${D0}）内写入，A 的 PUT + If-Unmodified-Since: ${D0} 仍被策略执行（${pol.status}），覆盖 B 的修改`,
    }),
  },
  {
    code: 'CP111',
    when: (p) => p.ifMatch === 'ignore' && !p.ignoreMethods.includes('PUT'),
    build: (p) => {
      const hasTag = p.validators.etag !== 'none';
      const t1 = hasTag ? issuedTag(p, 1) : '"v1"';
      const t2 = hasTag ? issuedTag(p, 2) : null;
      return {
        expect: 'performed',
        kind: 'lost-update',
        client: 'if-match',
        method: 'PUT',
        headers: { 'If-Match': t1 },
        current: currentOf(p, { version: 2, at: T1 }),
        read: stateOf(p, 1, T0),
        concurrent: stateOf(p, 2, T1),
        unconditionalStatus: 204,
        reason: 'If-Match 被声明为 ignore：带 If-Match 的写不会被拦截（RFC 要求不匹配时 412）',
        message: (pol, ref) => (hasTag
          ? `If-Match 被声明为 ignore：A 读到 ${t1} 后 B 写入 ${t2}，A 的 PUT + If-Match: ${t1} 被直接执行（${pol.status}）；RFC 参考 ${ref.status}`
          : `If-Match 被声明为 ignore：PUT + If-Match: ${t1} 对没有当前 ETag 的表示被直接执行（${pol.status}）；RFC 参考 ${ref.status}`),
      };
    },
  },
  {
    code: 'CP112',
    when: (p) => p.ifNoneMatch === 'ignore' && !p.ignoreMethods.includes('PUT'),
    build: (p) => ({
      expect: 'performed',
      kind: 'lost-update',
      client: 'create-only',
      method: 'PUT',
      headers: { 'If-None-Match': '*' },
      current: currentOf(p, { version: 1, at: T1 }),
      read: { at: D0, etag: null, lastModified: null },
      concurrent: stateOf(p, 1, T1),
      unconditionalStatus: 201,
      reason: 'If-None-Match 被声明为 ignore：If-None-Match: * 的并发创建不会被拦截',
      message: (pol, ref) => `If-None-Match 被声明为 ignore：B 先创建了资源，A 的 PUT + If-None-Match: * 仍被直接执行（${pol.status}），覆盖 B 的创建；RFC 参考 ${ref.status}`,
    }),
  },
  {
    code: 'CP113',
    when: (p) => p.ifNoneMatchStar === 'always-true' && p.ifNoneMatch !== 'ignore' && p.ifNoneMatch !== 'opaque' && !p.ignoreMethods.includes('PUT'),
    build: (p) => ({
      expect: 'performed',
      kind: 'lost-update',
      client: 'create-only',
      method: 'PUT',
      headers: { 'If-None-Match': '*' },
      current: currentOf(p, { version: 1, at: T1 }),
      read: { at: D0, etag: null, lastModified: null },
      concurrent: stateOf(p, 1, T1),
      unconditionalStatus: 201,
      reason: 'ifNoneMatchStar 为 always-true：* 被当成永不匹配，已存在资源上的条件创建被放行',
      message: (pol, ref) => `If-None-Match: * 被当成永不匹配（always-true）：资源已被 B 创建，A 的 PUT + If-None-Match: * 仍被策略执行（${pol.status}）；RFC 参考 ${ref.status}`,
    }),
  },
  {
    code: 'CP114',
    when: (p) => p.ifUnmodifiedSince === 'ignore' && p.validators.lastModified !== 'none' && !p.ignoreMethods.includes('PUT'),
    build: (p) => ({
      expect: 'performed',
      kind: 'lost-update',
      client: 'if-unmodified-since',
      method: 'PUT',
      headers: { 'If-Unmodified-Since': D0 },
      current: currentOf(p, { version: 2, at: T1 }),
      read: stateOf(p, 1, T0),
      concurrent: stateOf(p, 2, T1),
      unconditionalStatus: 204,
      reason: 'ifUnmodifiedSince 被声明为 ignore：带过期日期的 If-Unmodified-Since 写不会被拦截',
      message: (pol, ref) => `ifUnmodifiedSince 声明为 ignore：B 在 ${D1} 写入后，A 的 PUT + If-Unmodified-Since: ${D0} 仍被直接执行（${pol.status}）；RFC 参考 ${ref.status}`,
    }),
  },
  {
    code: 'CP115',
    when: (p) => WRITE_METHODS.some((m) => p.ignoreMethods.includes(m)),
    build: (p) => {
      const method = WRITE_METHODS.find((m) => p.ignoreMethods.includes(m));
      const hasTag = p.validators.etag !== 'none';
      const headers = hasTag ? { 'If-Match': issuedTag(p, 1) } : { 'If-None-Match': '*' };
      return {
        expect: 'performed',
        kind: 'lost-update',
        client: hasTag ? 'if-match' : 'create-only',
        method,
        headers,
        current: currentOf(p, { version: 2, at: T1 }),
        read: stateOf(p, 1, T0),
        concurrent: stateOf(p, 2, T1),
        unconditionalStatus: 204,
        reason: `${method} 被列进 ignoreMethods：该方法上的前置条件全部不求值`,
        message: (pol, ref) => `状态变更方法 ${method} 被列进 ignoreMethods：${method} + ${hdr(headers)} 对当前表示被直接执行（${pol.status}）；RFC 参考 ${ref.status}`,
      };
    },
  },

  // ── compare ──────────────────────────────────────────────────
  {
    code: 'CP116',
    when: (p) => p.ifNoneMatch === 'ignore' && p.validators.etag !== 'none',
    build: (p) => ({
      expect: 'diverge',
      kind: 'divergence',
      method: 'GET',
      headers: { 'If-None-Match': issuedTag(p, 1) },
      current: currentOf(p, { version: 1, at: T0 }),
      unconditionalStatus: 200,
      reason: 'If-None-Match 被声明为 ignore：缓存校验永远不命中',
      message: (pol, ref) => `If-None-Match 被声明为 ignore：GET + If-None-Match: ${issuedTag(p, 1)} 对当前 ${issuedTag(p, 1)} 返回 ${pol.status}；RFC 参考 ${ref.status}`,
    }),
  },
  {
    code: 'CP120',
    when: (p) => p.ifMatch === 'weak' && p.validators.etag === 'strong' && !p.ignoreMethods.includes('PUT'),
    build: (p) => ({
      expect: 'diverge',
      kind: 'divergence',
      method: 'PUT',
      headers: { 'If-Match': 'W/"v1"' },
      current: currentOf(p, { version: 1, at: T0 }),
      unconditionalStatus: 204,
      reason: 'If-Match 用弱比较：请求里的弱标签能匹配强当前标签',
      message: (pol, ref) => `If-Match 用弱比较：PUT + If-Match: W/"v1" 对当前 "v1" 被策略执行（${pol.status}）；RFC 要求强比较 → ${ref.status}`,
    }),
  },
  {
    code: 'CP121',
    when: (p) => p.ifMatch === 'weak' && p.validators.etag === 'weak' && !p.ignoreMethods.includes('PUT'),
    build: (p) => ({
      expect: 'performed',
      kind: 'lost-update',
      client: 'if-match',
      method: 'PUT',
      headers: { 'If-Match': 'W/"v1"' },
      current: currentOf(p, { version: 1, at: T1 }),
      read: stateOf(p, 1, T0),
      concurrent: stateOf(p, 1, T1),
      unconditionalStatus: 204,
      reason: 'B 的修改与 A 读到的表示语义等价：弱 ETag 的 opaque-tag 不变，If-Match 的弱比较仍然相等',
      message: (pol, ref) => `弱 ETag + If-Match 弱比较：B 的语义等价修改保持同一标签 W/"v1"，A 的 PUT + If-Match: W/"v1" 弱比较通过被策略执行（${pol.status}）；RFC 要求强比较 → ${ref.status}`,
    }),
  },
  {
    code: 'CP122',
    when: (p) => p.ifNoneMatch === 'strong' && p.validators.etag !== 'none' && !p.ignoreMethods.includes('PUT'),
    build: (p) => {
      const weak = p.validators.etag === 'weak';
      return {
        expect: weak ? 'performed' : 'diverge',
        kind: weak ? 'lost-update' : 'divergence',
        client: 'if-none-match',
        method: 'PUT',
        headers: { 'If-None-Match': 'W/"v1"' },
        current: currentOf(p, { version: 1, at: weak ? T1 : T0 }),
        ...(weak ? { read: stateOf(p, 1, T0), concurrent: stateOf(p, 1, T1) } : {}),
        unconditionalStatus: 204,
        reason: weak
          ? '弱 ETag + If-None-Match 强比较：请求里的 W/"v1" 与当前 W/"v1" 强比较不匹配 → 条件写被放行'
          : 'If-None-Match 用强比较：请求里的弱标签 W/"v1" 与当前强标签 "v1" 强比较不匹配 → 条件写被放行（RFC 要求弱比较）',
        message: (pol, ref) => (weak
          ? `弱 ETag + If-None-Match 强比较：B 的语义等价修改保持同一标签 W/"v1"，A 的 PUT + If-None-Match: W/"v1" 被策略执行（${pol.status}）；RFC 要求弱比较 → ${ref.status}`
          : `If-None-Match 用强比较：PUT + If-None-Match: W/"v1" 对当前 "v1" 被策略执行（${pol.status}）；RFC 要求弱比较 → ${ref.status}`),
      };
    },
  },
  {
    code: 'CP123',
    when: (p) => p.ifNoneMatchStar === 'always-false' && p.ifNoneMatch !== 'ignore' && p.ifNoneMatch !== 'opaque' && !p.ignoreMethods.includes('PUT'),
    build: (p) => ({
      expect: 'diverge',
      kind: 'divergence',
      method: 'PUT',
      headers: { 'If-None-Match': '*' },
      current: currentOf(p, { exists: false }),
      unconditionalStatus: 201,
      reason: 'If-None-Match: * 恒匹配（always-false）：对不存在资源的条件创建被过度拦截',
      message: (pol, ref) => `If-None-Match: * 恒匹配（always-false）：对不存在资源的 PUT + If-None-Match: * 被判 ${pol.status}；RFC 参考 ${ref.status}`,
    }),
  },

  // ── order ────────────────────────────────────────────────────
  {
    code: 'CP130',
    when: (p) => p.order.join(',') !== RFC_ORDER.join(','),
    build: (p) => {
      for (const item of ORDER_BATTERY) {
        const input = {
          method: item.method,
          headers: item.headers,
          representation: ORDER_CURRENT,
          unconditionalStatus: item.unconditionalStatus,
          lastModifiedStrong: p.validators.lastModified === 'strong',
        };
        const pol = evaluatePolicy(p, input);
        if (pol.outcome === 'unknown') continue;
        const ref = evaluateReference(input);
        if (pol.outcome === ref.outcome && pol.status === ref.status) continue;
        return {
          expect: 'diverge',
          kind: 'divergence',
          method: item.method,
          headers: item.headers,
          current: ORDER_CURRENT,
          unconditionalStatus: item.unconditionalStatus,
          reason: `order 为 [${p.order.join(', ')}]，RFC 9110 §13.2.2 顺序为 [${RFC_ORDER.join(', ')}]：${item.why}`,
          message: (p2, r2) => `order 与 RFC 顺序不一致（策略 [${p.order.join(', ')}]）：${item.method} + ${hdr(item.headers)} 被策略判为 ${p2.status}，RFC 参考 ${r2.status} —— ${item.why}`,
        };
      }
      return null;
    },
  },
  {
    code: 'CP131',
    when: (p) => p.non2xx === 'evaluate-first',
    build: (p) => ({
      expect: 'diverge',
      kind: 'divergence',
      method: 'GET',
      headers: { 'If-Match': '"v1"' },
      current: currentOf(p, { exists: false }),
      unconditionalStatus: 404,
      reason: 'non2xx 声明为 evaluate-first：无条件响应是 404 的请求仍被前置条件改判',
      message: (pol, ref) => `non2xx 声明为 evaluate-first：GET + If-Match: "v1" 对不存在资源（无条件响应 404）被判 ${pol.status}；RFC §13.2.1 要求忽略前置条件 → ${ref.status}`,
    }),
  },
  {
    code: 'CP132',
    when: (p) => ['CONNECT', 'OPTIONS', 'TRACE'].some((m) => !p.ignoreMethods.includes(m)),
    build: (p) => {
      const method = ['CONNECT', 'OPTIONS', 'TRACE'].find((m) => !p.ignoreMethods.includes(m));
      return {
        expect: 'diverge',
        kind: 'divergence',
        method,
        headers: { 'If-Match': '"v2"' },
        current: currentOf(p, { version: 1, at: T0 }),
        unconditionalStatus: 200,
        reason: `ignoreMethods 漏掉 ${method}：RFC §13.2.1 要求这些方法忽略前置条件`,
        message: (pol, ref) => `ignoreMethods 漏掉 ${method}：${method} + If-Match: "v2" 对当前 "v1" 被判 ${pol.status}；RFC §13.2.1 要求忽略前置条件 → ${ref.status}`,
      };
    },
  },
  {
    code: 'CP133',
    when: (p) => p.ifModifiedSince === 'always',
    build: (p) => ({
      expect: 'diverge',
      kind: 'divergence',
      method: 'GET',
      headers: { 'If-None-Match': '"v2"', 'If-Modified-Since': D0 },
      current: currentOf(p, { version: 1, at: T0 }),
      unconditionalStatus: 200,
      reason: 'ifModifiedSince 声明为 always：有 If-None-Match 时仍求值 If-Modified-Since（RFC 必须忽略）',
      message: (pol, ref) => `ifModifiedSince 声明为 always：GET 带 If-None-Match: "v2"（不匹配）与 If-Modified-Since: ${D0} 被判 ${pol.status}；RFC §13.1.3 要求有 If-None-Match 时忽略 IMS → ${ref.status}`,
    }),
  },
  {
    code: 'CP134',
    when: (p) => p.ifUnmodifiedSince === 'always',
    build: (p) => ({
      expect: 'diverge',
      kind: 'divergence',
      method: 'PUT',
      headers: { 'If-Match': '"v1"', 'If-Unmodified-Since': D0_MINUS },
      current: currentOf(p, { version: 1, at: T0 }),
      unconditionalStatus: 204,
      reason: 'ifUnmodifiedSince 声明为 always：有 If-Match 时仍求值 If-Unmodified-Since（RFC 必须忽略）',
      message: (pol, ref) => `ifUnmodifiedSince 声明为 always：PUT 带 If-Match: "v1"（匹配）与过期的 If-Unmodified-Since: ${D0_MINUS} 被判 ${pol.status}；RFC §13.1.4 要求有 If-Match 时忽略 IUS → ${ref.status}`,
    }),
  },
  {
    code: 'CP135',
    when: (p) => p.ifModifiedSince === 'ignore' && p.validators.lastModified !== 'none',
    build: (p) => ({
      expect: 'diverge',
      kind: 'divergence',
      method: 'GET',
      headers: { 'If-Modified-Since': D0 },
      current: currentOf(p, { version: 1, at: T0 }),
      unconditionalStatus: 200,
      reason: 'ifModifiedSince 声明为 ignore：If-Modified-Since 永不命中',
      message: (pol, ref) => `ifModifiedSince 声明为 ignore：GET + If-Modified-Since: ${D0}（等于 Last-Modified）返回 ${pol.status}；RFC §13.1.3 要求 ${ref.status}`,
    }),
  },

  // ── range ────────────────────────────────────────────────────
  {
    code: 'CP140',
    when: (p) => p.ifRange === 'weak-etag' && p.validators.etag !== 'none',
    build: (p) => ({
      expect: 'diverge',
      kind: 'divergence',
      method: 'GET',
      headers: { Range: 'bytes=0-1', 'If-Range': 'W/"v1"' },
      current: currentOf(p, { version: 1, at: T0 }),
      unconditionalStatus: 200,
      reason: 'If-Range 用弱比较：If-Range: W/"v1" 与当前标签弱比较相等 → 应用 Range（RFC 强比较 → 忽略 Range）',
      message: (pol, ref) => `If-Range 用弱比较：GET + Range + If-Range: W/"v1" 对当前 ${issuedTag(p, 1)} 被判 ${pol.status}；RFC §13.1.5 要求强比较 → ${ref.status}`,
    }),
  },
  {
    code: 'CP141',
    when: (p) => p.ifRange === 'date-le' && p.validators.lastModified !== 'none',
    build: (p) => ({
      expect: 'diverge',
      kind: 'divergence',
      method: 'GET',
      headers: { Range: 'bytes=0-1', 'If-Range': D1 },
      current: currentOf(p, { version: 1, at: T0 }),
      unconditionalStatus: 200,
      reason: 'If-Range 的日期用 <= 比较：日期晚于 Last-Modified 也被当成匹配',
      message: (pol, ref) => `If-Range 的日期用 <= 比较：If-Range: ${D1} 晚于 Last-Modified ${D0} 仍被判 ${pol.status}；RFC §13.1.5 要求精确相等 → ${ref.status}`,
    }),
  },
  {
    code: 'CP142',
    when: (p) => p.ifRange === 'ignore' && p.validators.etag !== 'none',
    build: (p) => ({
      expect: 'diverge',
      kind: 'divergence',
      method: 'GET',
      headers: { Range: 'bytes=0-1', 'If-Range': issuedTag(p, 0) },
      current: currentOf(p, { version: 2, at: T0 }),
      unconditionalStatus: 200,
      reason: 'If-Range 被声明为 ignore：Range 无条件应用，陈旧的 If-Range 也回 206',
      message: (pol, ref) => `If-Range 声明为 ignore：GET + Range + If-Range: ${issuedTag(p, 0)} 对当前 ${issuedTag(p, 2)} 被判 ${pol.status}；RFC §13.1.5 要求不匹配时忽略 Range → ${ref.status}`,
    }),
  },
  {
    code: 'CP143',
    when: (p) => p.ifRange === 'date-exact' && p.validators.lastModified === 'weak',
    build: (p) => ({
      expect: 'diverge',
      kind: 'divergence',
      method: 'GET',
      headers: { Range: 'bytes=0-1', 'If-Range': D0 },
      current: currentOf(p, { version: 1, at: T0 }),
      unconditionalStatus: 200,
      reason: 'ifRange 为 date-exact 但 Last-Modified 是弱验证器：日期被当成强验证器精确匹配',
      message: (pol, ref) => `ifRange 为 date-exact 但 Last-Modified 是弱验证器：If-Range: ${D0}（等于 Last-Modified）被判 ${pol.status}；RFC §13.1.5 要求日期是强验证器，否则条件为假 → ${ref.status}`,
    }),
  },
];

export function collectWitnesses(policy) {
  const out = [];
  for (const probe of PROBES) {
    if (!probe.when(policy)) continue;
    const spec = probe.build(policy);
    if (!spec) continue;
    const input = {
      method: spec.method,
      headers: spec.headers,
      representation: spec.current,
      unconditionalStatus: spec.unconditionalStatus,
      lastModifiedStrong: policy.validators.lastModified === 'strong',
    };
    const pol = evaluatePolicy(policy, input);
    if (pol.outcome === 'unknown') continue;
    const ref = evaluateReference(input);
    let holds = false;
    if (spec.expect === 'performed') holds = pol.outcome === 'perform';
    else if (spec.expect === 'unusable') holds = pol.outcome === 'precondition-failed' && pol.status === 412 && ref.status === 412;
    else holds = pol.outcome !== ref.outcome || pol.status !== ref.status;
    if (!holds) continue;
    const witness = {
      kind: spec.kind,
      ...(spec.client ? { client: spec.client } : {}),
      method: spec.method,
      headers: spec.headers,
      current: spec.current,
      ...(spec.read ? { read: spec.read } : {}),
      ...(spec.concurrent ? { concurrent: spec.concurrent } : {}),
      unconditionalStatus: spec.unconditionalStatus,
      policy: { outcome: pol.outcome, status: pol.status },
      reference: { outcome: ref.outcome, status: ref.status },
      reason: spec.reason,
    };
    out.push({ code: probe.code, message: spec.message(pol, ref), witness });
  }
  return out;
}
