// L2：结构证明 —— 不生成任何具体请求、不 import 求值器（evaluate / reference）与见证搜索（witness）。
//
// 它只从策略 dial 推导一件事：每一条「客户端可能拿到的更新守卫」是否必然挡住陈旧写。
// 输出 { status: 'sound' | 'unsound' | 'unproven', obligations[] }，每条义务带 status 与一句理由。
// 与 witness.mjs（具体见证）是两条独立证据；audit.crossCheck 要求两层同向，否则 CP151 弃权。
import { STEP_NAMES, WRITE_METHODS } from './policy.mjs';

export function provePolicy(policy) {
  const obligations = [];
  const add = (id, claim, status, detail) => obligations.push({ id, claim, status, detail });
  const v = policy.validators;
  const ignoredWrites = WRITE_METHODS.filter((m) => policy.ignoreMethods.includes(m));

  for (const step of STEP_NAMES) {
    if (policy[step] === 'opaque') {
      add(`OPAQUE-${step}`, `${step} 的求值行为已声明`, 'unproven', `策略把 ${step} 标为 opaque：该步的求值行为未声明，无法证明`);
    }
  }

  // ── G-IF-MATCH ────────────────────────────────────────────────
  let ifMatch;
  if (policy.ifMatch === 'ignore') {
    ifMatch = 'unsound';
    add('G-IF-MATCH', 'If-Match 路径：带陈旧 ETag 的写被挡住', ifMatch, 'ifMatch 声明为 ignore：带 If-Match 的写不会被拦截');
  } else if (policy.ifMatch === 'opaque') {
    ifMatch = 'unproven';
    add('G-IF-MATCH', 'If-Match 路径：带陈旧 ETag 的写被挡住', ifMatch, 'ifMatch 标为 opaque：该步行为未声明');
  } else if (policy.ifMatch === 'weak' && v.etag === 'weak') {
    ifMatch = 'unsound';
    add('G-IF-MATCH', 'If-Match 路径：带陈旧 ETag 的写被挡住', ifMatch, '弱比较 + 弱 ETag：并发修改可以保持同一 opaque-tag，弱比较仍然相等');
  } else if (policy.ifMatch === 'weak') {
    ifMatch = 'sound';
    add('G-IF-MATCH', 'If-Match 路径：带陈旧 ETag 的写被挡住', ifMatch, '弱比较，但策略不签发弱 ETag：陈旧标签与当前标签的 opaque-tag 不同，弱比较也不相等');
  } else {
    ifMatch = 'sound';
    add('G-IF-MATCH', 'If-Match 路径：带陈旧 ETag 的写被挡住', ifMatch, '强比较：陈旧标签不匹配 → 412（若签发的是弱 ETag，If-Match 恒失败，见 CP102）');
  }

  // ── G-IUS ─────────────────────────────────────────────────────
  let ius;
  if (v.lastModified === 'none') {
    ius = 'na';
    add('G-IUS', 'If-Unmodified-Since 路径：带过期日期的写被挡住', ius, '策略不签发 Last-Modified：客户端构造不出有意义的 If-Unmodified-Since');
  } else if (policy.ifUnmodifiedSince === 'ignore') {
    ius = 'unsound';
    add('G-IUS', 'If-Unmodified-Since 路径：带过期日期的写被挡住', ius, 'ifUnmodifiedSince 声明为 ignore：带过期日期的写不会被拦截');
  } else if (policy.ifUnmodifiedSince === 'opaque') {
    ius = 'unproven';
    add('G-IUS', 'If-Unmodified-Since 路径：带过期日期的写被挡住', ius, 'ifUnmodifiedSince 标为 opaque：该步行为未声明');
  } else if (v.lastModified === 'weak') {
    ius = 'unsound';
    add('G-IUS', 'If-Unmodified-Since 路径：带过期日期的写被挡住', ius, 'Last-Modified 是弱验证器（1 秒粒度）：同一秒内的两次修改共享同一日期，比较仍为真');
  } else {
    ius = 'sound';
    add('G-IUS', 'If-Unmodified-Since 路径：带过期日期的写被挡住', ius, 'Last-Modified 声明为强验证器：并发修改后日期必然更大 → 比较为假 → 412');
  }

  // ── G-INM-STAR ────────────────────────────────────────────────
  if (policy.ifNoneMatch === 'ignore') {
    add('G-INM-STAR', 'If-None-Match: * 路径：并发创建只有一个成功', 'unsound', 'ifNoneMatch 声明为 ignore：If-None-Match: * 的并发创建被直接执行');
  } else if (policy.ifNoneMatch === 'opaque') {
    add('G-INM-STAR', 'If-None-Match: * 路径：并发创建只有一个成功', 'unproven', 'ifNoneMatch 标为 opaque：该步行为未声明');
  } else if (policy.ifNoneMatchStar === 'always-true') {
    add('G-INM-STAR', 'If-None-Match: * 路径：并发创建只有一个成功', 'unsound', 'ifNoneMatchStar 为 always-true：* 被当成永不匹配，已存在资源上的条件创建被放行');
  } else if (policy.ifNoneMatchStar === 'always-false') {
    add('G-INM-STAR', 'If-None-Match: * 路径：并发创建只有一个成功', 'sound', '* 恒匹配：并发创建只有一个成功（过度拦截，一致性缺陷见 CP123）');
  } else {
    add('G-INM-STAR', 'If-None-Match: * 路径：并发创建只有一个成功', 'sound', '* 在存在当前表示时为假 → 412：并发创建只有一个成功');
  }

  // ── G-INM-TAG ─────────────────────────────────────────────────
  if (v.etag === 'none') {
    add('G-INM-TAG', 'If-None-Match: <tag> 路径：带当前标签的写被挡住', 'na', '策略不签发 ETag：客户端构造不出带标签的 If-None-Match');
  } else if (policy.ifNoneMatch === 'ignore') {
    add('G-INM-TAG', 'If-None-Match: <tag> 路径：带当前标签的写被挡住', 'unsound', 'ifNoneMatch 声明为 ignore：带当前标签的写不会被拦截');
  } else if (policy.ifNoneMatch === 'opaque') {
    add('G-INM-TAG', 'If-None-Match: <tag> 路径：带当前标签的写被挡住', 'unproven', 'ifNoneMatch 标为 opaque：该步行为未声明');
  } else if (policy.ifNoneMatch === 'strong') {
    add('G-INM-TAG', 'If-None-Match: <tag> 路径：带当前标签的写被挡住', 'unsound', '强比较：请求里的弱标签（或弱当前标签）不匹配 → 条件写被放行');
  } else {
    add('G-INM-TAG', 'If-None-Match: <tag> 路径：带当前标签的写被挡住', 'sound', '弱比较：同一 opaque-tag（无论强弱）都匹配 → 412');
  }

  // ── G-METHODS ─────────────────────────────────────────────────
  if (ignoredWrites.length > 0) {
    add('G-METHODS', '所有状态变更方法都求值前置条件', 'unsound', `ignoreMethods 含 ${ignoredWrites.join('、')}：这些方法上的前置条件全部不求值`);
  } else {
    add('G-METHODS', '所有状态变更方法都求值前置条件', 'sound', 'PUT / PATCH / DELETE / POST 均不在 ignoreMethods 里');
  }

  // ── G-SOME-GUARD ──────────────────────────────────────────────
  const usableIfMatch = v.etag !== 'none' ? ifMatch : 'na';
  const usableIus = v.lastModified !== 'none' ? ius : 'na';
  const usable = [usableIfMatch, usableIus];
  if (usable.includes('sound')) {
    const which = [];
    if (usableIfMatch === 'sound') which.push('If-Match');
    if (usableIus === 'sound') which.push('If-Unmodified-Since');
    add('G-SOME-GUARD', '至少存在一条客户端可用的更新守卫（If-Match 或 If-Unmodified-Since）', 'sound', `可用且能挡住陈旧写的守卫：${which.join('、')}`);
  } else if (usable.includes('unproven')) {
    add('G-SOME-GUARD', '至少存在一条客户端可用的更新守卫（If-Match 或 If-Unmodified-Since）', 'unproven', '唯一可能可用的守卫被标为 opaque：是否挡得住未声明');
  } else if (usableIfMatch === 'na' && usableIus === 'na') {
    add('G-SOME-GUARD', '至少存在一条客户端可用的更新守卫（If-Match 或 If-Unmodified-Since）', 'unsound', '策略不签发任何可用于更新的验证器：客户端只能无条件写');
  } else {
    add('G-SOME-GUARD', '至少存在一条客户端可用的更新守卫（If-Match 或 If-Unmodified-Since）', 'unsound', '客户端可用的更新守卫都挡不住陈旧写');
  }

  let status = 'sound';
  if (obligations.some((o) => o.status === 'unsound')) status = 'unsound';
  else if (obligations.some((o) => o.status === 'unproven')) status = 'unproven';
  return { status, obligations };
}
