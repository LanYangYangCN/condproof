// L2：策略求值器 —— 「这份被声明的策略实际会给出什么判定」。
//
// 它跟 reference.mjs 是两份独立实现：reference 按 RFC 的六步走、不读策略；
// 本模块只按策略 dial 走（order / 比较强度 / 通配语义 / 方法豁免 / 非 2xx 短路 / If-Range 模式），
// 包括策略自己的 bug。两者在「全部 dial 取标准值」时必须逐项一致（crosscheck 在生成网格上断言）。
//
// 返回 { outcome, status, rangeApplied, steps }：
//   outcome ∈ 'perform' | 'not-modified' | 'precondition-failed' | 'unknown'
//   'unknown' 表示走到了一个 opaque 步骤：行为未声明，判定不可得（exit 3 的来源）。
import { parseEntityTagList, strongMatch, weakMatch } from './etag.mjs';
import { parseHttpDate } from './httpdate.mjs';
import { normalizeRequest } from './reference.mjs';

function ifRangeHolds(policy, value, rep, now) {
  const isWeak = value.startsWith('W/');
  const isTag = isWeak || value.startsWith('"');
  if (isTag) {
    if (rep.etag === null) return false;
    if (policy.ifRange === 'weak-etag') return weakMatch(value, rep.etag);
    return strongMatch(value, rep.etag);
  }
  const d = parseHttpDate(value, now);
  if (!d.valid) return false;
  const lm = rep.lastModified !== null ? parseHttpDate(rep.lastModified, now) : { valid: false };
  if (!lm.valid) return false;
  if (policy.ifRange === 'date-le') return lm.seconds <= d.seconds;
  if (policy.ifRange === 'date-exact') return d.seconds === lm.seconds;
  // standard（以及 weak-etag 的日期分支）：日期必须是强验证器且精确相等
  return policy.validators.lastModified === 'strong' && d.seconds === lm.seconds;
}

