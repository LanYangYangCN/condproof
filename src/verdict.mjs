// 纯叶子模块：结论、退出码、严重度 → 结论的映射。零内部 import。

export const VERDICTS = {
  SOUND: 'sound',
  FLAWED: 'flawed',
  UNPROVEN: 'unproven',
};

export const EXIT_CODES = {
  SOUND: 0,
  FLAWED: 1,
  USAGE: 2,
  UNPROVEN: 3,
};

export const VERDICT_LABELS = {
  sound: '没有任何丢失更新见证，求值与 RFC 9110 §13 参考一致，证明义务闭环',
  flawed: '至少存在一条可复现的缺陷（丢失更新见证、不可用守卫或与 RFC 参考的判定分歧）',
  unproven: '策略声明了模型外（opaque）行为或两层证据矛盾；不冒充 sound',
};

export function effectOfSeverity(severity) {
  if (severity === 'critical' || severity === 'error' || severity === 'warning') return VERDICTS.FLAWED;
  if (severity === 'unproven') return VERDICTS.UNPROVEN;
  return null;
}

// 优先级：flawed > unproven > sound。一个已证实的缺陷不能被「还有没查清的部分」冲淡。
export function verdictFromFindings(findings) {
  let flawed = false;
  let unproven = false;
  for (const f of findings) {
    const eff = effectOfSeverity(f.severity);
    if (eff === VERDICTS.FLAWED) flawed = true;
    else if (eff === VERDICTS.UNPROVEN) unproven = true;
  }
  if (flawed) return VERDICTS.FLAWED;
  if (unproven) return VERDICTS.UNPROVEN;
  return VERDICTS.SOUND;
}

export function exitCodeForVerdict(verdict) {
  if (verdict === VERDICTS.SOUND) return EXIT_CODES.SOUND;
  if (verdict === VERDICTS.FLAWED) return EXIT_CODES.FLAWED;
  if (verdict === VERDICTS.UNPROVEN) return EXIT_CODES.UNPROVEN;
  return EXIT_CODES.USAGE;
}

export function combineProofStatuses(statuses) {
  if (statuses.includes('unsound')) return 'unsound';
  if (statuses.includes('unproven')) return 'unproven';
  return 'sound';
}
