import { memo, useId, useMemo } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { type ChartTimeRange, type DnsServerSample } from '@/types';
import { formatLatency } from '@/lib/utils';
import { chartRangeDurationMs } from '@/lib/chartRange';
import { DNS_COLOR, ICMP_COLOR } from '@/components/charts/LatencyChart';

interface DnsServerChartProps {
  results: DnsServerSample[];
  maxPoints?: number;
  compact?: boolean;
  timeRange?: ChartTimeRange;
  heightClass?: string;
  stacked?: boolean;
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatLatencyAxis(value: number): string {
  if (!Number.isFinite(value)) return '';
  return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(1)} s`;
}

function DnsServerChartInner({
  results,
  maxPoints = 200,
  compact = false,
  timeRange = 'all',
  heightClass,
  stacked = false,
}: DnsServerChartProps) {
  const chartId = useId().replace(/:/g, '');
  const { data, domain } = useMemo(() => {
    const sorted = [...results].sort((a, b) => a.timestamp - b.timestamp);
    const lastTimestamp = sorted[sorted.length - 1]?.timestamp;
    const durationMs = chartRangeDurationMs(timeRange);
    const filtered = durationMs === null || lastTimestamp === undefined
      ? sorted
      : sorted.filter((sample) => sample.timestamp >= lastTimestamp - durationMs);
    const pointLimit = Math.max(1, Math.floor(maxPoints));
    const points = filtered.length <= pointLimit
      ? filtered
      : pointLimit === 1
        ? filtered.slice(-1)
        : Array.from({ length: pointLimit }, (_, index) => {
            const sourceIndex = Math.round(index * (filtered.length - 1) / (pointLimit - 1));
            return filtered[sourceIndex];
          });
    const start = durationMs === null
      ? points[0]?.timestamp ?? lastTimestamp ?? 0
      : (lastTimestamp ?? 0) - durationMs;
    const end = compact && durationMs === null
      ? points[points.length - 1]?.timestamp ?? lastTimestamp ?? start
      : lastTimestamp ?? start;

    return {
      data: points.map((sample) => ({
        t: sample.timestamp,
        dns: sample.dns?.latency ?? null,
        icmp: sample.icmp?.status === 'success' ? sample.icmp.latency : null,
      })),
      domain: [start, end] as [number, number],
    };
  }, [results, maxPoints, timeRange, compact]);

  const wrapperClass = heightClass ?? (compact ? 'h-full min-h-[48px] w-full' : 'h-56 w-full');
  if (data.length === 0 || (compact && data.length < 2)) {
    return (
      <div className={`flex items-center justify-center rounded-md border border-dashed border-border text-xs text-muted-foreground ${wrapperClass}`}>
        Collecting…
      </div>
    );
  }

  return (
    <div
      className={wrapperClass}
      role="img"
      aria-label={stacked
        ? 'DNS response time with ICMP latency stacked above it on a shared time axis'
        : 'DNS response time and ICMP latency on a shared time axis'}
    >
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart
          data={data}
          margin={compact ? { top: 2, right: 4, left: 0, bottom: 0 } : { top: 8, right: 8, left: 0, bottom: 4 }}
        >
          <defs>
            <linearGradient id={`dnsServerGrad-${chartId}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={DNS_COLOR} stopOpacity={0.18} />
              <stop offset="100%" stopColor={DNS_COLOR} stopOpacity={0} />
            </linearGradient>
            <linearGradient id={`icmpServerGrad-${chartId}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={ICMP_COLOR} stopOpacity={0.3} />
              <stop offset="100%" stopColor={ICMP_COLOR} stopOpacity={0.04} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.4} />
          <XAxis
            dataKey="t"
            type="number"
            domain={domain}
            allowDataOverflow={!compact}
            tickFormatter={formatTime}
            stroke="hsl(var(--muted-foreground))"
            fontSize={compact ? 9 : 11}
            tickLine={false}
            minTickGap={compact ? 28 : 48}
            height={compact ? 18 : 28}
          />
          <YAxis
            stroke="hsl(var(--muted-foreground))"
            fontSize={compact ? 9 : 11}
            tickLine={false}
            tickFormatter={formatLatencyAxis}
            width={compact ? 44 : 56}
            domain={[0, 'auto']}
          />
          <Tooltip
            contentStyle={{
              background: 'hsl(var(--popover))',
              border: '1px solid hsl(var(--border))',
              borderRadius: 8,
              fontSize: 12,
            }}
            labelFormatter={(value) => formatTime(Number(value))}
            formatter={(value, name) => [formatLatency(typeof value === 'number' ? value : null), name]}
          />
          <Area
            type="monotone"
            name="DNS response"
            dataKey="dns"
            stroke={DNS_COLOR}
            fill={`url(#dnsServerGrad-${chartId})`}
            stackId={stacked ? 'combined-latency' : undefined}
            strokeWidth={1.7}
            connectNulls={false}
            isAnimationActive={false}
            activeDot={{ r: 3 }}
          />
          <Area
            type="monotone"
            name={stacked ? 'ICMP added' : 'ICMP'}
            dataKey="icmp"
            stroke={ICMP_COLOR}
            fill={stacked ? `url(#icmpServerGrad-${chartId})` : 'none'}
            stackId={stacked ? 'combined-latency' : undefined}
            strokeWidth={1.6}
            connectNulls={false}
            isAnimationActive={false}
            activeDot={{ r: 3 }}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export const DnsServerChart = memo(DnsServerChartInner);
