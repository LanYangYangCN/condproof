// 纯叶子模块：两类可区分的错误。零内部 import。
// UsageError  → CLI 退出 2（参数 / 输入文件 / JSON 形状问题）
// PolicyError → CLI 退出 2（策略结构不合法：未知字段、枚举值不对、order 不是五步的排列）

export class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
  }
}

export class PolicyError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PolicyError';
  }
}
