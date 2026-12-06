import { memo, useMemo, type ReactNode } from 'react';
import type { ProbeStatistics, HealthStatus, IcmpResult, DnsResult, MonitorState } from '@/types';
import { formatLatency, formatPercent, formatDuration } from '@/lib/utils';
import { computeStatistics } from '@/lib/statistics';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

interface StatsPanelProps {
  stats: ProbeStatistics;
  protocol: 'HTTP' | 'ICMP' | 'DNS';
  health?: HealthStatus;
  children?: ReactNode;
}

const healthVariant: Record<HealthStatus, 'success' | 'warning' | 'danger' | 'secondary'> = {
  excellent: 'success',
  good: 'success',
  moderate: 'warning',
  poor: 'danger',
  offline: 'danger',
  unknown: 'secondary',
};

function Stat({ label, value, mono = true }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="stat-label">{label}</span>
      <span className={cn(mono && 'font-mono', 'text-sm font-medium tabular-nums')}>{value}</span>
    </div>
  );
}

function StatsPanelInner({ stats, protocol, health, children }: StatsPanelProps) {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">{protocol} statistics</span>
        {health && (
          <Badge variant={healthVariant[health]} className="capitalize">
            {health}
          </Badge>
        )}
      </div>
      {children}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        <Stat label="Current" value={formatLatency(stats.current)} />
        <Stat label="Average" value={formatLatency(stats.average)} />
        <Stat label="Median" value={formatLatency(stats.median)} />
        <Stat label="Min" value={formatLatency(stats.min)} />
        <Stat label="Max" value={formatLatency(stats.max)} />
        <Stat label="P95" value={formatLatency(stats.p95)} />
        <Stat label="P99" value={formatLatency(stats.p99)} />
        <Stat label="Jitter" value={formatLatency(stats.jitter)} />
        <Stat label="Failed probes" value={stats.count ? formatPercent(stats.packetLoss) : '—'} />
        <Stat label="Success Rate" value={stats.count ? formatPercent(stats.successRate) : '—'} />
        <Stat label="Samples" value={String(stats.count)} />
        <Stat label="Timeouts" value={String(stats.timeoutCount)} />
        <Stat label="Consec. Fail" value={String(stats.consecutiveFailures)} />
        <Stat label="Longest Outage" value={formatDuration(stats.longestOutageMs)} />
        <Stat label="Duration" value={formatDuration(stats.monitoringDurationMs)} />
        <Stat label="Std Dev" value={formatLatency(stats.stdDev)} />
        <Stat label="EWMA" value={formatLatency(stats.ewma)} />
        <Stat label="Rolling Avg" value={formatLatency(stats.rollingAvg)} />
      </div>
    </div>
  );
}

export const StatsPanel = memo(StatsPanelInner);

export function IcmpStatsPanel({ results, startedAt }: Pick<MonitorState, 'results' | 'startedAt'>) {
  const { stats, last } = useMemo(() => {
    let last: IcmpResult | undefined;
    const samples = results.flatMap(({ id, timestamp, icmp }) => {
      if (!icmp) return [];
      last = icmp;
      return icmp.status === 'skipped' ? [] : [{ id, timestamp, latency: icmp.latency, status: icmp.status }];
    });
    return {
      stats: computeStatistics(samples, startedAt),
      last,
    };
  }, [results, startedAt]);
  return (
    <StatsPanel protocol="ICMP" stats={stats}>
      <p className="font-mono text-xs text-muted-foreground">
        {last
          ? [
              last.status === 'success' ? 'Echo reply' : last.error ?? last.status,
              last.address,
              last.ttl != null ? `TTL ${last.ttl}` : undefined,
            ].filter(Boolean).join(' · ')
          : 'Waiting for an ICMP response'}
      </p>
    </StatsPanel>
  );
}

export function DnsStatsPanel({ results, startedAt }: Pick<MonitorState, 'results' | 'startedAt'>) {
  const { stats, last } = useMemo(() => {
    let last: DnsResult | undefined;
    const samples = results.flatMap(({ id, timestamp, dns }) => {
      if (!dns) return [];
      last = dns;
      return dns.status === 'skipped'
        ? []
        : [{ id, timestamp, latency: dns.latency, status: dns.status }];
    });
    return {
      stats: computeStatistics(samples, startedAt),
      last,
    };
  }, [results, startedAt]);
  const addresses = last?.addresses ?? [];
  const shownAddresses = addresses.slice(0, 4).join(', ');

  return (
    <StatsPanel protocol="DNS" stats={stats}>
      <p className="font-mono text-xs text-muted-foreground">
        {last
          ? [
              last.status === 'skipped' ? last.error ?? 'DNS probe skipped' : 'System default resolver',
              last.status === 'error' ? last.error : undefined,
              shownAddresses ? `Resolved: ${shownAddresses}${addresses.length > 4 ? ` +${addresses.length - 4}` : ''}` : undefined,
            ].filter(Boolean).join(' · ')
          : 'Waiting for a DNS response'}
      </p>
    </StatsPanel>
  );
}
