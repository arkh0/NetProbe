import type { ProbeResult, ProbeStatistics } from '@/types';
import {
  average,
  calculateJitter,
  ewma,
  median,
  percentile,
  stdDev,
  variance,
} from '@/lib/utils';
import { isFailureStatus, successfulLatencies } from '@/lib/latency';

const EMPTY_STATS: ProbeStatistics = {
  count: 0,
  successCount: 0,
  failureCount: 0,
  timeoutCount: 0,
  consecutiveFailures: 0,
  longestOutageMs: 0,
  current: null,
  average: null,
  median: null,
  min: null,
  max: null,
  p95: null,
  p99: null,
  jitter: null,
  packetLoss: 0,
  successRate: 100,
  stdDev: null,
  variance: null,
  ewma: null,
  rollingAvg: null,
  rollingMedian: null,
  monitoringDurationMs: 0,
};

export function computeStatistics(
  results: ProbeResult[],
  startedAt: number | null,
  rollingWindow = 50,
  now = Date.now()
): ProbeStatistics {
  if (results.length === 0) {
    return {
      ...EMPTY_STATS,
      monitoringDurationMs: startedAt ? now - startedAt : 0,
    };
  }

  const success = results.filter((r) => r.status === 'success');
  const failures = results.filter((r) => isFailureStatus(r.status));
  const timeouts = results.filter((r) => r.status === 'timeout');
  const latencies = successfulLatencies(results);
  const sorted = [...latencies].sort((a, b) => a - b);

  let consecutiveFailures = 0;
  for (let i = results.length - 1; i >= 0; i--) {
    if (isFailureStatus(results[i].status)) consecutiveFailures++;
    else break;
  }

  let longestOutageMs = 0;
  let currentOutageStart: number | null = null;
  for (const r of results) {
    if (isFailureStatus(r.status)) {
      if (currentOutageStart === null) currentOutageStart = r.timestamp;
    } else if (currentOutageStart !== null) {
      longestOutageMs = Math.max(longestOutageMs, r.timestamp - currentOutageStart);
      currentOutageStart = null;
    }
  }
  if (currentOutageStart !== null) {
    longestOutageMs = Math.max(longestOutageMs, now - currentOutageStart);
  }

  const rolling = latencies.slice(-rollingWindow);
  const last = results[results.length - 1];

  return {
    count: results.length,
    successCount: success.length,
    failureCount: failures.length,
    timeoutCount: timeouts.length,
    consecutiveFailures,
    longestOutageMs,
    current: last.status === 'success' ? last.latency : null,
    average: average(latencies),
    median: median(latencies),
    min: sorted.length ? sorted[0] : null,
    max: sorted.length ? sorted[sorted.length - 1] : null,
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    jitter: calculateJitter(latencies),
    packetLoss: results.length ? (failures.length / results.length) * 100 : 0,
    successRate: results.length ? (success.length / results.length) * 100 : 100,
    stdDev: stdDev(latencies),
    variance: variance(latencies),
    ewma: ewma(latencies),
    rollingAvg: average(rolling),
    rollingMedian: median(rolling),
    monitoringDurationMs: startedAt ? now - startedAt : 0,
  };
}
