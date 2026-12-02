/**
 * 半开时段 [起, 止) 与线性能量区间 [低, 高] 的基本运算。
 * 观测与背景都是抽象刻度的线性能量区间，扣减时保留区间不确定性。
 */

export function isSpan(span) {
  return Array.isArray(span) && span.length === 2 &&
    Number.isFinite(span[0]) && Number.isFinite(span[1]) && span[0] < span[1];
}

export function isLevel(level) {
  return Array.isArray(level) && level.length === 2 &&
    Number.isFinite(level[0]) && Number.isFinite(level[1]) &&
    level[0] >= 0 && level[0] <= level[1];
}

/** 半开窗口相交。 */
export function overlaps(a, b) {
  return a[0] < b[1] && b[0] < a[1];
}

/** outer 是否完整覆盖 inner（半开窗口，端点相接算覆盖）。 */
export function containsSpan(outer, inner) {
  return outer[0] <= inner[0] && inner[1] <= outer[1];
}

/** 时刻 t 是否落在半开窗口内。 */
export function coversPoint(span, t) {
  return span[0] <= t && t < span[1];
}

/** 从总量区间扣掉背景区间，保留区间不确定性：下限扣背景上限，上限扣背景下限。 */
export function subtractBackground(total, background) {
  return [Math.max(0, total[0] - background[1]), Math.max(0, total[1] - background[0])];
}

/** 对照承诺值判定净能量区间：conform（达标）/ violate（超标）/ uncertain（区间跨承诺值，无法定论）。 */
export function judgeLevel(net, requirement) {
  if (net[1] <= requirement) return 'conform';
  if (net[0] > requirement) return 'violate';
  return 'uncertain';
}
