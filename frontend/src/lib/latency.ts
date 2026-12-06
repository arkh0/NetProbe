import type { LatencyBand, LatencyColorMap, ProbeResult, ProbeStatus } from '@/types';

/**
 * Color scale:
 *  light green  < 35 ms
 *  darker green 35–60 ms
 *  yellow       60–150 ms
 *  orange       150–300 ms
 *  light red    300–500 ms
 *  dark red     500+ ms
 *  grey         actual timeout only
 */
export const LATENCY_BANDS: LatencyColorMap[] = [
  { band: 'excellent', color: '#86efac', label: '< 35 ms', minMs: 0, maxMs: 35 },
  { band: 'good', color: '#16a34a', label: '35–60 ms', minMs: 35, maxMs: 60 },
  { band: 'moderate', color: '#eab308', label: '60–150 ms', minMs: 60, maxMs: 150 },
  { band: 'elevated', color: '#f97316', label: '150–300 ms', minMs: 150, maxMs: 300 },
  { band: 'high', color: '#f87171', label: '300–500 ms', minMs: 300, maxMs: 500 },
  { band: 'critical', color: '#991b1b', label: '500+ ms', minMs: 500, maxMs: null },
  { band: 'timeout', color: '#6b7280', label: 'timeout', minMs: -1, maxMs: -1 },
];

export function getLatencyBand(latency: number | null, status: ProbeStatus): LatencyBand {
  if (status === 'timeout') return 'timeout';
  if (status !== 'success' || latency === null) return 'timeout';
  if (latency < 35) return 'excellent';
  if (latency < 60) return 'good';
  if (latency < 150) return 'moderate';
  if (latency < 300) return 'elevated';
  if (latency < 500) return 'high';
  return 'critical';
}

export function getLatencyColor(latency: number | null, status: ProbeStatus): string {
  const band = getLatencyBand(latency, status);
  return LATENCY_BANDS.find((b) => b.band === band)?.color ?? '#6b7280';
}

export function healthFromStats(
  avgLatency: number | null,
  packetLoss: number,
  jitter: number | null,
  consecutiveFailures: number
): import('@/types').HealthStatus {
  if (consecutiveFailures >= 5 || packetLoss >= 50) return 'offline';
  if (avgLatency === null) return 'unknown';
  if (packetLoss > 10 || (jitter !== null && jitter > 50) || avgLatency > 200) return 'poor';
  if (packetLoss > 2 || (jitter !== null && jitter > 20) || avgLatency > 100) return 'moderate';
  if (avgLatency > 40 || packetLoss > 0) return 'good';
  return 'excellent';
}

export function isFailureStatus(status: ProbeStatus): boolean {
  return status === 'timeout' || status === 'error' || status === 'aborted' || status === 'offline';
}

export function successfulLatencies(results: ProbeResult[]): number[] {
  return results
    .filter((r) => r.status === 'success' && r.latency !== null)
    .map((r) => r.latency as number);
}
