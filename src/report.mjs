// L5：渲染 —— 只做排版，不做判定。屏幕上出现的每个结论都必须来自 audit 的结果。
//
// 三条纪律（与家族其它项目一致）：
//   · 机器可读的字符串（策略名、请求头值可能有控制字符）不能原样印到屏幕上：走 show() / screenText()。
//   · 退出码行由 CLI 层用 withExit() 统一追加到最后一行（铁律 128）—— 渲染函数只把「结论」写在倒数第二行。
//   · --json 输出不追加退出码行：退出码在 JSON 的 exitCode 字段里。
import { VERSION } from './version.mjs';
import { RULES, LAYERS, LAYER_LABELS } from './rules.mjs';
import { VERDICT_LABELS } from './verdict.mjs';

const PAD = (s, n) => String(s).padEnd(n, ' ');

// 控制字符 → 可见转义（只影响屏幕，不影响 JSON 里的原始值）。
export function screenText(s) {
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c === 0x0D) out += '\\r';
    else if (c === 0x0A) out += '\\n';
    else if (c === 0x09) out += '\\t';
    else if (c < 0x20 || c === 0x7F || (c >= 0x80 && c <= 0x9F)) out += `\\u${c.toString(16).toUpperCase().padStart(4, '0')}`;
    else out += s[i];
  }
  return out;
}

// 屏幕上的字符串字面量：JSON 转义后再转义 C1 控制字符。
export function show(s) {
  return screenText(JSON.stringify(String(s)));
}

// 由 CLI 统一追加退出码行：保证「最后一行永远是 退出码 N」，且与真实退出码同源。
export function withExit(text, exitCode) {
  const body = text.endsWith('\n') ? text : `${text}\n`;
  return `${body}退出码 ${exitCode}\n`;
}

function findingLines(findings, indent) {
  if (findings.length === 0) return [`${indent}发现（0）：无`];
  const lines = [`${indent}发现（${findings.length}）：`];
  for (const f of findings) {
    lines.push(`${indent}  [${PAD(f.severity, 8)}] ${f.code}  ${PAD(f.title, 34)}  ${screenText(f.message)}`);
  }
  return lines;
}

export function renderAudit(result, opts = {}) {
  if (opts.quiet) return `${result.verdict}\n`;
  const c = result.counts;
  const lines = [
    `condproof ${VERSION} · HTTP 条件请求前置条件策略审计（RFC 9110 §13）`,
    `策略 ${screenText(result.name)} · 验证器 ETag=${result.policy.validators.etag} Last-Modified=${result.policy.validators.lastModified} · 方法豁免 ${result.policy.ignoreMethods.length ? result.policy.ignoreMethods.join('、') : '（空）'}`,
    `结构证明 ${result.proof.status}（${result.proof.obligations.length} 条义务）：`,
  ];
  for (const o of result.proof.obligations) {
    lines.push(`  [${PAD(o.status, 8)}] ${PAD(o.id, 16)} ${screenText(o.claim)} —— ${screenText(o.detail)}`);
  }
  lines.push(...findingLines(result.findings, ''));
  lines.push(`见证 ${c.witnesses} 条（lost-update ${c.byKind['lost-update']} · divergence ${c.byKind.divergence} · unusable ${c.byKind.unusable}）· 严重度 critical ${c.bySeverity.critical} / error ${c.bySeverity.error} / warning ${c.bySeverity.warning} / unproven ${c.bySeverity.unproven}`);
  lines.push('');
  lines.push(`结论 ${result.verdict} —— ${VERDICT_LABELS[result.verdict]}`);
  return `${lines.join('\n')}\n`;
}

export function renderCheckRequest(info) {
  const r = info.request;
  const hdrs = Object.entries(r.headers).map(([k, v]) => `${k}: ${screenText(v)}`).join('、') || '（无）';
  const lines = [
    `condproof ${VERSION} · 单个请求的判定对照`,
    `策略 ${screenText(info.policy)}`,
    `请求 ${r.method} · 请求头 ${hdrs} · 当前表示 exists=${r.representation.exists} etag=${r.representation.etag === null ? '（无）' : screenText(r.representation.etag)} last-modified=${r.representation.lastModified === null ? '（无）' : screenText(r.representation.lastModified)} · 无条件响应 ${r.unconditionalStatus}`,
    `策略判定 ${info.policyResult.outcome} ${info.policyResult.status === null ? '（无状态码）' : info.policyResult.status}（${info.policyResult.steps.length} 步）：`,
  ];
  for (const s of info.policyResult.steps) {
    const why = s.reason ? `（${s.reason}）` : '';
    const oc = s.outcome === null || s.outcome === undefined ? '' : ` → ${s.outcome}`;
    lines.push(`  [${PAD(s.action, 9)}] ${s.step}${oc}${why}`);
  }
  lines.push(`RFC 9110 §13 参考 ${info.referenceResult.outcome} ${info.referenceResult.status} · ignored：${info.referenceResult.ignored.length ? info.referenceResult.ignored.join('、') : '（无）'}`);
  const tag = info.code ? `${info.decision}（${info.code}）` : info.decision;
  lines.push(`结论 ${tag} —— ${screenText(info.message)}`);
  return `${lines.join('\n')}\n`;
}

export function renderRules() {
  const lines = [`condproof ${VERSION} · 规则表（${RULES.length} 条 / ${LAYERS.length} 层）`];
  for (const layer of LAYERS) {
    lines.push('');
    lines.push(`[${layer}] ${LAYER_LABELS[layer]}`);
    for (const r of RULES.filter((x) => x.layer === layer)) {
      lines.push(`  ${r.code}  ${PAD(r.severity, 8)}  ${PAD(r.title, 34)}  ${r.summary}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

export function toJson(result) {
  return `${JSON.stringify({ version: VERSION, ...result }, null, 2)}\n`;
}
