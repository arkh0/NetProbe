import type { HealthStatus, ProbeStatistics } from '@/types';

export interface TroubleshootItem {
  severity: 'info' | 'warning' | 'critical';
  title: string;
  description: string;
  suggestion: string;
}

export function analyzeIssues(stats: ProbeStatistics, health: HealthStatus): TroubleshootItem[] {
  const items: TroubleshootItem[] = [];

  if (health === 'offline' || stats.consecutiveFailures >= 5) {
    items.push({
      severity: 'critical',
      title: 'Host unreachable',
      description: `${stats.consecutiveFailures} consecutive failures. Packet loss ${stats.packetLoss.toFixed(1)}%.`,
      suggestion:
        'Verify the target is online, check DNS resolution, firewall rules, and your local connectivity. The app also reports the Windows offline state.',
    });
  }

  if (stats.timeoutCount > 0 && stats.timeoutCount / Math.max(stats.count, 1) > 0.1) {
    items.push({
      severity: 'warning',
      title: 'Frequent timeouts',
      description: `${stats.timeoutCount} timeouts out of ${stats.count} probes.`,
      suggestion:
        'Increase the probe timeout, or investigate server responsiveness and intermediate network congestion.',
    });
  }

  if (stats.average !== null && stats.average > 150) {
    items.push({
      severity: stats.average > 300 ? 'critical' : 'warning',
      title: 'High latency',
      description: `Average latency is ${Math.round(stats.average)} ms.`,
      suggestion:
        'Possible congestion, long geographic distance, or overloaded origin. Compare with known-good hosts (e.g. cloudflare.com).',
    });
  }

  if (stats.jitter !== null && stats.jitter > 20) {
    items.push({
      severity: stats.jitter > 50 ? 'critical' : 'warning',
      title: 'High jitter',
      description: `Jitter (mean consecutive difference) is ${Math.round(stats.jitter)} ms.`,
      suggestion:
        'Connection instability — common on Wi-Fi, cellular, or congested links. Wired or QoS may help.',
    });
  }

  if (stats.packetLoss > 2) {
    items.push({
      severity: stats.packetLoss > 10 ? 'critical' : 'warning',
      title: 'Elevated packet loss',
      description: `Estimated loss ${stats.packetLoss.toFixed(1)}% (network errors, timeouts, aborts).`,
      suggestion:
        'HTTP probes treat DNS, TLS, and network failures as loss. Check local network and target availability.',
    });
  }

  if (stats.stdDev !== null && stats.average !== null && stats.stdDev > stats.average * 0.5) {
    items.push({
      severity: 'info',
      title: 'High variance',
      description: `Standard deviation ${Math.round(stats.stdDev)} ms relative to average.`,
      suggestion: 'Latency is inconsistent; look for intermittent congestion or background traffic.',
    });
  }

  if (items.length === 0 && health === 'excellent') {
    items.push({
      severity: 'info',
      title: 'Healthy connection',
      description: 'Latency, jitter, and loss are within excellent ranges.',
      suggestion: 'No action needed. Continue monitoring for regressions.',
    });
  }

  return items;
}
