import { CHART_TIME_RANGES, type ChartTimeRange } from '@/types';

export const CHART_RANGE_SLIDER_MAX = 10_000;

const MIN_RANGE_MS = 60_000;
const MAX_RANGE_MS = 24 * 60 * 60_000;
const RANGE_MAGNET_DISTANCE = 36;

export function chartRangeDurationMs(range: ChartTimeRange): number | null {
  return range === 'all' ? null : range;
}

export function formatChartRange(range: ChartTimeRange): string {
  if (range === 'all') return 'All';

  const totalSeconds = Math.max(1, Math.round(range / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes > 0) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  return `${seconds}s`;
}

export function chartRangeSliderPosition(range: ChartTimeRange): number {
  if (range === 'all') return CHART_RANGE_SLIDER_MAX;
  const clamped = Math.min(MAX_RANGE_MS, Math.max(MIN_RANGE_MS, range));
  const ratio = Math.log(clamped / MIN_RANGE_MS) / Math.log(MAX_RANGE_MS / MIN_RANGE_MS);
  return Math.round(ratio * CHART_RANGE_SLIDER_MAX);
}

export function chartRangeFromSliderPosition(position: number): ChartTimeRange {
  const clampedPosition = Math.min(CHART_RANGE_SLIDER_MAX, Math.max(0, position));
  const preset = CHART_TIME_RANGES
    .filter((range) => range.value !== 'all')
    .find((range) => Math.abs(chartRangeSliderPosition(range.value) - clampedPosition) <= RANGE_MAGNET_DISTANCE);

  if (preset) return preset.value;

  const ratio = clampedPosition / CHART_RANGE_SLIDER_MAX;
  const durationMs = MIN_RANGE_MS * Math.exp(Math.log(MAX_RANGE_MS / MIN_RANGE_MS) * ratio);
  return Math.round(durationMs / 1000) * 1000;
}
