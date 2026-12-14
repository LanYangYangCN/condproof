// 门禁 4：变异测试。
//
// 判据不是「跑了几条变异」，而是：**每一条变异都必须被杀，而且红在预期的那条用例上**。
// 存活 → 说明那条断言是空转的；红在别的用例上 → 说明 expect 指错了（铁律 139）。
//
// 两条纪律：
//   · 基线必须先全绿，否则后面的「红」毫无意义（铁律 10）。
//   · 变异在 mkdtemp 副本里做，绝不碰工作区的 src（铁律 126）。
//
// 退出码：0 全杀 / 1 有存活或指错 / 2 基线就不绿（跑不下去）。
import { readFileSync, writeFileSync, mkdtempSync, cpSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const MUTATIONS = [
  // ── etag：实体标签解析与强弱比较 ──────────────────────────────
  {
    id: 'M01',
    file: 'src/etag.mjs',
    find: "  if (text.startsWith('W/')) {",
    replace: "  if (text.startsWith('w/')) {",
    why: '弱标记只认小写 w/（W/"v1" 被当成非法标签）',
    expect: 'etag：parseEntityTag 接受强标签、弱标签与空 opaque-tag',
  },
  {
    id: 'M02',
    file: 'src/etag.mjs',
    find: "  if (i !== text.length) return { ok: false, reason: 'trailing-text' };",
    replace: "  if (false) return { ok: false, reason: 'trailing-text' };",
    why: '闭引号之后的尾随垃圾不再被拒绝',
    expect: 'etag：parseEntityTag 拒绝大小写错误的 w/、转义引号与未闭合引号',
  },
  {
    id: 'M03',
    file: 'src/etag.mjs',
    find: '  return code === 0x21 || (code >= 0x23 && code <= 0x7e) || (code >= 0x80 && code <= 0xff);',
    replace: '  return code === 0x21 || (code >= 0x20 && code <= 0x7e) || (code >= 0x80 && code <= 0xff);',
    why: 'etagc 把空格（%x20）也当成合法字符',
    expect: 'etag：parseEntityTag 拒绝大小写错误的 w/、转义引号与未闭合引号',
  },
  {
    id: 'M04',
    file: 'src/etag.mjs',
    find: "  if (s === '*') return { kind: 'star', tags: [] };",
    replace: "  if (false) return { kind: 'star', tags: [] };",
    why: 'If-Match / If-None-Match 的 * 不再被识别为通配（落进 invalid）',
    expect: 'etag：parseEntityTagList 区分 star / tag / list / invalid',
  },
  {
    id: 'M05',
    file: 'src/etag.mjs',
    find: '  if (pa.weak || pb.weak) return false;',
    replace: '  if (false) return false;',
    why: 'strongMatch 不再拒绝弱标签（弱标签能通过强比较）',
    expect: 'etag：strongMatch 要求两者都不弱且 opaque-tag 相同',
  },
  {
    id: 'M06',
    file: 'src/etag.mjs',
    find: "export function weakMatch(a, b) {\n  const pa = parseEntityTag(a);\n  const pb = parseEntityTag(b);\n  if (!pa.ok || !pb.ok) return false;\n  return pa.opaque === pb.opaque;\n}",
    replace: "export function weakMatch(a, b) {\n  const pa = parseEntityTag(a);\n  const pb = parseEntityTag(b);\n  if (!pa.ok || !pb.ok) return false;\n  return pa.tag === pb.tag;\n}",
    why: 'weakMatch 按完整 tag 比较（W/"v1" 与 "v1" 不再相等）',
    expect: 'etag：weakMatch 只比较 opaque-tag（忽略弱标记）',
  },
  {
    id: 'M07',
    file: 'src/etag.mjs',
    find: "  return typeof tag === 'string' && tag.startsWith('W/');",
    replace: "  return typeof tag === 'string' && tag.startsWith('W');",
    why: 'isWeakTag 只认首字母 W（W/v1 也被当成弱标签）',
    expect: 'etag：isWeakTag 与 opaqueTag',
  },

  // ── httpdate：HTTP-date 三种格式与 50 年规则 ──────────────────
  {
    id: 'M08',
    file: 'src/httpdate.mjs',
    find: '  if (year > nowYear + 50) year -= 100;',
    replace: '  if (year > nowYear + 40) year -= 100;',
    why: 'RFC 850 两位年的 50 年规则改成 40 年（69 被展开成 1969）',
    expect: 'httpdate：RFC 850 两位年按 50 年规则展开',
  },
  {
    id: 'M09',
    file: 'src/httpdate.mjs',
    find: "  let year = Math.floor(nowYear / 100) * 100 + yy;",
    replace: '  let year = 1900 + yy;',
    why: '两位年固定按 19xx 展开（不随 now 的世纪走）',
    expect: 'httpdate：RFC 850 两位年按 50 年规则展开',
  },
  {
    id: 'M10',
    file: 'src/httpdate.mjs',
    find: "  if (day < 1 || day > daysInMonth(year, monthIdx)) return 'bad-day';",
    replace: "  if (false) return 'bad-day';",
    why: '不再校验日历（Feb 30 被 Date 归一成 3 月 2 日仍算合法）',
    expect: 'httpdate：parseHttpDate 拒绝非法日期与畸形格式',
  },
  {
    id: 'M11',
    file: 'src/httpdate.mjs',
    find: "  if (hour > 23) return 'bad-hour';",
    replace: "  if (hour > 24) return 'bad-hour';",
    why: '小时允许到 24（24:00:00 被当成合法）',
    expect: 'httpdate：parseHttpDate 拒绝非法日期与畸形格式',
  },
  {
    id: 'M12',
    file: 'src/httpdate.mjs',
    find: "  if (minute > 59) return 'bad-minute';",
    replace: "  if (minute > 60) return 'bad-minute';",
    why: '分钟允许到 60（08:60:00 被当成合法）',
    expect: 'httpdate：parseHttpDate 拒绝非法日期与畸形格式',
  },
  {
    id: 'M13',
    file: 'src/httpdate.mjs',
    find: "  if (s.length === 0) return { valid: false, reason: 'empty' };",
    replace: "  if (s.length === 0) return { valid: true, seconds: 0, format: 'imf' };",
    why: '空串被当成合法日期（1970-01-01）',
    expect: 'httpdate：parseHttpDate 拒绝非法日期与畸形格式',
  },
  {
    id: 'M14',
    file: 'src/httpdate.mjs',
    find: '    + `${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())} GMT`;',
    replace: '    + `${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())} UTC`;',
    why: 'formatHttpDate 输出 UTC 而不是 IMF-fixdate 要求的 GMT',
    expect: 'httpdate：formatHttpDate 输出 IMF-fixdate 且与 parseHttpDate 往返一致',
  },

  // ── policy：策略 dial 校验与归一 ─────────────────────────────
  {
    id: 'M15',
    file: 'src/policy.mjs',
    find: "  lastModified: 'weak',",
    replace: "  lastModified: 'strong',",
    why: '缺省 Last-Modified 被当成强验证器（默认 dial 不再等于 RFC 语义）',
    expect: 'policy：缺省 dial 就是 RFC 9110 的默认语义',
  },
  {
    id: 'M16',
    file: 'src/policy.mjs',
    find: "    if (!TOP_KEYS.includes(k)) throw new PolicyError(`策略里不认识的字段：${k}`);",
    replace: "    if (false) throw new PolicyError(`策略里不认识的字段：${k}`);",
    why: '策略里的未知字段不再报错（拼错的 dial 被静默忽略）',
    expect: 'policy：未知字段与非法枚举一律 PolicyError',
  },
  {
    id: 'M17',
    file: 'src/policy.mjs',
    find: '  if (order.length !== STEP_NAMES.length) {',
    replace: '  if (false) {',
    why: 'order 长度不再校验（缺步骤时落进「缺少步骤」分支，错误码信息不同）',
    expect: 'policy：order 必须是五个步骤的一个排列',
  },
  {
    id: 'M18',
    file: 'src/policy.mjs',
    find: "    if (ignoreMethods.includes(up)) throw new PolicyError(`ignoreMethods 里 ${up} 出现了两次`);",
    replace: "    if (false) throw new PolicyError(`ignoreMethods 里 ${up} 出现了两次`);",
    why: 'ignoreMethods 重复条目不再被拒绝（PUT 与 put 同时出现）',
    expect: 'policy：ignoreMethods 归一为大写并拒绝重复与非法方法名',
  },
  {
    id: 'M19',
    file: 'src/policy.mjs',
    find: "    if (policy[step] === 'opaque') out.push(step);",
    replace: '    if (false) out.push(step);',
    why: 'opaqueSteps 恒为空（CP150 永不发射）',
    expect: 'policy：opaqueSteps 按步骤顺序列出 opaque 步骤',
  },
  {
    id: 'M20',
    file: 'src/policy.mjs',
    find: '  if (raw.schema !== SCHEMA) {',
    replace: '  if (false) {',
    why: 'schema 不匹配不再被拒绝（v0 策略被当成 v1 审）',
    expect: 'policy：schema 缺失或不匹配被拒绝',
  },
  {
    id: 'M21',
    file: 'src/policy.mjs',
    find: "  if (typeof value !== 'string' || !allowed.includes(value)) {",
    replace: "  if (typeof value !== 'string') {",
    why: '枚举值不再校验（ifMatch: "sometimes" 被接受）',
    expect: 'policy：未知字段与非法枚举一律 PolicyError',
  },

  // ── reference：RFC 9110 §13 参考求值器 ───────────────────────
  {
    id: 'M22',
    file: 'src/reference.mjs',
    find: "    if (list.kind === 'star') cond = rep.exists;",
    replace: "    if (list.kind === 'star') cond = !rep.exists;",
    why: 'If-Match: * 的语义取反（资源存在时反而 412）',
    expect: 'reference：If-Match 用强比较，不匹配回 412',
  },
  {
    id: 'M23',
    file: 'src/reference.mjs',
    find: "    if (im) ignored.push('If-Unmodified-Since');",
    replace: "    if (false) ignored.push('If-Unmodified-Since');",
    why: '有 If-Match 时 If-Unmodified-Since 不再记入 ignored（屏幕上的 ignored 列表漏项）',
    expect: 'reference：If-Unmodified-Since 在有 If-Match 时必须被忽略',
  },
  {
    id: 'M24',
    file: 'src/reference.mjs',
    find: '  } else if (ius) {\n    // 步骤 2：If-Unmodified-Since（last-modified <= date 为真）',
    replace: '  } else if (false) {\n    // 步骤 2：If-Unmodified-Since（last-modified <= date 为真）',
    why: '没有 If-Match 时 If-Unmodified-Since 步骤被整个跳过（过期日期也放行）',
    expect: 'reference：If-Unmodified-Since 在有 If-Match 时必须被忽略',
  },
  {
    id: 'M25',
    file: 'src/reference.mjs',
    find: "    if (iusDate.valid && lmOk && !(lm.seconds <= iusDate.seconds)) return failed(ignored);",
    replace: "    if (iusDate.valid && lmOk && !(lm.seconds < iusDate.seconds)) return failed(ignored);",
    why: 'If-Unmodified-Since 把 <= 写成 <（Last-Modified 恰好等于日期时反而 412）',
    expect: 'reference：If-Unmodified-Since 在有 If-Match 时必须被忽略',
  },
  {
    id: 'M26',
    file: 'src/reference.mjs',
    find: "    if (inm) ignored.push('If-Modified-Since');",
    replace: "    if (false) ignored.push('If-Modified-Since');",
    why: '有 If-None-Match 时 If-Modified-Since 不再记入 ignored',
    expect: 'reference：If-Modified-Since 只在 GET/HEAD 且无 If-None-Match 时求值',
  },
  {
    id: 'M27',
    file: 'src/reference.mjs',
    find: "    if (list.kind === 'star') cond = !rep.exists;",
    replace: "    if (list.kind === 'star') cond = rep.exists;",
    why: 'If-None-Match: * 的语义取反（资源存在时反而继续执行）',
    expect: 'reference：If-None-Match 用弱比较，GET 命中回 304、写方法回 412',
  },
  {
    id: 'M28',
    file: 'src/reference.mjs',
    find: '      const match = rep.exists && rep.etag !== null && list.tags.some((t) => weakMatch(t, rep.etag));',
    replace: '      const match = rep.exists && rep.etag !== null && list.tags.some((t) => strongMatch(t, rep.etag));',
    why: 'If-None-Match 改用强比较（请求里的弱标签不匹配当前强标签 → 200 而不是 304）',
    expect: 'reference：If-None-Match 用弱比较，GET 命中回 304、写方法回 412',
  },
  {
    id: 'M29',
    file: 'src/reference.mjs',
    find: "    if (imsDate.valid && lmOk && !(lm.seconds > imsDate.seconds)) return notModified(ignored);",
    replace: "    if (imsDate.valid && lmOk && !(lm.seconds >= imsDate.seconds)) return notModified(ignored);",
    why: 'If-Modified-Since 把 > 写成 >=（Last-Modified 等于日期时判成已修改 → 200）',
    expect: 'reference：If-Modified-Since 只在 GET/HEAD 且无 If-None-Match 时求值',
  },
  {
    id: 'M30',
    file: 'src/reference.mjs',
    find: '  if (!lastModifiedStrong || lm === null || !lm.valid) return false;',
    replace: '  if (lm === null || !lm.valid) return false;',
    why: 'If-Range 的日期不再要求 Last-Modified 是强验证器',
    expect: 'reference：If-Range 用强比较，日期必须精确等于 Last-Modified',
  },
  {
    id: 'M31',
    file: 'src/reference.mjs',
    find: '  return d.seconds === lm.seconds;',
    replace: '  return d.seconds <= lm.seconds;',
    why: 'If-Range 的日期比较从精确相等变成 <=（早于 Last-Modified 的日期也回 206）',
    expect: 'reference：If-Range 用强比较，日期必须精确等于 Last-Modified',
  },
  {
    id: 'M32',
    file: 'src/reference.mjs',
    find: '  if (IGNORED_METHODS.has(method)) return perform([]);',
    replace: '  if (false) return perform([]);',
    why: 'CONNECT / OPTIONS / TRACE 不再忽略前置条件',
    expect: 'reference：CONNECT/OPTIONS/TRACE 与非 2xx 无条件响应忽略全部前置条件',
  },
  {
    id: 'M33',
    file: 'src/reference.mjs',
    find: '  if (!(unconditionalStatus === 412 || (unconditionalStatus >= 200 && unconditionalStatus < 300))) return perform([]);',
    replace: '  if (!(unconditionalStatus === 412 || (unconditionalStatus >= 200 && unconditionalStatus < 300))) return failed([]);',
    why: '非 2xx 无条件响应不再直接执行，而是被当成 412 前置条件失败',
    expect: 'reference：CONNECT/OPTIONS/TRACE 与非 2xx 无条件响应忽略全部前置条件',
  },
  {
    id: 'M34',
    file: 'src/reference.mjs',
    find: "  if (typeof method !== 'string' || !/^[A-Za-z][A-Za-z0-9-]*$/.test(method)) {",
    replace: "  if (typeof method !== 'string') {",
    why: 'method 不再校验 token 形状（"PU T" 被接受）',
    expect: 'reference：normalizeRequest 拒绝非法请求并归一字段',
  },
  {
    id: 'M35',
    file: 'src/reference.mjs',
    find: '    headers[k.toLowerCase()] = v;',
    replace: '    headers[k] = v;',
    why: '请求头键不再小写归一（If-Match 大小写变体匹配不上）',
    expect: 'reference：normalizeRequest 拒绝非法请求并归一字段',
  },

  // ── evaluate：策略求值器 ─────────────────────────────────────
  {
    id: 'M36',
    file: 'src/evaluate.mjs',
    find: "  if (policy.ifRange === 'date-le') return lm.seconds <= d.seconds;",
    replace: "  if (policy.ifRange === 'date-le') return lm.seconds >= d.seconds;",
    why: 'If-Range date-le 的比较方向反了（晚于 Last-Modified 的日期不匹配）',
    expect: 'evaluate：ifRange 的 date-le 用小于等于、date-exact 用精确相等',
  },
  {
    id: 'M37',
    file: 'src/evaluate.mjs',
    find: "  if (policy.ifRange === 'date-exact') return d.seconds === lm.seconds;",
    replace: "  if (policy.ifRange === 'date-exact') return true;",
    why: 'If-Range date-exact 恒为真（任何日期都回 206）',
    expect: 'evaluate：ifRange 的 date-le 用小于等于、date-exact 用精确相等',
  },
  {
    id: 'M38',
    file: 'src/evaluate.mjs',
    find: "          && list.tags.some((t) => (policy.ifMatch === 'weak' ? weakMatch(t, rep.etag) : strongMatch(t, rep.etag)));",
    replace: '          && list.tags.some((t) => strongMatch(t, rep.etag));',
    why: 'If-Match 的 weak dial 不再走弱比较（W/"v1" 过不了）',
    expect: 'evaluate：ifMatch weak 比较让 W/ 标签通过',
  },
  {
    id: 'M39',
    file: 'src/evaluate.mjs',
    find: "          && list.tags.some((t) => (policy.ifNoneMatch === 'strong' ? strongMatch(t, rep.etag) : weakMatch(t, rep.etag)));",
    replace: '          && list.tags.some((t) => weakMatch(t, rep.etag));',
    why: 'If-None-Match 的 strong dial 不再走强比较（弱标签仍匹配 → 412）',
    expect: 'evaluate：ifNoneMatch strong 比较让弱标签不匹配',
  },
  {
    id: 'M40',
    file: 'src/evaluate.mjs',
    find: "        if (policy.ifNoneMatchStar === 'always-true') cond = true;",
    replace: "        if (policy.ifNoneMatchStar === 'always-true') cond = false;",
    why: 'ifNoneMatchStar always-true 把 * 当成恒匹配（条件创建被 412 拦下）',
    expect: 'evaluate：ifNoneMatchStar always-true 与 always-false 的语义',
  },
  {
    id: 'M41',
    file: 'src/evaluate.mjs',
    find: "        else if (policy.ifNoneMatchStar === 'always-false') cond = false;",
    replace: "        else if (policy.ifNoneMatchStar === 'always-false') cond = true;",
    why: 'ifNoneMatchStar always-false 把 * 当成恒不匹配（不存在的资源也被 412）',
    expect: 'evaluate：ifNoneMatchStar always-true 与 always-false 的语义',
  },
  {
    id: 'M42',
    file: 'src/evaluate.mjs',
    find: '  if (methodIgnored) {',
    replace: '  if (false) {',
    why: 'ignoreMethods 不再生效（豁免方法上的前置条件照常求值）',
    expect: 'evaluate：ignoreMethods 命中时直接 perform，不记任何步骤求值',
  },
  {
    id: 'M43',
    file: 'src/evaluate.mjs',
    find: "  if (non2xx && policy.non2xx === 'ignore-preconditions') {",
    replace: '  if (false) {',
    why: '非 2xx 短路不再生效（本应 404 的请求被前置条件改判 412）',
    expect: 'evaluate：non2xx 与 ifModifiedSince / ifUnmodifiedSince 的 always 模式',
  },
  {
    id: 'M44',
    file: 'src/evaluate.mjs',
    find: "      if (policy.ifUnmodifiedSince === 'standard' && has('if-match')) {",
    replace: '      if (false) {',
    why: '有 If-Match 时仍求值 If-Unmodified-Since（standard 门槛失效）',
    expect: 'evaluate：non2xx 与 ifModifiedSince / ifUnmodifiedSince 的 always 模式',
  },
  {
    id: 'M45',
    file: 'src/evaluate.mjs',
    find: "      if (policy.ifModifiedSince === 'standard') {",
    replace: '      if (false) {',
    why: 'If-Modified-Since 的 standard 门槛失效（非 GET/HEAD 与有 INM 时仍求值）',
    expect: 'evaluate：标准 dial 的策略求值器与 RFC 参考在请求网格上逐项一致',
  },
  {
    id: 'M46',
    file: 'src/evaluate.mjs',
    find: "      if (policy.ifMatch === 'opaque') { steps.push({ step, action: 'opaque', outcome: null }); return finish('unknown', null); }",
    replace: "      if (false) { steps.push({ step, action: 'opaque', outcome: null }); return finish('unknown', null); }",
    why: 'ifMatch 的 opaque 步骤不再停下，而是按普通标签继续求值',
    expect: 'evaluate：opaque 步骤返回 unknown 并停下',
  },
  {
    id: 'M47',
    file: 'src/evaluate.mjs',
    find: "      if (policy.ifMatch === 'ignore') { steps.push({ step, action: 'ignored', outcome: null, reason: 'policy' }); continue; }",
    replace: "      if (false) { steps.push({ step, action: 'ignored', outcome: null, reason: 'policy' }); continue; }",
    why: 'ifMatch 的 ignore dial 不再跳过该步（仍按强比较求值）',
    expect: 'evaluate：ignore 的步骤记入 steps 且不求值',
  },
  {
    id: 'M48',
    file: 'src/evaluate.mjs',
    find: "      if (cond) return finish('perform', 206, true);",
    replace: "      if (cond) return finish('perform', 200, false);",
    why: 'If-Range 匹配时不再回 206（Range 没被应用）',
    expect: 'evaluate：标准 dial 的策略求值器与 RFC 参考在请求网格上逐项一致',
  },
  {
    id: 'M49',
    file: 'src/evaluate.mjs',
    find: '  const non2xx = !(unconditionalStatus === 412 || (unconditionalStatus >= 200 && unconditionalStatus < 300));',
    replace: '  const non2xx = !(unconditionalStatus >= 200 && unconditionalStatus < 300);',
    why: '无条件响应为 412 时也被当成非 2xx 短路（RFC 要求照常求值）',
    expect: 'evaluate：标准 dial 的策略求值器与 RFC 参考在请求网格上逐项一致',
  },
  {
    id: 'M50',
    file: 'src/evaluate.mjs',
    find: "      if (!cond) return (method === 'GET' || method === 'HEAD') ? finish('not-modified', 304) : finish('precondition-failed', 412);\n      continue;\n    }\n\n    if (step === 'ifModifiedSince') {",
    replace: "      if (!cond) return finish('precondition-failed', 412);\n      continue;\n    }\n\n    if (step === 'ifModifiedSince') {",
    why: 'If-None-Match 命中时 GET/HEAD 不再回 304（一律 412）',
    expect: 'evaluate：标准 dial 的策略求值器与 RFC 参考在请求网格上逐项一致',
  },
  {
    id: 'M51',
    file: 'src/evaluate.mjs',
    find: "      if (!modified) return (method === 'GET' || method === 'HEAD') ? finish('not-modified', 304) : finish('precondition-failed', 412);",
    replace: "      if (!modified) return finish('precondition-failed', 412);",
    why: 'If-Modified-Since 未修改时不再回 304（一律 412）',
    expect: 'evaluate：标准 dial 的策略求值器与 RFC 参考在请求网格上逐项一致',
  },

  // ── proof：结构证明 ──────────────────────────────────────────
  {
    id: 'M52',
    file: 'src/proof.mjs',
    find: "  } else if (v.lastModified === 'weak') {",
    replace: '  } else if (false) {',
    why: 'Last-Modified 弱验证器不再让 G-IUS 变 unsound',
    expect: 'proof：Last-Modified 弱验证器让 G-IUS 为 unsound 且证明结论为 unsound',
  },
  {
    id: 'M53',
    file: 'src/proof.mjs',
    find: "  } else if (policy.ifMatch === 'weak' && v.etag === 'weak') {",
    replace: '  } else if (false) {',
    why: '弱 ETag + If-Match 弱比较不再让 G-IF-MATCH 变 unsound',
    expect: 'proof：弱 ETag 加 If-Match 弱比较让 G-IF-MATCH 为 unsound',
  },
  {
    id: 'M54',
    file: 'src/proof.mjs',
    find: "  } else if (policy.ifNoneMatch === 'strong') {",
    replace: '  } else if (false) {',
    why: 'If-None-Match 强比较不再让 G-INM-TAG 变 unsound',
    expect: 'proof：ifNoneMatch strong 让 G-INM-TAG 为 unsound',
  },
  {
    id: 'M55',
    file: 'src/proof.mjs',
    find: "  if (policy.ifNoneMatch === 'ignore') {\n    add('G-INM-STAR'",
    replace: "  if (false) {\n    add('G-INM-STAR'",
    why: 'ifNoneMatch ignore 不再让 G-INM-STAR 变 unsound',
    expect: 'proof：ifNoneMatch strong 让 G-INM-TAG 为 unsound',
  },
  {
    id: 'M56',
    file: 'src/proof.mjs',
    find: '  if (ignoredWrites.length > 0) {',
    replace: '  if (false) {',
    why: '写入方法进 ignoreMethods 不再让 G-METHODS 变 unsound',
    expect: 'proof：状态变更方法进 ignoreMethods 让 G-METHODS 为 unsound',
  },
  {
    id: 'M57',
    file: 'src/proof.mjs',
    find: "    if (policy[step] === 'opaque') {",
    replace: '    if (false) {',
    why: 'opaque 步骤不再产生 OPAQUE-* 义务',
    expect: 'proof：opaque 步骤产生 OPAQUE 义务并把结论降为 unproven',
  },
  {
    id: 'M58',
    file: 'src/proof.mjs',
    find: "  const usableIfMatch = v.etag !== 'none' ? ifMatch : 'na';",
    replace: '  const usableIfMatch = ifMatch;',
    why: '不签发 ETag 时 If-Match 守卫仍被当成可用（G-SOME-GUARD 误判 sound）',
    expect: 'proof：不签发任何验证器时 G-SOME-GUARD 为 unsound',
  },
  {
    id: 'M59',
    file: 'src/proof.mjs',
    find: "  if (usable.includes('sound')) {",
    replace: '  if (false) {',
    why: 'G-SOME-GUARD 不再识别可用守卫（sound 策略被判 unsound）',
    expect: 'proof：sound 策略的全部义务为 sound',
  },
  {
    id: 'M60',
    file: 'src/proof.mjs',
    find: "  else if (obligations.some((o) => o.status === 'unproven')) status = 'unproven';",
    replace: "  else if (false) status = 'unproven';",
    why: '整体证明状态不再被 unproven 义务拉低（opaque 策略证明结论误为 sound）',
    expect: 'proof：opaque 步骤产生 OPAQUE 义务并把结论降为 unproven',
  },
  {
    id: 'M61',
    file: 'src/proof.mjs',
    find: "  if (policy.ifMatch === 'ignore') {",
    replace: '  if (false) {',
    why: 'ifMatch ignore 不再让 G-IF-MATCH 变 unsound（两层证据矛盾 → 夹具表多出 CP151）',
    expect: 'audit：每个策略夹具的结论与退出码一致',
  },
  {
    id: 'M62',
    file: 'src/proof.mjs',
    find: "  } else if (policy.ifNoneMatchStar === 'always-true') {",
    replace: '  } else if (false) {',
    why: 'If-None-Match: * 的 always-true 不再让 G-INM-STAR 变 unsound',
    expect: 'audit：每个策略夹具的结论与退出码一致',
  },

  // ── witness：见证搜索 ────────────────────────────────────────
  {
    id: 'M63',
    file: 'src/witness.mjs',
    find: "    if (spec.expect === 'performed') holds = pol.outcome === 'perform';",
    replace: "    if (spec.expect === 'performed') holds = false;",
    why: 'lost-update 见证的成立条件恒为假（所有放行类见证消失）',
    expect: 'witness：每个 flawed 夹具都能构造出对应规则码的见证',
  },
  {
    id: 'M64',
    file: 'src/witness.mjs',
    find: "    else if (spec.expect === 'unusable') holds = pol.outcome === 'precondition-failed' && pol.status === 412 && ref.status === 412;",
    replace: "    else if (spec.expect === 'unusable') holds = pol.outcome === 'precondition-failed' && pol.status === 412 && ref.status === 200;",
    why: 'unusable 见证要求参考回 200（弱 ETag 的 CP102 见证永远不成立）',
    expect: 'witness：weak-etag 给出 unusable 见证且不是 lost-update',
  },
  {
    id: 'M65',
    file: 'src/witness.mjs',
    find: "    when: (p) => p.validators.etag === 'weak' && p.ifMatch === 'strong',",
    replace: '    when: (p) => false,',
    why: 'CP102 探针不再触发（弱 ETag 的 unusable 见证消失）',
    expect: 'witness：weak-etag 给出 unusable 见证且不是 lost-update',
  },
  {
    id: 'M66',
    file: 'src/witness.mjs',
    find: "      expect: 'performed',\n      kind: 'lost-update',\n      client: 'if-unmodified-since',\n      method: 'PUT',\n      headers: { 'If-Unmodified-Since': D0 },\n      current: currentOf(p, { version: 2, at: T0 }),",
    replace: "      expect: 'diverge',\n      kind: 'lost-update',\n      client: 'if-unmodified-since',\n      method: 'PUT',\n      headers: { 'If-Unmodified-Since': D0 },\n      current: currentOf(p, { version: 2, at: T0 }),",
    why: 'CP110 探针改成要求分歧（弱验证器下参考同样执行 → 见证不成立）',
    expect: 'witness：lost-update 见证带 read / concurrent / client 三元组',
  },
  {
    id: 'M67',
    file: 'src/witness.mjs',
    find: 'const T0 = Math.floor(Date.UTC(2026, 11, 14, 10, 0, 0) / 1000);',
    replace: 'const T0 = Math.floor(Date.now() / 1000);',
    why: '见证时间戳改读系统时钟（输出不再可复现）',
    expect: 'witness：时间戳固定，不读系统时钟',
  },
  {
    id: 'M68',
    file: 'src/witness.mjs',
    find: "    when: (p) => p.ifRange === 'date-le' && p.validators.lastModified !== 'none',",
    replace: '    when: (p) => false,',
    why: 'CP141 探针不再触发（If-Range 日期用 <= 的分歧见证消失）',
    expect: 'witness：每个 flawed 夹具都能构造出对应规则码的见证',
  },
  {
    id: 'M69',
    file: 'src/witness.mjs',
    find: "      expect: 'performed',\n      kind: 'lost-update',\n      client: 'if-unmodified-since',\n      method: 'PUT',\n      headers: { 'If-Unmodified-Since': D0 },\n      current: currentOf(p, { version: 2, at: T0 }),",
    replace: "      expect: 'performed',\n      kind: 'lost-update',\n      client: 'if-unmodified-since',\n      method: 'PUT',\n      headers: { 'If-Unmodified-Since': D1 },\n      current: currentOf(p, { version: 2, at: T0 }),",
    why: 'CP110 见证请求头写成 D1（Last-Modified 比 D1 小 → 参考会 412，见证不再是同秒写）',
    expect: 'witness：lost-update 见证带 read / concurrent / client 三元组',
  },

  // ── audit：审计编排与交叉核对 ────────────────────────────────
  {
    id: 'M70',
    file: 'src/audit.mjs',
    find: "const GUARD_CODES = new Set(['CP101', 'CP110', 'CP111', 'CP112', 'CP113', 'CP114', 'CP115', 'CP121', 'CP122']);",
    replace: "const GUARD_CODES = new Set(['CP101', 'CP110', 'CP111', 'CP112', 'CP113', 'CP114', 'CP115', 'CP121']);",
    why: 'GUARD_CODES 漏掉 CP122（守卫缺陷见证被当成两层矛盾 → 误发 CP151）',
    expect: 'audit：crossCheck 在 proof=unsound 但无守卫见证时给出 CP151',
  },
  {
    id: 'M71',
    file: 'src/audit.mjs',
    find: "  if (proof.status === 'sound' && lostUpdate) {",
    replace: '  if (false) {',
    why: 'proof=sound 却有 lost-update 见证时不再发 CP151',
    expect: 'audit：crossCheck 在 proof=sound 但存在 lost-update 见证时给出 CP151',
  },
  {
    id: 'M72',
    file: 'src/audit.mjs',
    find: "  if (proof.status === 'unsound' && !guardWitness) {",
    replace: '  if (false) {',
    why: 'proof=unsound 却没有守卫见证时不再发 CP151',
    expect: 'audit：crossCheck 在 proof=unsound 但无守卫见证时给出 CP151',
  },
  {
    id: 'M73',
    file: 'src/audit.mjs',
    find: "  if (proof.status === 'unproven' && !findings.some((f) => f.code === 'CP150' || f.code === 'CP151')) {",
    replace: '  if (false) {',
    why: 'proof=unproven 且没有原因时不再发 CP151',
    expect: 'audit：crossCheck 在 proof=unproven 且无 CP150 时给出 CP151',
  },
  {
    id: 'M74',
    file: 'src/audit.mjs',
    find: '  for (const step of opaqueSteps(policy)) {',
    replace: '  for (const step of []) {',
    why: 'opaque 步骤不再产生 CP150（unproven 策略被折叠成 sound）',
    expect: 'audit：unproven 夹具结论 unproven、退出码 3，且不折叠成 sound',
  },
  {
    id: 'M75',
    file: 'src/audit.mjs',
    find: '  const verdict = verdictFromFindings(findings);',
    replace: "  const verdict = findings.some((f) => f.severity === 'unproven') ? 'unproven' : verdictFromFindings(findings);",
    why: '结论合成让 unproven 压过 flawed（缺陷被「还有没查清的部分」冲淡）',
    expect: 'audit：opaque 与缺陷并存时 flawed 优先于 unproven',
  },
  {
    id: 'M76',
    file: 'src/audit.mjs',
    find: '    if (ra !== rb) return ra - rb;',
    replace: '    if (ra !== rb) return rb - ra;',
    why: 'findings 按规则表逆序排序',
    expect: 'audit：findings 按规则表顺序排序',
  },
  {
    id: 'M77',
    file: 'src/audit.mjs',
    find: "    if (e instanceof PolicyError) return { ok: false, errors: [e.message] };",
    replace: "    if (e instanceof PolicyError) return { ok: true, errors: [e.message] };",
    why: 'checkPolicy 对非法策略返回 ok: true',
    expect: 'audit：checkPolicy 不抛异常地报告合法与非法策略',
  },
  {
    id: 'M78',
    file: 'src/audit.mjs',
    find: '  const proof = prove(policy);',
    replace: "  const proof = { status: 'sound', obligations: [] };",
    why: '审计不再调用结构证明（proof 恒为 sound，两层交叉核对失效）',
    expect: 'audit：默认 dial 夹具结论 flawed 并由 CP110 给出 lost-update 见证',
  },
  {
    id: 'M79',
    file: 'src/audit.mjs',
    find: '  for (const w of witnesses) push(finding(w.code, policy.name, w.message, w.witness));',
    replace: '  for (const w of []) push(finding(w.code, policy.name, w.message, w.witness));',
    why: '见证搜索的结果不再进入 findings（flawed 策略变成 sound）',
    expect: 'audit：默认 dial 夹具结论 flawed 并由 CP110 给出 lost-update 见证',
  },
  {
    id: 'M80',
    file: 'src/audit.mjs',
    find: '  const pol = evaluatePolicy(policy, input);',
    replace: '  const pol = evaluateReference(input);',
    why: 'checkRequest 拿参考求值器当策略求值器（永远 agree）',
    expect: 'audit：checkRequest 给出 agree / diverge / unknown 三种决策',
  },
  {
    id: 'M81',
    file: 'src/audit.mjs',
    find: '  const agrees = pol.outcome === ref.outcome && pol.status === ref.status;',
    replace: '  const agrees = true;',
    why: 'agrees 恒为 true（分歧请求被判 agree）',
    expect: 'audit：checkRequest 给出 agree / diverge / unknown 三种决策',
  },
  {
    id: 'M82',
    file: 'src/audit.mjs',
    find: '  let exitCode = EXIT_CODES.SOUND;',
    replace: '  let exitCode = EXIT_CODES.FLAWED;',
    why: 'checkRequest 的 agree 退出码从 0 变成 1',
    expect: 'audit：checkRequest 给出 agree / diverge / unknown 三种决策',
  },
  {
    id: 'M83',
    file: 'src/audit.mjs',
    find: '    exitCode = EXIT_CODES.FLAWED;',
    replace: '    exitCode = EXIT_CODES.UNPROVEN;',
    why: 'checkRequest 的 diverge 退出码从 1 变成 3',
    expect: 'audit：checkRequest 给出 agree / diverge / unknown 三种决策',
  },
  {
    id: 'M84',
    file: 'src/audit.mjs',
    find: '    exitCode = EXIT_CODES.UNPROVEN;',
    replace: '    exitCode = EXIT_CODES.SOUND;',
    why: 'checkRequest 的 unknown 退出码从 3 变成 0（弃权被当成一致）',
    expect: 'audit：checkRequest 给出 agree / diverge / unknown 三种决策',
  },
  {
    id: 'M85',
    file: 'src/audit.mjs',
    find: '    code = divergenceCode(policy, request.method, request.headers, pol, ref);',
    replace: "    code = 'CP130';",
    why: 'checkRequest 的分歧一律归因到 CP130（不再找对应探针码）',
    expect: 'audit：checkRequest 对策略与参考分歧给出对应规则码',
  },
  {
    id: 'M86',
    file: 'src/audit.mjs',
    find: "  if (pol.outcome === 'unknown') {",
    replace: '  if (false) {',
    why: 'opaque 步骤的 unknown 判定被落进 diverge 分支（退出码 1 而不是 3）',
    expect: 'audit：checkRequest 给出 agree / diverge / unknown 三种决策',
  },

  // ── report：渲染 ─────────────────────────────────────────────
  {
    id: 'M87',
    file: 'src/report.mjs',
    find: "    else if (c < 0x20 || c === 0x7F || (c >= 0x80 && c <= 0x9F)) out += `\\\\u${c.toString(16).toUpperCase().padStart(4, '0')}`;",
    replace: "    else if (c < 0x20) out += `\\\\u${c.toString(16).toUpperCase().padStart(4, '0')}`;",
    why: 'screenText 不再转义 DEL 与 C1 控制字符',
    expect: 'report：screenText 转义控制字符',
  },
  {
    id: 'M88',
    file: 'src/report.mjs',
    find: '  return `${body}退出码 ${exitCode}\\n`;',
    replace: '  return body;',
    why: 'withExit 不再把退出码行追加到最后',
    expect: 'report：withExit 把退出码追加到最后一行',
  },
  {
    id: 'M89',
    file: 'src/report.mjs',
    find: '  if (opts.quiet) return `${result.verdict}\\n`;',
    replace: '  if (false) return `${result.verdict}\\n`;',
    why: '--quiet 不再只输出结论词（整份报告照印）',
    expect: 'report：renderAudit --quiet 只输出结论词',
  },
  {
    id: 'M90',
    file: 'src/report.mjs',
    find: '  lines.push(`结论 ${result.verdict} —— ${VERDICT_LABELS[result.verdict]}`);',
    replace: '  lines.push(`结论 ${result.verdict} —— ${VERDICT_LABELS[result.verdict]}（退出码 ${result.exitCode}）`);',
    why: '渲染层把退出码写进结论行（与 CLI 追加的末行退出码重复 / 可能自相矛盾）',
    expect: 'report：renderAudit 打印策略汇总、证明义务与发现',
  },
  {
    id: 'M91',
    file: 'src/report.mjs',
    find: '  const tag = info.code ? `${info.decision}（${info.code}）` : info.decision;',
    replace: '  const tag = info.decision;',
    why: 'renderCheckRequest 不再打印规则码（只印 decision）',
    expect: 'report：renderCheckRequest 打印决策、规则码与 RFC 参考结果',
  },
  {
    id: 'M92',
    file: 'src/report.mjs',
    find: '  return `${JSON.stringify({ version: VERSION, ...result }, null, 2)}\\n`;',
    replace: '  return `${JSON.stringify({ ...result }, null, 2)}\\n`;',
    why: '--json 输出丢掉 version 字段',
    expect: 'report：toJson 带 version 与原始结果',
  },
  {
    id: 'M93',
    file: 'src/report.mjs',
    find: '    for (const r of RULES.filter((x) => x.layer === layer)) {',
    replace: "    for (const r of RULES.filter((x) => x.layer === layer && x.severity !== 'unproven')) {",
    why: 'renderRules 漏印 unproven 级规则（CP150 / CP151）',
    expect: 'report：renderRules 覆盖全部规则码与层',
  },
  {
    id: 'M94',
    file: 'src/report.mjs',
    find: '  return screenText(JSON.stringify(String(s)));',
    replace: '  return String(s);',
    why: 'show 不再输出带引号的字符串字面量',
    expect: 'report：show 输出带引号的字符串字面量',
  },
  {
    id: 'M95',
    file: 'src/report.mjs',
    find: '  if (findings.length === 0) return [`${indent}发现（0）：无`];',
    replace: '  if (findings.length === 0) return [];',
    why: '零发现时不再打印「发现（0）：无」',
    expect: 'report：renderAudit 打印策略汇总、证明义务与发现',
  },

  // ── cli：退出码与参数校验 ────────────────────────────────────
  {
    id: 'M96',
    file: 'src/cli.mjs',
    find: '      process.exitCode = r.exitCode;',
    replace: '      process.exitCode = 0;',
    why: 'audit 的进程退出码恒为 0（屏幕上的退出码行与真实退出码互相否定）',
    expect: 'cli：audit unproven 夹具 —— 退出码 3，屏幕上的退出码行与真实退出码一致',
  },
  {
    id: 'M97',
    file: 'src/cli.mjs',
    find: "      process.exitCode = (args.help || cmd === 'help') ? 0 : 2;",
    replace: '      process.exitCode = 2;',
    why: '--help / help 被当成用法错误（描述型调用退出 2）',
    expect: 'cli：--help 打印用法并退出 0',
  },
  {
    id: 'M98',
    file: 'src/cli.mjs',
    find: '    if (!allowed.has(k)) {',
    replace: '    if (false) {',
    why: '子命令不再拒绝不属于它的标志',
    expect: 'cli：子命令不接受不属于它的标志（rules 不认识 --quiet）',
  },
  {
    id: 'M99',
    file: 'src/cli.mjs',
    find: '      throw new UsageError(`读不到输入文件：${p}（${e.code ?? e.message}）`);',
    replace: '      throw e;',
    why: '读不到文件被当成内部错误（不再是用法错误）',
    expect: 'cli：读不到策略文件 → 退出 2',
  },
  {
    id: 'M100',
    file: 'src/cli.mjs',
    find: "      if (args._[2] === undefined) throw new UsageError('check-request 需要第二个参数：请求文件路径（或 - 读 stdin）');",
    replace: "      if (false) throw new UsageError('check-request 需要第二个参数：请求文件路径（或 - 读 stdin）');",
    why: 'check-request 缺第二个参数不再报用法错误',
    expect: 'cli：check-request 缺少请求参数 → 退出 2',
  },
  {
    id: 'M101',
    file: 'src/cli.mjs',
    find: '      process.exitCode = info.exitCode;',
    replace: '      process.exitCode = 0;',
    why: 'check-request 的进程退出码恒为 0（diverge / unknown 也退出 0）',
    expect: 'cli：check-request 给出 agree / diverge / unknown 与对应退出码',
  },
  {
    id: 'M102',
    file: 'src/cli.mjs',
    find: "    text = readFileSync(0, 'utf8');",
    replace: "    text = '';",
    why: 'stdin 输入不再被读取（- 恒报输入不是合法 JSON）',
    expect: 'cli：从 stdin 读策略（-）',
  },
  {
    id: 'M103',
    file: 'src/cli.mjs',
    find: '    if (!FLAGS[cmd]) throw new UsageError(`未知子命令：${cmd}`);',
    replace: '    if (!FLAGS[cmd]) throw new Error(`未知子命令：${cmd}`);',
    why: '未知子命令被当成内部错误，而不是用法错误',
    expect: 'cli：未知子命令退出 2 并给出用法错误',
  },
  {
    id: 'M104',
    file: 'src/cli.mjs',
    find: "      if (args._[1] === undefined) throw new UsageError('audit 需要第一个参数：策略文件路径（或 - 读 stdin）');",
    replace: "      if (false) throw new UsageError('audit 需要第一个参数：策略文件路径（或 - 读 stdin）');",
    why: 'audit 缺第一个参数不再报用法错误（落进 JSON 解析错误）',
    expect: 'cli：audit 缺少参数 → 退出 2',
  },
  {
    id: 'M105',
    file: 'src/cli.mjs',
    find: '      process.stdout.write(args.json ? toJson({ rules: RULES }) : withExit(renderRules(), 0));',
    replace: '      process.stdout.write(withExit(renderRules(), 0));',
    why: 'rules --json 输出人类可读文本而不是 JSON',
    expect: 'cli：rules 列出全部规则并退出 0',
  },
  {
    id: 'M106',
    file: 'src/cli.mjs',
    find: '      process.stdout.write(args.json ? toJson(r) : withExit(renderAudit(r, { quiet: args.quiet === true }), r.exitCode));',
    replace: '      process.stdout.write(withExit(renderAudit(r, { quiet: args.quiet === true }), r.exitCode));',
    why: 'audit --json 输出人类可读文本而不是 JSON',
    expect: 'cli：audit --json 输出纯 JSON 且带 version 与 exitCode',
  },
  {
    id: 'M107',
    file: 'src/cli.mjs',
    find: '    if (e instanceof PolicyError) {',
    replace: '    if (false) {',
    why: '策略错误被当成内部错误（stderr 不再以「策略错误：」开头）',
    expect: 'cli：audit 非法策略 → 退出 2 并给出策略错误',
  },
  {
    id: 'M108',
    file: 'src/cli.mjs',
    find: "    if (args.version || cmd === 'version') {",
    replace: "    if (cmd === 'version') {",
    why: '--version 不再被识别（落进用法输出并退出 2）',
    expect: 'cli：--version 打印版本并退出 0',
  },
];

function cleanEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function runTests(dir) {
  const r = spawnSync(process.execPath, ['--test'], {
    cwd: dir,
    encoding: 'utf8',
    env: cleanEnv(),
    maxBuffer: 32 * 1024 * 1024,
  });
  const text = `${r.stdout ?? ''}\n${r.stderr ?? ''}`;
  const failed = [...text.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1].trim());
  const total = Number((/# tests (\d+)/.exec(text) ?? [])[1] ?? -1);
  const pass = Number((/# pass (\d+)/.exec(text) ?? [])[1] ?? -1);
  return { status: r.status, failed, total, pass, text };
}

// ── 基线 ────────────────────────────────────────────────────────
const base = runTests(ROOT);
if (base.status !== 0 || base.failed.length > 0) {
  process.stderr.write(`基线不是全绿（${base.pass}/${base.total}），变异测试无意义：\n${base.failed.join('\n')}\n`);
  process.exit(2);
}

const work = mkdtempSync(join(tmpdir(), 'condproof-mutate-'));
const rows = [];
let survived = 0;
let misdirected = 0;

try {
  for (const m of MUTATIONS) {
    const dir = join(work, m.id);
    mkdirSync(dir, { recursive: true });
    for (const sub of ['src', 'test', 'examples', 'bin']) {
      cpSync(join(ROOT, sub), join(dir, sub), { recursive: true });
    }
    cpSync(join(ROOT, 'package.json'), join(dir, 'package.json'));

    const target = join(dir, m.file);
    const before = readFileSync(target, 'utf8');
    if (!before.includes(m.find)) {
      rows.push({ id: m.id, state: '无效', detail: `找不到变异点：${m.find.slice(0, 48)}` });
      misdirected += 1;
      continue;
    }
    writeFileSync(target, before.replace(m.find, () => m.replace));
    const r = runTests(dir);
    writeFileSync(target, before);

    if (r.status === 0) {
      rows.push({ id: m.id, state: '存活', detail: `${m.why}（${r.pass}/${r.total} 仍全绿）` });
      survived += 1;
      continue;
    }
    const hit = r.failed.some((n) => n === m.expect);
    if (!hit) {
      rows.push({ id: m.id, state: '指错', detail: `${m.why} → 红在：${r.failed.slice(0, 2).join(' / ') || '（未捕获）'}` });
      misdirected += 1;
      continue;
    }
    rows.push({ id: m.id, state: '被杀', detail: `${m.why} → ${r.failed.length} 条红，含预期用例` });
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

// ── 对账脚本自身的受控实验（铁律 136）─────────────────────────────
// 分层表只是散文的话，它错了也没人知道。这里故意把表改错，确认 sync 真的会红。
const SYNC_EXPERIMENTS = [
  {
    id: 'S01',
    why: '把 etag 从分层表里挪走（表与代码脱节）',
    file: 'ARCHITECTURE.md',
    find: '| L0 | errors, etag, httpdate, rules, verdict, version | （无内部依赖） |',
    replace: '| L0 | errors, httpdate, rules, verdict, version | （无内部依赖） |',
  },
  {
    id: 'S02',
    why: '把版本号改成与 package.json 不一致',
    file: 'src/version.mjs',
    find: "export const VERSION = '0.1.0';",
    replace: "export const VERSION = '9.9.9';",
  },
  {
    id: 'S03',
    why: '给 L0 的 errors 加一条内部依赖（errors → version）',
    file: 'src/errors.mjs',
    find: 'export class UsageError extends Error {',
    replace: "import { VERSION } from './version.mjs';\nexport class UsageError extends Error {",
  },
  {
    id: 'S04',
    why: '在 src 里塞一个未登记的规则码 CP999',
    file: 'src/audit.mjs',
    find: "const GUARD_CODES = new Set(['CP101', 'CP110', 'CP111', 'CP112', 'CP113', 'CP114', 'CP115', 'CP121', 'CP122']);",
    replace: "const GUARD_CODES = new Set(['CP101', 'CP110', 'CP111', 'CP112', 'CP113', 'CP114', 'CP115', 'CP121', 'CP122']);\nconst _UNREGISTERED = 'CP999';",
  },
  {
    id: 'S05',
    why: 'ARCHITECTURE.md 的规则表漏掉 CP110（表比代码旧）',
    file: 'ARCHITECTURE.md',
    find: '| guard | CP110 | critical | lost-update-if-unmodified-since |',
    replace: '| guard | CP109 | critical | lost-update-if-unmodified-since |',
  },
  {
    id: 'S06',
    why: '把 CP110 的标题改成与 CP111 重复',
    file: 'src/rules.mjs',
    find: "title: 'lost-update-if-unmodified-since'",
    replace: "title: 'lost-update-if-match-ignored'",
  },
  {
    id: 'S07',
    why: 'README 把公开导出数写成 51（实测 52）',
    file: 'README.md',
    find: '公开导出 52 个',
    replace: '公开导出 51 个',
  },
  {
    id: 'S08',
    why: 'README 把模块数写成 16（实测 15）',
    file: 'README.md',
    find: '15 个模块 / 41 条内部依赖',
    replace: '16 个模块 / 41 条内部依赖',
  },
  {
    id: 'S09',
    why: '把 reference 挪进 L0 却仍声称「无内部依赖」（reference 依赖 etag / httpdate）',
    file: 'ARCHITECTURE.md',
    find: '| L0 | errors, etag, httpdate, rules, verdict, version | （无内部依赖） |\n| L1 | policy, reference | L0 |',
    replace: '| L0 | errors, etag, httpdate, reference, rules, verdict, version | （无内部依赖） |\n| L1 | policy | L0 |',
  },
];

function runSync(dir) {
  const r = spawnSync(process.execPath, ['scripts/check-rules-sync.mjs'], {
    cwd: dir,
    encoding: 'utf8',
    env: cleanEnv(),
    maxBuffer: 32 * 1024 * 1024,
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

const syncRows = [];
let syncMissed = 0;
const work2 = mkdtempSync(join(tmpdir(), 'condproof-sync-'));
try {
  for (const e of SYNC_EXPERIMENTS) {
    const dir = join(work2, e.id);
    mkdirSync(dir, { recursive: true });
    for (const sub of ['src', 'scripts', 'test', 'examples', 'bin']) {
      cpSync(join(ROOT, sub), join(dir, sub), { recursive: true });
    }
    for (const f of ['package.json', 'ARCHITECTURE.md', 'README.md']) {
      cpSync(join(ROOT, f), join(dir, f));
    }
    const target = join(dir, e.file);
    const before = readFileSync(target, 'utf8');
    if (!before.includes(e.find)) {
      syncRows.push({ id: e.id, state: '无效', detail: `找不到实验点：${e.find.slice(0, 40)}` });
      syncMissed += 1;
      continue;
    }
    writeFileSync(target, before.replace(e.find, () => e.replace));
    const r = runSync(dir);
    writeFileSync(target, before);
    if (r.status === 0) {
      syncRows.push({ id: e.id, state: '漏检', detail: `${e.why}（sync 仍然退出 0）` });
      syncMissed += 1;
    } else {
      const firstFail = (r.out.match(/FAIL (.+)/) ?? [])[1] ?? '（有失败但没印原因）';
      syncRows.push({ id: e.id, state: '被抓', detail: `${e.why} → ${firstFail}` });
    }
  }
} finally {
  rmSync(work2, { recursive: true, force: true });
}

const out = [];
out.push('condproof · 变异测试');
out.push('');
out.push(`基线 ${base.pass}/${base.total} 全绿，变异 ${MUTATIONS.length} 条，对账受控实验 ${SYNC_EXPERIMENTS.length} 条`);
out.push('');
out.push('【源码变异】');
for (const row of rows) {
  out.push(`  ${row.id}  ${row.state.padEnd(2, '　')}  ${row.detail}`);
}
out.push('');
out.push('【对账脚本受控实验】');
for (const row of syncRows) {
  out.push(`  ${row.id}  ${row.state.padEnd(2, '　')}  ${row.detail}`);
}
out.push('');
out.push(`被杀 ${rows.filter((r) => r.state === '被杀').length} / 存活 ${survived} / 指错 ${misdirected}`
  + ` / 对账漏检 ${syncMissed}`);
const ok = survived === 0 && misdirected === 0 && syncMissed === 0;
out.push(ok ? '结论 全部变异被杀，对账脚本的每条断言都能被证伪' : '结论 有变异存活、expect 指错或对账漏检');
out.push(`退出码 ${ok ? 0 : 1}`);
process.stdout.write(`${out.join('\n')}\n`);
process.exitCode = ok ? 0 : 1;
