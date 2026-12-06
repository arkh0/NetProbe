import type { MonitorState, ProbeResult } from '@/types';
import { downloadBlob, formatLatency, formatTimestamp } from '@/lib/utils';
import { displayTarget } from '@/lib/url';

export function exportCsv(monitor: MonitorState): void {
  const headers = [
    'timestamp',
    'iso',
    'latency_ms',
    'status',
    'http_status',
    'error',
    'redirected',
    'size',
    'dns_latency_ms',
    'dns_status',
    'dns_addresses',
    'dns_error',
  ];
  const rows = monitor.results.map((r: ProbeResult) =>
    [
      r.timestamp,
      new Date(r.timestamp).toISOString(),
      r.latency ?? '',
      r.status,
      r.httpStatus ?? '',
      r.error ? `"${r.error.replace(/"/g, '""')}"` : '',
      r.redirected ? '1' : '0',
      r.size ?? '',
      r.dns?.latency ?? '',
      r.dns?.status ?? '',
      r.dns?.addresses?.length
        ? `"${r.dns.addresses.join('; ').replace(/"/g, '""')}"`
        : '',
      r.dns?.error ? `"${r.dns.error.replace(/"/g, '""')}"` : '',
    ].join(',')
  );
  const csv = [headers.join(','), ...rows].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, `netprobe-${displayTarget(monitor.config.normalizedUrl)}-${Date.now()}.csv`);
}

export function exportJson(monitor: MonitorState): void {
  const payload = {
    target: monitor.config.normalizedUrl,
    config: monitor.config,
    stats: monitor.stats,
    health: monitor.health,
    exportedAt: new Date().toISOString(),
    results: monitor.results,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  });
  downloadBlob(blob, `netprobe-${displayTarget(monitor.config.normalizedUrl)}-${Date.now()}.json`);
}

export async function exportGraphPng(canvas: HTMLCanvasElement, filename: string): Promise<void> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => {
      if (blob) downloadBlob(blob, filename);
      resolve();
    }, 'image/png');
  });
}

export function exportGraphSvg(svgElement: SVGSVGElement, filename: string): void {
  const serializer = new XMLSerializer();
  const source = serializer.serializeToString(svgElement);
  const blob = new Blob([source], { type: 'image/svg+xml;charset=utf-8' });
  downloadBlob(blob, filename);
}

export function resultsToClipboardText(results: ProbeResult[]): string {
  return results
    .map(
      (r) =>
        `${formatTimestamp(r.timestamp)}\t${formatLatency(r.latency)}\t${r.status}${
          r.error ? `\t${r.error}` : ''
        }`
    )
    .join('\n');
}