export function evaluatePolicy(policy, input) {
  const req = normalizeRequest(input);
  const { method, headers, representation: rep, unconditionalStatus, now } = req;
  const has = (name) => Object.prototype.hasOwnProperty.call(headers, name);
  const steps = [];
  const finish = (outcome, status, rangeApplied = false) => ({ outcome, status, rangeApplied, steps });

  const methodIgnored = policy.ignoreMethods.includes(method);
  const non2xx = !(unconditionalStatus === 412 || (unconditionalStatus >= 200 && unconditionalStatus < 300));

  // §13.2.1 门：方法豁免永远生效；非 2xx 短路由 non2xx dial 决定。
  if (methodIgnored) {
    steps.push({ step: 'gate', action: 'skipped', outcome: null, reason: 'method-ignored' });
    return finish('perform', unconditionalStatus, false);
  }
  if (non2xx && policy.non2xx === 'ignore-preconditions') {
    steps.push({ step: 'gate', action: 'skipped', outcome: null, reason: 'non-2xx' });
    return finish('perform', unconditionalStatus, false);
  }

  for (const step of policy.order) {
    if (step === 'ifMatch') {
      if (!has('if-match')) { steps.push({ step, action: 'skipped', outcome: null, reason: 'absent' }); continue; }
      if (policy.ifMatch === 'ignore') { steps.push({ step, action: 'ignored', outcome: null, reason: 'policy' }); continue; }
      if (policy.ifMatch === 'opaque') { steps.push({ step, action: 'opaque', outcome: null }); return finish('unknown', null); }
      const list = parseEntityTagList(headers['if-match']);
      let cond = false;
      if (list.kind === 'star') cond = rep.exists;
      else if (list.tags.length > 0) {
        cond = rep.exists && rep.etag !== null
          && list.tags.some((t) => (policy.ifMatch === 'weak' ? weakMatch(t, rep.etag) : strongMatch(t, rep.etag)));
      }
      steps.push({ step, action: 'evaluated', outcome: cond });
      if (!cond) return finish('precondition-failed', 412);
      continue;
    }

    if (step === 'ifUnmodifiedSince') {
      if (!has('if-unmodified-since')) { steps.push({ step, action: 'skipped', outcome: null, reason: 'absent' }); continue; }
      if (policy.ifUnmodifiedSince === 'ignore') { steps.push({ step, action: 'ignored', outcome: null, reason: 'policy' }); continue; }
      if (policy.ifUnmodifiedSince === 'opaque') { steps.push({ step, action: 'opaque', outcome: null }); return finish('unknown', null); }
      if (policy.ifUnmodifiedSince === 'standard' && has('if-match')) {
        steps.push({ step, action: 'ignored', outcome: null, reason: 'if-match-present' });
        continue;
      }
      const d = parseHttpDate(headers['if-unmodified-since'], now);
      const lm = rep.lastModified !== null ? parseHttpDate(rep.lastModified, now) : { valid: false };
      if (!d.valid || !lm.valid) { steps.push({ step, action: 'ignored', outcome: null, reason: 'invalid-or-no-date' }); continue; }
      const cond = lm.seconds <= d.seconds;
      steps.push({ step, action: 'evaluated', outcome: cond });
      if (!cond) return finish('precondition-failed', 412);
      continue;
    }

    if (step === 'ifNoneMatch') {
      if (!has('if-none-match')) { steps.push({ step, action: 'skipped', outcome: null, reason: 'absent' }); continue; }
      if (policy.ifNoneMatch === 'ignore') { steps.push({ step, action: 'ignored', outcome: null, reason: 'policy' }); continue; }
      if (policy.ifNoneMatch === 'opaque') { steps.push({ step, action: 'opaque', outcome: null }); return finish('unknown', null); }
      const list = parseEntityTagList(headers['if-none-match']);
      let cond = true;
      if (list.kind === 'star') {
        if (policy.ifNoneMatchStar === 'always-true') cond = true;
        else if (policy.ifNoneMatchStar === 'always-false') cond = false;
        else cond = !rep.exists;
      } else if (list.tags.length > 0) {
        const match = rep.exists && rep.etag !== null
          && list.tags.some((t) => (policy.ifNoneMatch === 'strong' ? strongMatch(t, rep.etag) : weakMatch(t, rep.etag)));
        cond = !match;
      }
      steps.push({ step, action: 'evaluated', outcome: cond });
      if (!cond) return (method === 'GET' || method === 'HEAD') ? finish('not-modified', 304) : finish('precondition-failed', 412);
      continue;
    }

    if (step === 'ifModifiedSince') {
      if (!has('if-modified-since')) { steps.push({ step, action: 'skipped', outcome: null, reason: 'absent' }); continue; }
      if (policy.ifModifiedSince === 'ignore') { steps.push({ step, action: 'ignored', outcome: null, reason: 'policy' }); continue; }
      if (policy.ifModifiedSince === 'opaque') { steps.push({ step, action: 'opaque', outcome: null }); return finish('unknown', null); }
      if (policy.ifModifiedSince === 'standard') {
        if (method !== 'GET' && method !== 'HEAD') {
          steps.push({ step, action: 'ignored', outcome: null, reason: 'method' });
          continue;
        }
        if (has('if-none-match')) {
          steps.push({ step, action: 'ignored', outcome: null, reason: 'if-none-match-present' });
          continue;
        }
      }
      const d = parseHttpDate(headers['if-modified-since'], now);
      const lm = rep.lastModified !== null ? parseHttpDate(rep.lastModified, now) : { valid: false };
      if (!d.valid || !lm.valid) { steps.push({ step, action: 'ignored', outcome: null, reason: 'invalid-or-no-date' }); continue; }
      const modified = lm.seconds > d.seconds;
      steps.push({ step, action: 'evaluated', outcome: modified });
      if (!modified) return (method === 'GET' || method === 'HEAD') ? finish('not-modified', 304) : finish('precondition-failed', 412);
      continue;
    }

    if (step === 'ifRange') {
      if (method !== 'GET' || !has('range') || !has('if-range')) {
        steps.push({ step, action: 'skipped', outcome: null, reason: 'not-applicable' });
        continue;
      }
      if (policy.ifRange === 'ignore') { steps.push({ step, action: 'ignored', outcome: null, reason: 'policy' }); continue; }
      if (policy.ifRange === 'opaque') { steps.push({ step, action: 'opaque', outcome: null }); return finish('unknown', null); }
      const cond = ifRangeHolds(policy, headers['if-range'], rep, now);
      steps.push({ step, action: 'evaluated', outcome: cond });
      if (cond) return finish('perform', 206, true);
      return finish('perform', 200, false);
    }
  }

  // 步骤 6：执行方法。GET + Range（If-Range 被忽略或没出现）→ 假定 Range 适用 → 206。
  if (method === 'GET' && has('range')) {
    steps.push({ step: 'perform', action: 'evaluated', outcome: true, reason: 'range' });
    return finish('perform', 206, true);
  }
  steps.push({ step: 'perform', action: 'evaluated', outcome: true, reason: 'unconditional' });
  return finish('perform', unconditionalStatus, false);
}
