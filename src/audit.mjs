// L4：审计编排 —— 策略校验 → 结构证明 + 见证搜索 → 两层证据交叉核对 → 三值结论。
//
// 两条独立证据：
//   proof.mjs   只看策略 dial，推导「更新守卫是否必然挡住陈旧写」（不生成请求、不调求值器）
//   witness.mjs 构造具体请求，同时问策略求值器与 RFC 参考求值器，只有真的放行 / 分歧才出见证
// 两层必须同向：proof 说 sound 却找到 lost-update 见证、proof 说 unsound 却拿不出守卫缺陷见证、
// 或 proof 说 unproven 却没有说明原因（CP150），都发 CP151 弃权。
//
// 注意：proof.status 只关于「更新守卫」（lost-update）；与 RFC 参考的分歧见证（divergence）
// 可以出现在 proof=sound 的策略里 —— 那是求值缺陷，不是两层证据矛盾。
import { validatePolicy, opaqueSteps } from './policy.mjs';
import { provePolicy } from './proof.mjs';
import { collectWitnesses, WITNESS_KINDS } from './witness.mjs';
import { RULES_BY_CODE, RULE_ORDER, finding } from './rules.mjs';
import { EXIT_CODES, exitCodeForVerdict, verdictFromFindings } from './verdict.mjs';
import { PolicyError } from './errors.mjs';
import { evaluatePolicy } from './evaluate.mjs';
import { evaluateReference, normalizeRequest } from './reference.mjs';

export { PolicyError };

// 守卫缺陷见证的规则码：这些码的见证说明「带条件的写 / 创建被放行」或「守卫不可用」，
// 与 proof 的 G-* 义务一一对应（CP102 是 fail-closed 的不可用，不算守卫缺陷）。
const GUARD_CODES = new Set(['CP101', 'CP110', 'CP111', 'CP112', 'CP113', 'CP114', 'CP115', 'CP121', 'CP122']);

// 不抛异常的校验入口：返回 { ok, errors }。
export function checkPolicy(raw) {
  try {
    validatePolicy(raw);
    return { ok: true, errors: [] };
  } catch (e) {
    if (e instanceof PolicyError) return { ok: false, errors: [e.message] };
    throw e;
  }
}

// 两层证据必须同向。findings 是见证发现（含 CP150）；返回需要追加的 CP151 发现（0 或 1 条）。
export function crossCheck(proof, findings, subject) {
  const lostUpdate = findings.some((f) => f.witness?.kind === 'lost-update');
  const guardWitness = findings.some((f) => GUARD_CODES.has(f.code));
  if (proof.status === 'sound' && lostUpdate) {
    return [finding('CP151', subject, '结构证明给出 sound，但见证搜索找到了丢失更新见证；两层证据矛盾，弃权', { kind: 'proof-contradiction', source: 'proof:witness-mismatch' })];
  }
  if (proof.status === 'unsound' && !guardWitness) {
    return [finding('CP151', subject, '结构证明给出 unsound，但见证搜索没有构造出守卫缺陷见证；证明义务未被满足', { kind: 'proof-contradiction', source: 'proof:missing-witness' })];
  }
  if (proof.status === 'unproven' && !findings.some((f) => f.code === 'CP150' || f.code === 'CP151')) {
    return [finding('CP151', subject, '结构证明未能闭环，且没有给出具体原因；弃权', { kind: 'proof-contradiction', source: 'proof:no-reason' })];
  }
  return [];
}

function sortFindings(list) {
  return [...list].sort((a, b) => {
    const ra = RULE_ORDER.get(a.code) ?? 999;
    const rb = RULE_ORDER.get(b.code) ?? 999;
    if (ra !== rb) return ra - rb;
    const ka = `${a.witness?.kind ?? ''}|${a.witness?.step ?? a.witness?.source ?? ''}`;
    const kb = `${b.witness?.kind ?? ''}|${b.witness?.step ?? b.witness?.source ?? ''}`;
    if (ka !== kb) return ka < kb ? -1 : 1;
    return a.message < b.message ? -1 : a.message > b.message ? 1 : 0;
  });
}

function summarizePolicy(policy) {
  return {
    validators: { ...policy.validators },
    ifMatch: policy.ifMatch,
    ifUnmodifiedSince: policy.ifUnmodifiedSince,
    ifNoneMatch: policy.ifNoneMatch,
    ifNoneMatchStar: policy.ifNoneMatchStar,
    ifModifiedSince: policy.ifModifiedSince,
    ifRange: policy.ifRange,
    order: [...policy.order],
    non2xx: policy.non2xx,
    ignoreMethods: [...policy.ignoreMethods],
    opaqueSteps: opaqueSteps(policy),
  };
}

