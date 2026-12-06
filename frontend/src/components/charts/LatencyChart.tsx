import { memo, useMemo, useId } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  Dot,
} from 'recharts';
import { type ChartTimeRange, type ProbeResult } from '@/types';
import { formatLatency } from '@/lib/utils';
import { chartRangeDurationMs } from '@/lib/chartRange';

interface LatencyChartProps {
  results: ProbeResult[];
  maxPoints?: number;
  compact?: boolean;
  /** Explicit height class override */
  heightClass?: string;
  showIcmp?: boolean;
  showDns?: boolean;
  timeRange?: ChartTimeRange;
  emptyLabel?: string;
}

export const HTTP_COLOR = '#16a34a';
export const ICMP_COLOR = '#3b82f6';
export const DNS_COLOR = '#a855f7';

function formatLocalTime(ts: number): string {
  return new Date(ts).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/** Y-axis tick: show ms under 1000, otherwise seconds */
function formatLatencyAxis(ms: number): string {
  if (!Number.isFinite(ms)) return '';
  if (Math.abs(ms) < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(ms >= 10000 ? 0 : 1)} s`;
}

function LatencyChartInner({
  results,
  maxPoints = 200,
  compact = false,
  heightClass,
  showIcmp = false,
  showDns = false,
  timeRange = 'all',
  emptyLabel = 'Collecting…',
}: LatencyChartProps) {
  const gradId = useId().replace(/:/g, '');

  const { data, domain } = useMemo(() => {
    // Always sort by probe start time so overlapping in-flight probes
    // (interval < RTT) do not draw out-of-order zigzags.
    const sorted = [...results].sort((a, b) => {
      if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp;
      return a.id.localeCompare(b.id);
    });
    const lastTimestamp = sorted[sorted.length - 1]?.timestamp;
    const durationMs = chartRangeDurationMs(timeRange);
    const filtered = durationMs === null || lastTimestamp === undefined
      ? sorted
      : sorted.filter((result) => result.timestamp >= lastTimestamp - durationMs);
    const pointLimit = Math.max(1, Math.floor(maxPoints));
    const slice = compact || filtered.length <= pointLimit
      ? filtered.slice(-pointLimit)
      : pointLimit === 1
        ? filtered.slice(-1)
        : Array.from({ length: pointLimit }, (_, index) => {
            const sourceIndex = Math.round(index * (filtered.length - 1) / (pointLimit - 1));
            return filtered[sourceIndex];
          });
    const start = durationMs === null
      ? (compact ? slice[0]?.timestamp : filtered[0]?.timestamp) ?? lastTimestamp ?? 0
      : (lastTimestamp ?? 0) - durationMs;
    const end = compact && durationMs === null
      ? slice[slice.length - 1]?.timestamp ?? lastTimestamp ?? start
      : lastTimestamp ?? start;
    return {
      data: slice.map((r) => ({
        t: r.timestamp,
        latency: r.status === 'success' && r.latency !== null ? r.latency : null,
        icmp: r.icmp?.status === 'success' ? r.icmp.latency : null,
        dns: r.dns?.status === 'success' ? r.dns.latency : null,
        id: r.id,
      })),
      domain: [start, end] as [number, number],
    };
  }, [results, maxPoints, timeRange, compact]);

  const wrapperClass =
    heightClass ?? (compact ? 'h-full min-h-[48px] w-full' : 'h-40 w-full');

  const isolatedDots = (key: 'latency' | 'icmp' | 'dns', color: string) =>
    ({ cx, cy, index }: { cx?: number; cy?: number; index: number }) => {
      const isolated = data[index]?.[key] != null
        && data[index - 1]?.[key] == null && data[index + 1]?.[key] == null;
      return <Dot cx={isolated ? cx : undefined} cy={cy} r={2} fill={color} stroke="none" />;
    };

  if (data.length === 0 || (compact && data.length < 2)) {
    return (
      <div
        className={`flex items-center justify-center rounded-md border border-dashed border-border text-xs text-muted-foreground ${wrapperClass}`}
      >
        {emptyLabel}
      </div>
    );
  }

  return (
    <div
      className={wrapperClass}
      role="img"
      aria-label={`${['HTTP', showIcmp && 'ICMP', showDns && 'DNS'].filter(Boolean).join(' and ')} latency on a shared time axis`}
    >
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart
          data={data}
          margin={
            compact
              ? { top: 2, right: 4, left: 0, bottom: 0 }
              : { top: 8, right: 8, left: 0, bottom: 4 }
          }
        >
          <defs>
            <linearGradient id={`latGrad-${gradId}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={HTTP_COLOR} stopOpacity={0.35} />
              <stop offset="100%" stopColor={HTTP_COLOR} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.4} />
          <XAxis
            dataKey="t"
            type="number"
            domain={domain}
            allowDataOverflow={!compact}
            tickFormatter={formatLocalTime}
            stroke="hsl(var(--muted-foreground))"
            fontSize={compact ? 9 : 11}
            tickLine={false}
            minTickGap={compact ? 28 : 48}
            height={compact ? 18 : 28}
            allowDuplicatedCategory={false}
          />
          <YAxis
            stroke="hsl(var(--muted-foreground))"
            fontSize={compact ? 9 : 11}
            tickLine={false}
            tickFormatter={formatLatencyAxis}
            width={compact ? 44 : 56}
            domain={[0, 'auto']}
            allowDataOverflow={false}
          />
          <Tooltip
            contentStyle={{
              background: 'hsl(var(--popover))',
              border: '1px solid hsl(var(--border))',
              borderRadius: 8,
              fontSize: 12,
            }}
            labelFormatter={(v) => formatLocalTime(Number(v))}
            formatter={(value, name) => [formatLatency(typeof value === 'number' ? value : null), name]}
          />
          <Area
            type="monotone"
            name="HTTP"
            dataKey="latency"
            stroke={HTTP_COLOR}
            fill={`url(#latGrad-${gradId})`}
            strokeWidth={1.5}
            connectNulls={false}
            isAnimationActive={false}
            dot={isolatedDots('latency', HTTP_COLOR)}
            activeDot={{ r: 3 }}
          />
          {showIcmp && (
            <Area
              type="monotone"
              name="ICMP"
              dataKey="icmp"
              stroke={ICMP_COLOR}
              fill="none"
              strokeWidth={1.5}
              connectNulls={false}
              isAnimationActive={false}
              dot={isolatedDots('icmp', ICMP_COLOR)}
              activeDot={{ r: 3 }}
            />
          )}
          {showDns && (
            <Area
              type="monotone"
              name="DNS"
              dataKey="dns"
              stroke={DNS_COLOR}
              fill="none"
              strokeWidth={1.5}
              connectNulls={false}
              isAnimationActive={false}
              dot={isolatedDots('dns', DNS_COLOR)}
              activeDot={{ r: 3 }}
            />
          )}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export const LatencyChart = memo(LatencyChartInner);
