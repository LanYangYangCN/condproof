// 纯叶子模块：规则表 + 发现构造函数。零内部 import。

export const LAYERS = ['validator', 'guard', 'compare', 'order', 'range', 'meta'];

export const LAYER_LABELS = {
  validator: '验证器层 —— 策略签发什么验证器（ETag / Last-Modified 的强度与可用性）',
  guard: '守卫层 —— 每条条件写路径是否挡住陈旧写（lost-update 见证）',
  compare: '比较层 —— 比较强度与通配符 * 的语义（RFC 9110 §8.8.3.2 / §13.1）',
  order: '顺序层 —— 求值顺序、方法豁免、非 2xx 短路（RFC 9110 §13.2）',
  range: '范围层 —— If-Range 的强比较与精确日期（RFC 9110 §13.1.5）',
  meta: '元层 —— 模型外行为或两层证据矛盾时弃权',
};

export const SEVERITIES = ['critical', 'error', 'warning', 'unproven'];

// witness: 'fixture' = 必须被夹具矩阵真实触发；'mutation' = 防御性分支，只在变异 / 注入测试里触发。
export const RULES = [
  { code: 'CP101', layer: 'validator', severity: 'critical', title: 'validator-none', summary: '既不签发 ETag 也不签发 Last-Modified：客户端构造不出条件写，只能无条件覆盖', witness: 'fixture' },
  { code: 'CP102', layer: 'validator', severity: 'warning', title: 'weak-etag-if-match-unusable', summary: '签发的弱 ETag 过不了 If-Match 强比较：If-Match 条件写恒 412（fail closed，不可用）', witness: 'fixture' },

  { code: 'CP110', layer: 'guard', severity: 'critical', title: 'lost-update-if-unmodified-since', summary: 'Last-Modified 是弱验证器：同一秒内两次写共享日期，If-Unmodified-Since 放行第二次写', witness: 'fixture' },
  { code: 'CP111', layer: 'guard', severity: 'critical', title: 'lost-update-if-match-ignored', summary: 'ifMatch 声明为 ignore：带 If-Match 的写被直接执行（RFC 要求不匹配时 412）', witness: 'fixture' },
  { code: 'CP112', layer: 'guard', severity: 'critical', title: 'lost-update-if-none-match-ignored', summary: 'ifNoneMatch 声明为 ignore：If-None-Match: * 的并发创建被直接执行', witness: 'fixture' },
  { code: 'CP113', layer: 'guard', severity: 'critical', title: 'lost-update-if-none-match-star', summary: 'If-None-Match: * 被当成永不匹配（always-true）：已存在资源上的条件创建被执行', witness: 'fixture' },
  { code: 'CP114', layer: 'guard', severity: 'critical', title: 'lost-update-if-unmodified-ignored', summary: 'ifUnmodifiedSince 声明为 ignore：带过期日期的 If-Unmodified-Since 写被执行', witness: 'fixture' },
  { code: 'CP115', layer: 'guard', severity: 'critical', title: 'lost-update-method-ignored', summary: '状态变更方法被列进 ignoreMethods：该方法上的前置条件全部不求值', witness: 'fixture' },

  { code: 'CP116', layer: 'compare', severity: 'error', title: 'if-none-match-ignored', summary: 'ifNoneMatch 声明为 ignore：带 If-None-Match 的 GET 未被判 304', witness: 'fixture' },
  { code: 'CP120', layer: 'compare', severity: 'error', title: 'if-match-weak-compare', summary: 'If-Match 用弱比较：If-Match: W/"v1" 对当前 "v1" 被放行（RFC 要求强比较 → 412）', witness: 'fixture' },
  { code: 'CP121', layer: 'compare', severity: 'critical', title: 'lost-update-if-match-weak-compare', summary: '弱 ETag + If-Match 弱比较：语义等价的并发修改保持同一 opaque-tag，条件写被放行', witness: 'fixture' },
  { code: 'CP122', layer: 'compare', severity: 'critical', title: 'if-none-match-strong-compare', summary: 'If-None-Match 用强比较：请求里的弱标签对当前标签不匹配，条件写被执行（RFC 要求弱比较 → 412）', witness: 'fixture' },
  { code: 'CP123', layer: 'compare', severity: 'error', title: 'if-none-match-star-always-false', summary: 'If-None-Match: * 恒匹配（always-false）：对不存在资源的条件创建被判 412（RFC 201）', witness: 'fixture' },

  { code: 'CP130', layer: 'order', severity: 'error', title: 'order-deviation', summary: 'order 与 RFC 9110 §13.2.2 的步骤顺序不一致：具体请求上策略与参考判定分歧', witness: 'fixture' },
  { code: 'CP131', layer: 'order', severity: 'error', title: 'non2xx-evaluated-first', summary: 'non2xx 声明为 evaluate-first：本应 404 的请求被前置条件改判 412（RFC §13.2.1 必须忽略）', witness: 'fixture' },
  { code: 'CP132', layer: 'order', severity: 'error', title: 'method-not-ignored', summary: 'ignoreMethods 漏掉 CONNECT / OPTIONS / TRACE 之一：该方法的请求被前置条件改判', witness: 'fixture' },
  { code: 'CP133', layer: 'order', severity: 'error', title: 'if-modified-since-always', summary: 'ifModifiedSince 声明为 always：有 If-None-Match 时仍求值 If-Modified-Since（RFC 必须忽略）', witness: 'fixture' },
  { code: 'CP134', layer: 'order', severity: 'error', title: 'if-unmodified-since-always', summary: 'ifUnmodifiedSince 声明为 always：有 If-Match 时仍求值 If-Unmodified-Since（RFC 必须忽略）', witness: 'fixture' },
  { code: 'CP135', layer: 'order', severity: 'error', title: 'if-modified-since-ignored', summary: 'ifModifiedSince 声明为 ignore：带 If-Modified-Since 的 GET 未被判 304', witness: 'fixture' },

  { code: 'CP140', layer: 'range', severity: 'error', title: 'if-range-weak-etag', summary: 'If-Range 用弱比较：If-Range: W/"v1" 对当前标签应用 Range 回 206（RFC 强比较 → 忽略 Range 回 200）', witness: 'fixture' },
  { code: 'CP141', layer: 'range', severity: 'error', title: 'if-range-date-le', summary: 'If-Range 的日期用 <= 比较而非精确相等：日期晚于 Last-Modified 仍应用 Range 回 206（RFC → 200）', witness: 'fixture' },
  { code: 'CP142', layer: 'range', severity: 'error', title: 'if-range-ignored', summary: 'If-Range 声明为 ignore：Range 无条件应用，陈旧的 If-Range 仍回 206（RFC → 200）', witness: 'fixture' },
  { code: 'CP143', layer: 'range', severity: 'error', title: 'if-range-date-not-strong', summary: 'ifRange 为 date-exact 但 Last-Modified 是弱验证器：If-Range 日期被当成强验证器，回 206（RFC → 200）', witness: 'fixture' },

  { code: 'CP150', layer: 'meta', severity: 'unproven', title: 'unmodeled-behavior', summary: '策略把某步标为 opaque：该步求值行为未声明，无法判定（弃权）', witness: 'fixture' },
  { code: 'CP151', layer: 'meta', severity: 'unproven', title: 'proof-witness-contradiction', summary: '结构证明与见证搜索互相矛盾，或未决义务没有说明原因', witness: 'mutation' },
];

export const RULES_BY_CODE = new Map(RULES.map((r) => [r.code, r]));
export const RULE_ORDER = new Map(RULES.map((r, i) => [r.code, i]));

export function finding(code, subject, message, witness = null) {
  const rule = RULES_BY_CODE.get(code);
  if (!rule) throw new Error(`未登记的规则码：${code}`);
  return {
    code,
    layer: rule.layer,
    severity: rule.severity,
    title: rule.title,
    subject,
    message,
    ...(witness ? { witness } : {}),
  };
}
