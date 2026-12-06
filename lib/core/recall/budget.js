/**
 * budget.js —— 出口字数预算分账（D14）。
 *
 * - 动作面起步上限：list 1500 / find 2000 / read 4000 / state 3000 字。
 * - 10 分钟滑动窗口累计兜底 12000 字；thinking 独立分账，不混进正文池。
 * - 行内计费：find / read 每行字符 +24，state 每行字符 +1。
 *
 * 首版窗口计数走进程内内存；落库 query_log 的持久计数在 T7 接。
 */

const LINE_OVERHEAD = { list: 24, find: 24, read: 24, state: 1 }

export class BudgetTracker {
  /**
   * @param {{list:number,find:number,read:number,state:number,windowMs:number,windowMaxChars:number,thinking:number}} budgets
   */
  constructor(budgets) {
    this.budgets = budgets
    /** 窗口内已计正文字符记录 [{at, chars}]。 */
    this.records = []
    /** thinking 独立额度内已用（字符）。 */
    this.thinkingUsed = 0
  }

  /** 裁剪掉窗口外的记录，返回窗口内累计正文字符。 */
  windowChars(now = Date.now()) {
    const cutoff = now - this.budgets.windowMs
    this.records = this.records.filter((r) => r.at >= cutoff)
    return this.records.reduce((sum, r) => sum + r.chars, 0)
  }

  /** 动作面单轮可给的剩余正文字数（取动作上限与窗口兜底的较小值）。 */
  remaining(action, now = Date.now()) {
    const actionCap = this.budgets[action] ?? this.budgets.find
    const windowLeft = this.budgets.windowMaxChars - this.windowChars(now)
    return Math.max(0, Math.min(actionCap, windowLeft))
  }

  /** 记一笔正文行字符；返回记账后窗口累计。 */
  charge(action, text, now = Date.now()) {
    const overhead = LINE_OVERHEAD[action] ?? 24
    const chars = sanitizedLength(text) + overhead
    this.records.push({ at: now, chars })
    return this.windowChars(now)
  }

  /** thinking 字符独立分账，回写是否在额度内。 */
  chargeThinking(chars) {
    this.thinkingUsed += chars
    return this.thinkingUsed <= this.budgets.thinking
  }

  /** thinking 独立额度剩余字符（不占正文池）。 */
  remainingThinking() {
    return Math.max(0, this.budgets.thinking - this.thinkingUsed)
  }
}

function sanitizedLength(text) {
  return String(text ?? '').trim().length
}
