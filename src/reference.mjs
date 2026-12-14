// L1：RFC 9110 §13 参考求值器 —— 「一台合规的 origin 服务器必须给出的判定」。
//
// 本模块独立于策略求值器（src/evaluate.mjs）：它不读任何策略 dial，只按 RFC 的六步走。
// 它有两个用途：
//   1. 见证搜索拿它当「应有的判定」，与策略判定逐项比对（分歧 → 一致性缺陷见证）；
//   2. crosscheck 拿它跟外部语料（preconform，examples/external/preconform/）逐条对账。
//
// 判定口径（RFC 9110 §13.2.2）：
//   §13.2.1 方法 CONNECT/OPTIONS/TRACE，或无条件响应非 2xx 且非 412 → 忽略全部前置条件，直接 perform；
//   1 If-Match 存在：真 → 跳到 3；假 → 412
//   2 否则若 If-Unmodified-Since 存在：真 → 跳到 3；假 → 412
//   3 If-None-Match 存在：真 → 跳到 5；假且 GET/HEAD → 304；假且其他方法 → 412
//   4 否则若 GET/HEAD 且 If-Modified-Since 存在：真 → 跳到 5；假 → 304
//   5 GET 且 Range 与 If-Range 同时存在：If-Range 真 → 206；否则忽略 Range 回 200
//   6 否则 perform
//
// 字段值非法时的口径（与外部语料一致）：把「没有可匹配的标签」当作条件结果 ——
//   If-Match 非法 / 空 → 条件假（412）；If-None-Match 非法 / 空 → 条件真（不匹配，继续）；
//   日期非法 / 日期列表 / 资源无修改日期 → 该日期条件被忽略（记入 ignored）。

import { parseEntityTagList, strongMatch, weakMatch } from './etag.mjs';
import { parseHttpDate } from './httpdate.mjs';

const IGNORED_METHODS = new Set(['CONNECT', 'OPTIONS', 'TRACE']);
const CONDITIONAL_FIELDS = ['If-Match', 'If-Unmodified-Since', 'If-None-Match', 'If-Modified-Since'];

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function normalizeRequest(input) {
  if (!isPlainObject(input)) throw new TypeError('请求必须是 JSON 对象');
  const method = input.method === undefined ? 'GET' : input.method;
  if (typeof method !== 'string' || !/^[A-Za-z][A-Za-z0-9-]*$/.test(method)) {
    throw new TypeError(`method 不是合法方法名：${JSON.stringify(input.method)}`);
  }
  const rawHeaders = input.headers === undefined ? {} : input.headers;
  if (!isPlainObject(rawHeaders)) throw new TypeError('headers 必须是对象');
  const headers = {};
  for (const [k, v] of Object.entries(rawHeaders)) {
    if (typeof v !== 'string') throw new TypeError(`请求头 ${k} 的值必须是字符串`);
    headers[k.toLowerCase()] = v;
  }
  const repRaw = input.representation === undefined ? {} : input.representation;
  if (!isPlainObject(repRaw)) throw new TypeError('representation 必须是对象');
  const exists = repRaw.exists === undefined ? true : Boolean(repRaw.exists);
  const etag = exists && typeof repRaw.etag === 'string' && repRaw.etag.length > 0 ? repRaw.etag : null;
  const lastModified = exists && typeof repRaw.lastModified === 'string' && repRaw.lastModified.length > 0 ? repRaw.lastModified : null;
  const unconditionalStatus = input.unconditionalStatus === undefined ? 200 : input.unconditionalStatus;
  if (!Number.isInteger(unconditionalStatus) || unconditionalStatus < 100 || unconditionalStatus > 599) {
    throw new TypeError(`unconditionalStatus 必须是 100–599 的整数（收到 ${JSON.stringify(input.unconditionalStatus)}）`);
  }
  return {
    method: method.toUpperCase(),
    headers,
    representation: { exists, etag, lastModified },
    unconditionalStatus,
    lastModifiedStrong: input.lastModifiedStrong === true,
    now: input.now === undefined ? undefined : input.now,
  };
}

function dateOf(value, now) {
  return value === undefined ? null : parseHttpDate(value, now);
}

