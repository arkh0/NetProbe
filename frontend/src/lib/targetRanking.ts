export type TargetSortField = 'name' | 'latency' | 'packetLoss' | 'score';
export type SortDirection = 'asc' | 'desc';

export interface TargetSortOptions {
  field: TargetSortField;
  direction: SortDirection;
}

export interface TargetRankingMetrics {
  name: string;
  latency: number | null;
  packetLoss: number | null;
  closest: number | null;
  fastestAnswer: number | null;
  dnsReplyRate: number | null;
  dnsP95: number | null;
}

export const DEFAULT_TARGET_SORT: TargetSortOptions = {
  field: 'name',
  direction: 'asc',
};

const SCORE_DIMENSIONS = [
  { key: 'closest', lowerIsBetter: true },
  { key: 'fastestAnswer', lowerIsBetter: true },
  { key: 'packetLoss', lowerIsBetter: true },
  { key: 'dnsReplyRate', lowerIsBetter: false },
  { key: 'dnsP95', lowerIsBetter: true },
] as const;

type Identified = { id: string };

/** Score each target by averaging five equal-weight, min-max normalized metrics. */
export function sortTargets<T extends Identified>(
  items: T[],
  getMetrics: (item: T) => TargetRankingMetrics,
  sort: TargetSortOptions,
): { items: T[]; scores: Map<string, number | null> } {
  const rows = items.map((item) => ({ item, metrics: getMetrics(item) }));
  const scores = new Map<string, number | null>(rows.map(({ item }) => [item.id, null]));
  const dimensionScores = new Map<string, number[]>();

  for (const { key, lowerIsBetter } of SCORE_DIMENSIONS) {
    const available = rows
      .map(({ item, metrics }) => ({ id: item.id, value: metrics[key] }))
      .filter((entry): entry is { id: string; value: number } =>
        entry.value != null && Number.isFinite(entry.value));
    if (!available.length) continue;

    const values = available.map((entry) => entry.value);
    const min = Math.min(...values);
    const max = Math.max(...values);
    for (const entry of available) {
      const value = max === min
        ? 100
        : lowerIsBetter
          ? ((max - entry.value) / (max - min)) * 100
          : ((entry.value - min) / (max - min)) * 100;
      const current = dimensionScores.get(entry.id) ?? [];
      current.push(value);
      dimensionScores.set(entry.id, current);
    }
  }

  for (const [id, values] of dimensionScores) {
    scores.set(id, values.reduce((sum, value) => sum + value, 0) / values.length);
  }

  const sorted = [...rows].sort((left, right) => {
    if (sort.field === 'name') {
      const nameOrder = left.metrics.name.localeCompare(right.metrics.name, undefined, { sensitivity: 'base' });
      return sort.direction === 'asc' ? nameOrder : -nameOrder;
    }

    const leftValue = sort.field === 'score' ? scores.get(left.item.id) : left.metrics[sort.field];
    const rightValue = sort.field === 'score' ? scores.get(right.item.id) : right.metrics[sort.field];
    if (leftValue == null && rightValue != null) return 1;
    if (leftValue != null && rightValue == null) return -1;
    if (leftValue != null && rightValue != null && leftValue !== rightValue) {
      const valueOrder = leftValue < rightValue ? -1 : 1;
      return sort.direction === 'asc' ? valueOrder : -valueOrder;
    }

    return left.metrics.name.localeCompare(right.metrics.name, undefined, { sensitivity: 'base' });
  });

  return { items: sorted.map(({ item }) => item), scores };
}
