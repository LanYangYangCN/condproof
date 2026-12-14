// 公开入口：只导出稳定 API。导出数量由 scripts/check-rules-sync.mjs 对账。
export { VERSION } from './version.mjs';
export { UsageError, PolicyError } from './errors.mjs';
export { RULES, RULES_BY_CODE, RULE_ORDER, LAYERS, LAYER_LABELS, SEVERITIES, finding } from './rules.mjs';
export {
  VERDICTS, EXIT_CODES, VERDICT_LABELS, effectOfSeverity, verdictFromFindings, exitCodeForVerdict, combineProofStatuses,
} from './verdict.mjs';
export {
  parseEntityTag, parseEntityTagList, isWeakTag, opaqueTag, strongMatch, weakMatch,
} from './etag.mjs';
export { REFERENCE_NOW, parseHttpDate, formatHttpDate } from './httpdate.mjs';
export {
  SCHEMA, STEP_NAMES, RFC_ORDER, RFC_IGNORE_METHODS, WRITE_METHODS, validatePolicy, opaqueSteps,
} from './policy.mjs';
export { normalizeRequest, evaluateReference, CONDITIONAL_FIELDS } from './reference.mjs';
export { evaluatePolicy } from './evaluate.mjs';
export { provePolicy } from './proof.mjs';
export { WITNESS_KINDS, collectWitnesses } from './witness.mjs';
export { checkPolicy, crossCheck, auditPolicy, checkRequest } from './audit.mjs';
export {
  screenText, show, withExit, renderAudit, renderCheckRequest, renderRules, toJson,
} from './report.mjs';
export { main } from './cli.mjs';