// If-Range（§13.1.5）：实体标签用强比较；日期必须是强验证器且与 Last-Modified 精确相等。
function ifRangeHolds(value, rep, lm, now, lastModifiedStrong) {
  if (value.startsWith('W/')) return false;
  if (value.startsWith('"')) return rep.etag !== null && strongMatch(value, rep.etag);
  const d = parseHttpDate(value, now);
  if (!d.valid) return false;
  if (!lastModifiedStrong || lm === null || !lm.valid) return false;
  return d.seconds === lm.seconds;
}

export function evaluateReference(input) {
  const req = normalizeRequest(input);
  const { method, headers, representation: rep, unconditionalStatus, now, lastModifiedStrong } = req;
  const has = (name) => Object.prototype.hasOwnProperty.call(headers, name);
  const im = has('if-match');
  const ius = has('if-unmodified-since');
  const inm = has('if-none-match');
  const ims = has('if-modified-since');
  const ifRange = has('if-range');
  const range = has('range');

  const perform = (ignored, status = unconditionalStatus, rangeApplied = false) => ({ outcome: 'perform', status, rangeApplied, ignored });
  const notModified = (ignored) => ({ outcome: 'not-modified', status: 304, rangeApplied: false, ignored });
  const failed = (ignored) => ({ outcome: 'precondition-failed', status: 412, rangeApplied: false, ignored });

  // §13.2.1：这些情况下必须忽略全部前置条件（ignored 记空集，与语料口径一致）。
  if (IGNORED_METHODS.has(method)) return perform([]);
  if (!(unconditionalStatus === 412 || (unconditionalStatus >= 200 && unconditionalStatus < 300))) return perform([]);

  const lm = rep.lastModified !== null ? parseHttpDate(rep.lastModified, now) : null;
  const lmOk = lm !== null && lm.valid;
  const iusDate = dateOf(headers['if-unmodified-since'], now);
  const imsDate = dateOf(headers['if-modified-since'], now);

  // 「必须不被求值」的字段集合（§13.1.3 / §13.1.4 / §13.2.2）。
  const ignored = [];
  if (ius) {
    if (im) ignored.push('If-Unmodified-Since');
    else if (!iusDate.valid || !lmOk) ignored.push('If-Unmodified-Since');
  }
  if (ims) {
    if (inm) ignored.push('If-Modified-Since');
    else if (method !== 'GET' && method !== 'HEAD') ignored.push('If-Modified-Since');
    else if (!imsDate.valid || !lmOk) ignored.push('If-Modified-Since');
  }

  // 步骤 1：If-Match（强比较）
  if (im) {
    const list = parseEntityTagList(headers['if-match']);
    let cond = false;
    if (list.kind === 'star') cond = rep.exists;
    else if (list.tags.length > 0) cond = rep.exists && rep.etag !== null && list.tags.some((t) => strongMatch(t, rep.etag));
    if (!cond) return failed(ignored);
  } else if (ius) {
    // 步骤 2：If-Unmodified-Since（last-modified <= date 为真）
    if (iusDate.valid && lmOk && !(lm.seconds <= iusDate.seconds)) return failed(ignored);
  }

  // 步骤 3：If-None-Match（弱比较；* 在存在表示时为假）
  if (inm) {
    const list = parseEntityTagList(headers['if-none-match']);
    let cond = true;
    if (list.kind === 'star') cond = !rep.exists;
    else if (list.tags.length > 0) {
      const match = rep.exists && rep.etag !== null && list.tags.some((t) => weakMatch(t, rep.etag));
      cond = !match;
    }
    if (!cond) {
      if (method === 'GET' || method === 'HEAD') return notModified(ignored);
      return failed(ignored);
    }
  } else if ((method === 'GET' || method === 'HEAD') && ims) {
    // 步骤 4：If-Modified-Since（last-modified <= date 为「未修改」→ 304）
    if (imsDate.valid && lmOk && !(lm.seconds > imsDate.seconds)) return notModified(ignored);
  }

  // 步骤 5：If-Range
  if (method === 'GET' && range && ifRange) {
    const holds = ifRangeHolds(headers['if-range'], rep, lm, now, lastModifiedStrong);
    if (holds) return perform(ignored, 206, true);
    return perform(ignored, 200, false);
  }

  // 步骤 6：执行方法（GET + Range 且没有 If-Range → 假定 Range 适用 → 206）
  if (method === 'GET' && range) return perform(ignored, 206, true);
  return perform(ignored);
}

export { CONDITIONAL_FIELDS };