function countFindings(findings) {
  const bySeverity = {};
  for (const s of ['critical', 'error', 'warning', 'unproven']) {
    bySeverity[s] = findings.filter((f) => f.severity === s).length;
  }
  const byKind = {};
  for (const k of WITNESS_KINDS) byKind[k] = findings.filter((f) => f.witness?.kind === k).length;
  return {
    findings: findings.length,
    witnesses: WITNESS_KINDS.reduce((n, k) => n + byKind[k], 0),
    bySeverity,
    byKind,
  };
}

export function auditPolicy(raw, options = {}) {
  const policy = validatePolicy(raw);
  const prove = options.prove ?? provePolicy;
  const proof = prove(policy);
  const witnesses = collectWitnesses(policy);

  const merged = [];
  const seen = new Set();
  const push = (f) => {
    const key = `${f.code}|${f.subject}|${f.witness?.kind ?? ''}|${f.witness?.step ?? f.witness?.source ?? ''}|${f.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(f);
  };
  for (const w of witnesses) push(finding(w.code, policy.name, w.message, w.witness));
  for (const step of opaqueSteps(policy)) {
    push(finding('CP150', policy.name, `策略把 ${step} 标为 opaque：该步的求值行为未声明，无法判定（弃权）`, { kind: 'unmodeled', step }));
  }
  for (const f of crossCheck(proof, merged, policy.name)) push(f);

  const findings = sortFindings(merged);
  const verdict = verdictFromFindings(findings);
  return {
    schema: policy.schema,
    name: policy.name,
    verdict,
    exitCode: exitCodeForVerdict(verdict),
    policy: summarizePolicy(policy),
    proof,
    findings,
    counts: countFindings(findings),
  };
}

// 单个请求的判定对照：同一请求分别问策略求值器与 RFC 参考求值器，给出 agree / diverge / unknown。
function sameHeaders(a, b) {
  const ka = Object.keys(a).map((k) => k.toLowerCase()).sort();
  const kb = Object.keys(b).map((k) => k.toLowerCase()).sort();
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i += 1) {
    if (ka[i] !== kb[i]) return false;
    const va = a[Object.keys(a).find((k) => k.toLowerCase() === ka[i])];
    const vb = b[Object.keys(b).find((k) => k.toLowerCase() === kb[i])];
    if (va !== vb) return false;
  }
  return true;
}

function divergenceCode(policy, method, headers, pol, ref) {
  for (const w of collectWitnesses(policy)) {
    if (w.witness.method !== method) continue;
    if (!sameHeaders(w.witness.headers, headers)) continue;
    if (w.witness.policy.status !== pol.status || w.witness.reference.status !== ref.status) continue;
    return w.code;
  }
  return 'CP130';
}

export function checkRequest(rawPolicy, rawRequest) {
  const policy = validatePolicy(rawPolicy);
  let request;
  try {
    request = normalizeRequest(rawRequest);
  } catch (e) {
    throw new PolicyError(`请求不合法：${e.message}`);
  }
  const input = {
    method: request.method,
    headers: request.headers,
    representation: request.representation,
    unconditionalStatus: request.unconditionalStatus,
    lastModifiedStrong: policy.validators.lastModified === 'strong',
    now: request.now,
  };
  const pol = evaluatePolicy(policy, input);
  const ref = evaluateReference(input);
  const agrees = pol.outcome === ref.outcome && pol.status === ref.status;

  let decision = 'agree';
  let exitCode = EXIT_CODES.SOUND;
  let code = null;
  let message = `策略判定与 RFC 9110 §13 参考一致：${pol.outcome} ${pol.status}`;
  if (pol.outcome === 'unknown') {
    const step = pol.steps.find((s) => s.action === 'opaque')?.step ?? '(unknown)';
    decision = 'unknown';
    exitCode = EXIT_CODES.UNPROVEN;
    code = 'CP150';
    message = `策略把 ${step} 标为 opaque：该步的求值行为未声明，判定不可得（弃权）`;
  } else if (!agrees) {
    decision = 'diverge';
    exitCode = EXIT_CODES.FLAWED;
    code = divergenceCode(policy, request.method, request.headers, pol, ref);
    const title = RULES_BY_CODE.get(code)?.title ?? 'divergence';
    message = `策略判为 ${pol.outcome} ${pol.status}，RFC 参考为 ${ref.outcome} ${ref.status}（${code} ${title}）`;
  }

  return {
    policy: policy.name,
    request: {
      method: request.method,
      headers: { ...request.headers },
      representation: { ...request.representation },
      unconditionalStatus: request.unconditionalStatus,
    },
    decision,
    code,
    exitCode,
    agrees,
    message,
    policyResult: { outcome: pol.outcome, status: pol.status, rangeApplied: pol.rangeApplied, steps: pol.steps },
    referenceResult: { outcome: ref.outcome, status: ref.status, rangeApplied: ref.rangeApplied, ignored: ref.ignored },
  };
}
