// L1：策略校验与归一 —— 把「一份被声明的条件请求处理策略」变成带默认值的规范对象。
// 结构不合法一律 PolicyError（CLI 退出 2），不静默回落到默认值。
import { PolicyError } from './errors.mjs';

export const SCHEMA = 'condproof.policy.v1';
export const STEP_NAMES = ['ifMatch', 'ifUnmodifiedSince', 'ifNoneMatch', 'ifModifiedSince', 'ifRange'];
export const RFC_ORDER = ['ifMatch', 'ifUnmodifiedSince', 'ifNoneMatch', 'ifModifiedSince', 'ifRange'];
export const RFC_IGNORE_METHODS = ['CONNECT', 'OPTIONS', 'TRACE'];
export const WRITE_METHODS = ['PUT', 'PATCH', 'DELETE', 'POST'];

const TOP_KEYS = ['schema', 'name', 'validators', 'ifMatch', 'ifUnmodifiedSince', 'ifNoneMatch', 'ifNoneMatchStar', 'ifModifiedSince', 'ifRange', 'order', 'non2xx', 'ignoreMethods'];
const VALIDATOR_KEYS = ['etag', 'lastModified'];

const ENUMS = {
  etag: ['strong', 'weak', 'none'],
  lastModified: ['strong', 'weak', 'none'],
  ifMatch: ['strong', 'weak', 'ignore', 'opaque'],
  ifUnmodifiedSince: ['standard', 'always', 'ignore', 'opaque'],
  ifNoneMatch: ['weak', 'strong', 'ignore', 'opaque'],
  ifNoneMatchStar: ['exists', 'always-true', 'always-false'],
  ifModifiedSince: ['standard', 'always', 'ignore', 'opaque'],
  ifRange: ['standard', 'weak-etag', 'date-le', 'date-exact', 'ignore', 'opaque'],
  non2xx: ['ignore-preconditions', 'evaluate-first'],
};

const DEFAULTS = {
  etag: 'strong',
  lastModified: 'weak',
  ifMatch: 'strong',
  ifUnmodifiedSince: 'standard',
  ifNoneMatch: 'weak',
  ifNoneMatchStar: 'exists',
  ifModifiedSince: 'standard',
  ifRange: 'standard',
  non2xx: 'ignore-preconditions',
};

const METHOD_TOKEN = /^[A-Z][A-Z0-9-]*$/;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function pickEnum(value, name, fallback) {
  if (value === undefined) return fallback;
  const allowed = ENUMS[name];
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new PolicyError(`${name} 必须是 ${allowed.join(' / ')} 之一（收到 ${JSON.stringify(value)}）`);
  }
  return value;
}

export function validatePolicy(raw) {
  if (!isPlainObject(raw)) throw new PolicyError('策略必须是 JSON 对象');
  for (const k of Object.keys(raw)) {
    if (!TOP_KEYS.includes(k)) throw new PolicyError(`策略里不认识的字段：${k}`);
  }
  if (raw.schema !== SCHEMA) {
    throw new PolicyError(`schema 必须是 "${SCHEMA}"（收到 ${JSON.stringify(raw.schema)}）`);
  }
  const name = raw.name === undefined ? 'unnamed' : raw.name;
  if (typeof name !== 'string' || name.length === 0) throw new PolicyError('name 必须是非空字符串');

  const validatorsRaw = raw.validators === undefined ? {} : raw.validators;
  if (!isPlainObject(validatorsRaw)) throw new PolicyError('validators 必须是对象');
  for (const k of Object.keys(validatorsRaw)) {
    if (!VALIDATOR_KEYS.includes(k)) throw new PolicyError(`validators 里不认识的字段：${k}`);
  }
  const validators = {
    etag: pickEnum(validatorsRaw.etag, 'etag', DEFAULTS.etag),
    lastModified: pickEnum(validatorsRaw.lastModified, 'lastModified', DEFAULTS.lastModified),
  };

  const order = raw.order === undefined ? [...RFC_ORDER] : raw.order;
  if (!Array.isArray(order)) throw new PolicyError('order 必须是数组（五个步骤名的一个排列）');
  if (order.length !== STEP_NAMES.length) {
    throw new PolicyError(`order 必须恰好列出 ${STEP_NAMES.length} 个步骤（${STEP_NAMES.join('、')}），收到 ${order.length} 个`);
  }
  const seen = new Set();
  for (const s of order) {
    if (typeof s !== 'string' || !STEP_NAMES.includes(s)) {
      throw new PolicyError(`order 里有不认识的步骤：${JSON.stringify(s)}（可用：${STEP_NAMES.join('、')}）`);
    }
    if (seen.has(s)) throw new PolicyError(`order 里步骤 ${s} 出现了两次`);
    seen.add(s);
  }
  for (const s of STEP_NAMES) {
    if (!seen.has(s)) throw new PolicyError(`order 里缺少步骤 ${s}`);
  }

  const ignoreRaw = raw.ignoreMethods === undefined ? [...RFC_IGNORE_METHODS] : raw.ignoreMethods;
  if (!Array.isArray(ignoreRaw)) throw new PolicyError('ignoreMethods 必须是方法名数组');
  const ignoreMethods = [];
  for (const m of ignoreRaw) {
    if (typeof m !== 'string') throw new PolicyError(`ignoreMethods 的条目必须是字符串（收到 ${JSON.stringify(m)}）`);
    const up = m.toUpperCase();
    if (!METHOD_TOKEN.test(up)) throw new PolicyError(`ignoreMethods 的条目不是合法方法名：${JSON.stringify(m)}`);
    if (ignoreMethods.includes(up)) throw new PolicyError(`ignoreMethods 里 ${up} 出现了两次`);
    ignoreMethods.push(up);
  }

  return {
    schema: SCHEMA,
    name,
    validators,
    ifMatch: pickEnum(raw.ifMatch, 'ifMatch', DEFAULTS.ifMatch),
    ifUnmodifiedSince: pickEnum(raw.ifUnmodifiedSince, 'ifUnmodifiedSince', DEFAULTS.ifUnmodifiedSince),
    ifNoneMatch: pickEnum(raw.ifNoneMatch, 'ifNoneMatch', DEFAULTS.ifNoneMatch),
    ifNoneMatchStar: pickEnum(raw.ifNoneMatchStar, 'ifNoneMatchStar', DEFAULTS.ifNoneMatchStar),
    ifModifiedSince: pickEnum(raw.ifModifiedSince, 'ifModifiedSince', DEFAULTS.ifModifiedSince),
    ifRange: pickEnum(raw.ifRange, 'ifRange', DEFAULTS.ifRange),
    order: [...order],
    non2xx: pickEnum(raw.non2xx, 'non2xx', DEFAULTS.non2xx),
    ignoreMethods,
  };
}

// 哪些步骤被声明为 opaque（求值行为未声明）—— 顺序固定，供 CP150 与证明义务使用。
export function opaqueSteps(policy) {
  const out = [];
  for (const step of STEP_NAMES) {
    if (policy[step] === 'opaque') out.push(step);
  }
  return out;
}
