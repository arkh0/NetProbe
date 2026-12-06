import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  ChevronsDownUp,
  ChevronsUpDown,
  Download,
  Pause,
  Play,
  RotateCcw,
} from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ConnectionInfo } from '@/components/layout/ConnectionInfo';
import { ChartRangeControl } from '@/components/layout/ChartRangeControl';
import { TargetSortControl } from '@/components/layout/TargetSortControl';
import { HeatTimeline } from '@/components/charts/HeatTimeline';
import { DnsServerChart } from '@/components/charts/DnsServerChart';
import { DNS_COLOR, ICMP_COLOR } from '@/components/charts/LatencyChart';
import { isDesktop, pingDnsServer, queryDnsServer } from '@/lib/desktop';
import { formatDnsProtocol, isRetiredDefaultDnsList, parseDnsServerLine, parseDnsServerList } from '@/lib/dnsServer';
import { downloadBlob, formatLatency, formatPercent, generateId, average, percentile } from '@/lib/utils';
import { formatChartRange } from '@/lib/chartRange';
import { sortTargets, type TargetRankingMetrics, type TargetSortOptions } from '@/lib/targetRanking';
import { useAppStore } from '@/store/useAppStore';
import {
  type ChartTimeRange,
  type DnsServerMonitor,
  type DnsServerProbeResult,
  type DnsServerSample,
  type IcmpResult,
  type ProbeResult,
} from '@/types';

const STORAGE_KEY = 'netprobe-dns-tester';
const DEFAULT_INTERVAL_MS = 1000;
const DEFAULT_DNS_QUERY = 'example.com';
const HISTORY_LIMIT = 500;
interface SavedState {
  servers: DnsServerMonitor[];
  intervalMs: number;
  legacyServerInput?: string;
}

function readSavedState(): SavedState {
  const empty: SavedState = { servers: [], intervalMs: DEFAULT_INTERVAL_MS };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return empty;
    const saved = JSON.parse(raw) as Partial<SavedState> & { serverInput?: string };
    const seenServers = new Set<string>();
    const servers = Array.isArray(saved.servers)
      ? saved.servers.flatMap((server) => {
          if (!server || typeof server.id !== 'string' || typeof server.server !== 'string') return [];
          const key = parseDnsServerLine(server.server).canonical;
          if (seenServers.has(key)) return [];
          seenServers.add(key);
          return [{
            ...server,
            startedAt: typeof server.startedAt === 'number' ? server.startedAt : Date.now(),
            // Older builds persisted a new row before DNS and ICMP both finished.
            // Drop those half-filled samples so they cannot show as blank latest readings.
            results: Array.isArray(server.results)
              ? server.results.filter((sample) => sample?.dns && sample?.icmp).slice(-HISTORY_LIMIT)
              : [],
          }];
        })
      : [];
    return {
      servers,
      intervalMs: Number.isFinite(saved.intervalMs)
        ? Math.min(600_000, Math.max(10, Math.round(saved.intervalMs as number)))
        : DEFAULT_INTERVAL_MS,
      legacyServerInput: typeof saved.serverInput === 'string' ? saved.serverInput : undefined,
    };
  } catch {
    return empty;
  }
}

function serverProvider(server: string): string | undefined {
  const labels: Record<string, string> = {
    '1.1.1.1': 'Cloudflare DNS',
    '1.0.0.1': 'Cloudflare DNS',
    '8.8.8.8': 'Google Public DNS',
    '8.8.4.4': 'Google Public DNS',
    '9.9.9.9': 'Quad9 DNS',
  };
  return labels[parseDnsServerLine(server).host?.toLowerCase() ?? server.toLowerCase()];
}

function normalizeDnsQueryName(value: string): string | null {
  const name = value.trim().replace(/\.$/, '');
  if (!name || name.length > 253 || !/^[\x00-\x7F]+$/.test(name)) return null;
  const labels = name.split('.');
  if (labels.some((label) =>
    label.length < 1 || label.length > 63 ||
    !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)
  )) return null;
  return name;
}

function probeStats(results: DnsServerSample[]) {
  const dnsLatencies = results.flatMap((sample) =>
    sample.dns?.latency == null ? [] : [sample.dns.latency]
  ).sort((a, b) => a - b);
  const completedDns = results.filter((sample) => sample.dns && sample.dns.status !== 'skipped');
  const dnsSuccess = completedDns.filter((sample) => sample.dns?.latency != null).length;
  const icmpSamples = results.filter((sample) => sample.icmp && sample.icmp.status !== 'skipped');
  const icmpLatencies = icmpSamples.flatMap((sample) =>
    sample.icmp?.status === 'success' && sample.icmp.latency != null ? [sample.icmp.latency] : []
  ).sort((a, b) => a - b);
  return {
    dnsAverage: average(dnsLatencies),
    dnsP95: percentile(dnsLatencies, 95),
    dnsReplyRate: completedDns.length ? (dnsSuccess / completedDns.length) * 100 : null,
    icmpAverage: average(icmpLatencies),
    icmpLoss: icmpSamples.length ? ((icmpSamples.length - icmpLatencies.length) / icmpSamples.length) * 100 : null,
    dnsJitter: calculateDnsJitter(results),
    dnsIcmpRttDelta: average(results.flatMap((sample) =>
      sample.dns?.latency != null && sample.icmp?.status === 'success' && sample.icmp.latency != null
        ? [sample.dns.latency - sample.icmp.latency]
        : []
    )),
  };
}

function calculateDnsJitter(results: DnsServerSample[]): number | null {
  const samples = results
    .filter((sample) => sample.dns?.latency != null)
    .sort((left, right) => left.timestamp - right.timestamp);
  const changes = samples.slice(1).map((sample, index) =>
    Math.abs(sample.dns!.latency! - samples[index].dns!.latency!)
  );
  return average(changes);
}

function toHeatResults(results: DnsServerSample[]): ProbeResult[] {
  return results.map((sample) => ({
    id: sample.id,
    timestamp: sample.timestamp,
    latency: sample.dns?.latency ?? null,
    status: sample.dns?.latency != null
      ? 'success'
      : sample.dns?.status === 'timeout' ? 'timeout' : sample.dns ? 'error' : 'offline',
  }));
}

function csvCell(value: string | number | null | undefined): string {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

function exportDnsServers(servers: DnsServerMonitor[]): void {
  const headers = [
    'server', 'protocol', 'timestamp', 'iso', 'dns_query', 'dns_latency_ms', 'dns_icmp_rtt_delta_ms', 'dns_status',
    'dns_response_code', 'dns_answer_count', 'dns_error', 'icmp_latency_ms',
    'icmp_status', 'icmp_address', 'icmp_ttl', 'icmp_error',
  ];
  const rows = servers.flatMap((monitor) => monitor.results.map((sample) => [
    csvCell(monitor.server),
    csvCell(parseDnsServerLine(monitor.server).protocol),
    sample.timestamp,
    csvCell(new Date(sample.timestamp).toISOString()),
    csvCell(`${sample.queryName ?? DEFAULT_DNS_QUERY} A`),
    sample.dns?.latency ?? '',
    sample.dns?.latency != null && sample.icmp?.status === 'success' && sample.icmp.latency != null
      ? sample.dns.latency - sample.icmp.latency
      : '',
    sample.dns?.status ?? 'pending',
    sample.dns?.responseCode ?? '',
    sample.dns?.answerCount ?? '',
    csvCell(sample.dns?.error),
    sample.icmp?.latency ?? '',
    sample.icmp?.status ?? 'pending',
    csvCell(sample.icmp?.address),
    sample.icmp?.ttl ?? '',
    csvCell(sample.icmp?.error),
  ].join(',')));
  const blob = new Blob([[headers.join(','), ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
  downloadBlob(blob, `netprobe-dns-${Date.now()}.csv`);
}

export interface DnsTesterProps {
  chartTimeRange: ChartTimeRange;
  onChartTimeRangeChange: (range: ChartTimeRange) => void;
  sortOptions: TargetSortOptions;
  onSortChange: (value: TargetSortOptions) => void;
}

export function DnsTester({ chartTimeRange, onChartTimeRangeChange, sortOptions, onSortChange }: DnsTesterProps) {
  const [saved] = useState(readSavedState);
  const [servers, setServers] = useState<DnsServerMonitor[]>(saved.servers);
  const [pollIntervalMs, setPollIntervalMs] = useState(saved.intervalMs);
  const [intervalText, setIntervalText] = useState(String(saved.intervalMs));
  const [isRunning, setIsRunning] = useState(false);
  const [aggregateGraphExpanded, setAggregateGraphExpanded] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const intervalFocused = useRef(false);
  const legacyInputMigrated = useRef(false);
  const inFlight = useRef(new Set<string>());
  const serversRef = useRef(servers);
  const timeoutMs = useAppStore((state) => state.settings.defaultTimeout);
  const dnsQueryName = useAppStore((state) => state.settings.dnsQueryName ?? DEFAULT_DNS_QUERY);
  const dnsStackedCharts = useAppStore((state) => state.settings.dnsStackedCharts ?? true);
  const dnsServers = useAppStore((state) => state.settings.dnsServers ?? '');
  const setSettings = useAppStore((state) => state.setSettings);
  const dnsQueryNameRef = useRef(dnsQueryName);
  const configuredEndpoints = useMemo(() => parseDnsServerList(dnsServers), [dnsServers]);
  const serverIdsKey = servers.map((server) => server.id).join('|');
  const serverColors = useMemo(
    () => new Map(servers.map((server, index): [string, string] => [server.id, dnsSeriesColor(index)])),
    [servers],
  );
  const allExpanded = servers.length > 0 && servers.every((server) => expandedIds.has(server.id));
  const rankedServers = useMemo(() => sortTargets(servers, (server): TargetRankingMetrics => {
    const stats = probeStats(server.results);
    return {
      name: server.server,
      latency: stats.dnsAverage,
      packetLoss: stats.icmpLoss,
      closest: stats.icmpAverage,
      fastestAnswer: stats.dnsAverage,
      dnsReplyRate: stats.dnsReplyRate,
      dnsP95: stats.dnsP95,
    };
  }, sortOptions), [servers, sortOptions]);

  useEffect(() => {
    serversRef.current = servers;
  }, [servers]);

  useEffect(() => {
    dnsQueryNameRef.current = dnsQueryName;
  }, [dnsQueryName]);

  useEffect(() => {
    if (!intervalFocused.current) setIntervalText(String(pollIntervalMs));
  }, [pollIntervalMs]);

  useEffect(() => {
    if (legacyInputMigrated.current) return;
    legacyInputMigrated.current = true;
    if (!dnsServers.trim() && saved.legacyServerInput?.trim() && !isRetiredDefaultDnsList(saved.legacyServerInput)) {
      setSettings({ dnsServers: saved.legacyServerInput });
    }
  }, [dnsServers, saved.legacyServerInput, setSettings]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
        servers: servers.map((server) => ({
          ...server,
          results: server.results.slice(-HISTORY_LIMIT),
        })),
        intervalMs: pollIntervalMs,
      } satisfies SavedState));
    } catch {
      // Keep the in-memory test history when browser storage is unavailable.
    }
  }, [servers, pollIntervalMs]);

  useEffect(() => {
    if (!isRunning || !isDesktop || servers.length === 0) return;

    const tick = () => {
      for (const monitor of serversRef.current) {
        if (inFlight.current.has(monitor.id)) continue;
        inFlight.current.add(monitor.id);
        const sampleId = generateId();
        const timestamp = Date.now();
        const queryName = normalizeDnsQueryName(dnsQueryNameRef.current);
        const dnsProbe = queryName
          ? queryDnsServer(monitor.server, timeoutMs, queryName)
          : undefined;
        const icmpProbe = pingDnsServer(monitor.server, timeoutMs);
        const dnsRequest = dnsProbe ?? Promise.resolve<DnsServerProbeResult>({
          latency: null,
          status: 'error',
          error: queryName ? 'DNS server probes require the Windows app' : 'Invalid DNS query name',
        });
        const icmpRequest = icmpProbe ?? Promise.resolve<IcmpResult>({
          latency: null,
          status: 'skipped',
          error: 'ICMP probes require the Windows app',
        });

        void Promise.all([
          dnsRequest.catch((): DnsServerProbeResult => ({ latency: null, status: 'error', error: 'DNS query failed' })),
          icmpRequest.catch((): IcmpResult => ({ latency: null, status: 'error', error: 'ICMP probe failed' })),
        ]).then(([dns, icmp]) => {
          const sample: DnsServerSample = {
            id: sampleId,
            timestamp,
            queryName: queryName ?? dnsQueryNameRef.current.trim(),
            dns,
            icmp,
          };
          setServers((current) => current.map((server) => server.id === monitor.id
            ? { ...server, results: [...server.results, sample].slice(-HISTORY_LIMIT) }
            : server));
        }).finally(() => inFlight.current.delete(monitor.id));
      }
    };

    tick();
    const timer = window.setInterval(tick, pollIntervalMs);
    return () => window.clearInterval(timer);
  }, [isRunning, pollIntervalMs, timeoutMs, serverIdsKey]);

  const updateExpanded = useCallback((id: string, expanded: boolean) => {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (expanded) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const startTest = () => {
    if (!isDesktop) {
      setError('Direct DNS and ICMP tests are available in the Windows app.');
      return;
    }
    if (!dnsServers.trim()) {
      setError('Add DNS endpoints in Settings before starting.');
      return;
    }
    const parsed = parseDnsServerList(dnsServers);
    if (parsed.error) {
      setError(parsed.error);
      return;
    }
    if (!normalizeDnsQueryName(dnsQueryName)) {
      setError('Set a valid DNS query name in Settings before starting.');
      return;
    }
    const existing = new Map(servers.map((server) => [parseDnsServerLine(server.server).canonical, server]));
    const nextServers = parsed.targets.map((server) => existing.get(parseDnsServerLine(server).canonical) ?? ({
      id: generateId(),
      server,
      startedAt: Date.now(),
      results: [],
    }));
    setServers(nextServers);
    setExpandedIds(new Set());
    setError(null);
    setIsRunning(true);
  };

  const applyInterval = () => {
    const cleaned = intervalText.replace(/[^\d.]/g, '');
    const value = Number(cleaned);
    if (!Number.isFinite(value) || value <= 0) {
      setIntervalText(String(pollIntervalMs));
      return;
    }
    const next = Math.min(600_000, Math.max(10, Math.round(value)));
    setIntervalText(String(next));
    setPollIntervalMs(next);
  };

  const resetAll = () => {
    setIsRunning(false);
    setExpandedIds(new Set());
    setServers((current) => current.map((server) => ({ ...server, startedAt: Date.now(), results: [] })));
  };

  const toggleExpandAll = () => setExpandedIds(allExpanded
    ? new Set()
    : new Set(servers.map((server) => server.id)));
  const hasResults = servers.some((server) => server.results.length > 0);

  return (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-[minmax(0,2.35fr)_minmax(250px,1fr)]">
        <section className="min-w-0 space-y-3" aria-label="DNS server tests">
          <Card className="glass overflow-hidden">
            <CardHeader className="pb-2">
              <button
                type="button"
                className="flex w-full items-center gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => setAggregateGraphExpanded((expanded) => !expanded)}
                aria-expanded={aggregateGraphExpanded}
                aria-controls="dns-aggregate-graph-content"
                aria-label={aggregateGraphExpanded ? 'Collapse aggregated DNS response graph' : 'Expand aggregated DNS response graph'}
              >
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="text-sm font-medium">Aggregated DNS response times</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {servers.length
                      ? `${servers.length} endpoints · shared ${formatChartRange(chartTimeRange)} range`
                      : 'One colored line per DNS endpoint'}
                  </span>
                </span>
                <Badge variant="secondary" className="shrink-0">{servers.length} servers</Badge>
                {aggregateGraphExpanded
                  ? <ChevronUp className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  : <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
              </button>
            </CardHeader>
            <div id="dns-aggregate-graph-content" hidden={!aggregateGraphExpanded}>
              {aggregateGraphExpanded && (
                <CardContent className="pt-0">
                  {servers.some((server) => server.results.some((sample) => sample.dns?.latency != null)) ? (
                    <DnsAggregateChart
                      servers={servers}
                      chartTimeRange={chartTimeRange}
                      pollIntervalMs={pollIntervalMs}
                      colors={serverColors}
                    />
                  ) : (
                    <div className="flex h-48 flex-col items-center justify-center rounded-md border border-dashed border-border px-4 text-center">
                      <p className="text-sm text-muted-foreground">No DNS response samples yet</p>
                      <p className="mt-1 text-xs text-muted-foreground">Configure endpoints in Settings, then press Start to populate the shared graph.</p>
                    </div>
                  )}
                </CardContent>
              )}
            </div>
          </Card>

          <div className="flex flex-wrap items-end justify-between gap-2 px-1">
            <div>
              <h3 className="text-sm font-medium">Test results</h3>
            </div>
            <div className="flex items-center gap-3 text-[10px] text-muted-foreground" aria-label="Chart series">
              <span className="flex items-center gap-1"><span className="h-0.5 w-3" style={{ backgroundColor: DNS_COLOR }} /> DNS response</span>
              <span className="flex items-center gap-1"><span className="h-0.5 w-3" style={{ backgroundColor: ICMP_COLOR }} /> {dnsStackedCharts ? 'ICMP added' : 'ICMP ping'}</span>
            </div>
          </div>

          {servers.length === 0 ? (
            <div className="flex h-40 flex-col items-center justify-center rounded-xl border border-dashed border-border text-center">
              <p className="text-sm text-muted-foreground">No DNS servers are running</p>
              <p className="mt-1 text-xs text-muted-foreground">Configure DNS endpoints in Settings, then start monitoring.</p>
            </div>
          ) : (
            <div className="space-y-2">
              {rankedServers.items.map((server) => (
                <DnsServerCard
                  key={server.id}
                  monitor={server}
                  isRunning={isRunning}
                  expanded={expandedIds.has(server.id)}
                  onExpandedChange={updateExpanded}
                  chartTimeRange={chartTimeRange}
                  stacked={dnsStackedCharts}
                  qualityScore={rankedServers.scores.get(server.id) ?? null}
                  seriesColor={serverColors.get(server.id) ?? dnsSeriesColor(0)}
                />
              ))}
            </div>
          )}
        </section>

        <aside className="space-y-4">
          <ConnectionInfo
            activityStatus={isRunning ? 'Monitoring' : servers.length ? 'Paused' : undefined}
          />
          <Card className="glass">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center justify-between text-sm">
                All DNS servers
                <Badge variant={isRunning ? 'success' : 'secondary'}>{configuredEndpoints.targets.length} configured</Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              <div className="grid grid-cols-2 gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="col-span-2"
                  disabled={!servers.length}
                  onClick={toggleExpandAll}
                  aria-label={allExpanded ? 'Collapse all DNS servers' : 'Expand all DNS servers'}
                >
                  {allExpanded
                    ? <ChevronsDownUp className="h-3.5 w-3.5" />
                    : <ChevronsUpDown className="h-3.5 w-3.5" />}
                  {allExpanded ? 'Collapse all' : 'Expand all'}
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Button size="sm" disabled={!isDesktop || isRunning} onClick={startTest} aria-label="Load DNS endpoints from Settings and start testing">
                  <Play className="h-3.5 w-3.5" /> Start
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="border-orange-500 bg-orange-500 text-white hover:border-orange-600 hover:bg-orange-600 hover:text-white focus-visible:ring-orange-500"
                  disabled={!servers.length || !isRunning}
                  onClick={() => setIsRunning(false)}
                  aria-label="Pause all DNS server tests"
                >
                  <Pause className="h-3.5 w-3.5" /> Pause
                </Button>
                <Button size="sm" variant="outline" disabled={!servers.length} onClick={resetAll}>
                  <RotateCcw className="h-3.5 w-3.5" /> Reset
                </Button>
                <Button size="sm" variant="outline" disabled={!hasResults} onClick={() => exportDnsServers(servers)}>
                  <Download className="h-3.5 w-3.5" /> Download
                </Button>
              </div>
              {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
              {!configuredEndpoints.targets.length && (
                <p className="text-[10px] text-muted-foreground">Add DNS endpoints in Settings before starting.</p>
              )}

              <label className="flex flex-col gap-1 text-xs">
                <span className="text-muted-foreground">Polling interval (ms)</span>
                <div className="flex gap-2">
                  <Input
                    type="text"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    className="h-8 font-mono"
                    value={intervalText}
                    disabled={!servers.length}
                    onFocus={() => { intervalFocused.current = true; }}
                    onChange={(event) => setIntervalText(event.target.value)}
                    onBlur={() => { intervalFocused.current = false; applyInterval(); }}
                    onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
                    aria-label="Set polling interval for DNS and ICMP probes in milliseconds"
                  />
                  <Button size="sm" variant="secondary" className="h-8 shrink-0" disabled={!servers.length} onClick={applyInterval}>Apply</Button>
                </div>
                <span className="text-[10px] text-muted-foreground">Min 10 ms · applies to DNS and ICMP checks</span>
              </label>

              <TargetSortControl
                label="DNS Tester"
                value={sortOptions}
                onChange={onSortChange}
                disabled={!servers.length}
              />
              <p className="text-[10px] text-muted-foreground">
                Quality score averages relative results for closest route, response speed, packet loss, DNS reply rate, and DNS P95.
              </p>

              <ChartRangeControl
                value={chartTimeRange}
                onChange={onChartTimeRangeChange}
                disabled={!servers.length}
                ariaLabel="DNS Tester graph time range"
              />
              <p className="text-[10px] text-muted-foreground">
                Samples: DNS response and ICMP ping · {pollIntervalMs} ms interval{dnsStackedCharts ? ' · stacked' : ''}
              </p>
            </CardContent>
          </Card>
        </aside>
      </div>
    </div>
  );
}

const DNS_SERIES_PALETTE = [
  '#20c96a', '#4b91f4', '#b069ed', '#f18b3d', '#d6b32b', '#f05b74',
  '#28b8b0', '#9bbd4b', '#db6bc1', '#4faccd', '#e0704d', '#8580eb',
];

function dnsSeriesColor(index: number): string {
  if (index < DNS_SERIES_PALETTE.length) return DNS_SERIES_PALETTE[index];
  return `hsl(${(index * 137.508 + 23) % 360} 74% 57%)`;
}

function formatDnsChartTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatDnsLatencyAxis(value: number): string {
  return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(1)} s`;
}

interface DnsAggregateChartProps {
  servers: DnsServerMonitor[];
  chartTimeRange: ChartTimeRange;
  pollIntervalMs: number;
  colors: ReadonlyMap<string, string>;
}

function DnsAggregateChart({ servers, chartTimeRange, pollIntervalMs, colors }: DnsAggregateChartProps) {
  const { data, series, bucketMs } = useMemo(() => {
    let latestTimestamp = 0;
    for (const server of servers) {
      for (const sample of server.results) latestTimestamp = Math.max(latestTimestamp, sample.timestamp);
    }
    const rangeStart = chartTimeRange === 'all' ? Number.NEGATIVE_INFINITY : latestTimestamp - chartTimeRange;
    const bucketMs = Math.max(1, Math.round(pollIntervalMs));
    const buckets = new Map<number, Map<string, number | null>>();

    for (const server of servers) {
      for (const sample of server.results) {
        if (sample.timestamp < rangeStart) continue;
        const timestamp = Math.round(sample.timestamp / bucketMs) * bucketMs;
        let values = buckets.get(timestamp);
        if (!values) {
          values = new Map();
          buckets.set(timestamp, values);
        }
        values.set(server.id, sample.dns?.latency ?? null);
      }
    }

    const series = servers.map((monitor, index) => {
      const parsed = parseDnsServerLine(monitor.server);
      const latest = monitor.results[monitor.results.length - 1];
      const protocol = latest?.dns?.protocol ?? parsed.protocol;
      const host = parsed.host ?? monitor.server;
      return {
        key: monitor.id,
        label: `${host} · ${formatDnsProtocol(protocol)}`,
        color: colors.get(monitor.id) ?? dnsSeriesColor(index),
      };
    });

    let points = [...buckets.entries()].sort(([left], [right]) => left - right);
    const pointLimit = 600;
    if (points.length > pointLimit) {
      points = Array.from({ length: pointLimit }, (_, index) =>
        points[Math.round(index * (points.length - 1) / (pointLimit - 1))]
      );
    }

    const data = points.map(([timestamp, values]) => {
      const point: Record<string, number | null> = { timestamp };
      for (const endpoint of series) point[endpoint.key] = values.get(endpoint.key) ?? null;
      return point;
    });
    return { data, series, bucketMs };
  }, [servers, chartTimeRange, pollIntervalMs, colors]);

  if (data.length === 0) {
    return (
      <div className="flex h-48 items-center justify-center text-xs text-muted-foreground">
        No DNS response samples in this time range.
      </div>
    );
  }

  const firstTimestamp = data[0].timestamp ?? 0;
  const lastTimestamp = data[data.length - 1].timestamp ?? firstTimestamp;
  const xDomain: [number, number] = firstTimestamp === lastTimestamp
    ? [firstTimestamp - bucketMs / 2, lastTimestamp + bucketMs / 2]
    : [firstTimestamp, lastTimestamp];

  return (
    <div className="space-y-2">
      <div className="h-56 w-full min-w-0" role="group" aria-label="Aggregated DNS response time chart">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 2 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" opacity={0.4} />
            <XAxis
              dataKey="timestamp"
              type="number"
              scale="time"
              domain={xDomain}
              tickFormatter={formatDnsChartTime}
              stroke="hsl(var(--muted-foreground))"
              fontSize={10}
              tickLine={false}
              minTickGap={42}
              height={24}
            />
            <YAxis
              stroke="hsl(var(--muted-foreground))"
              fontSize={10}
              tickLine={false}
              tickFormatter={formatDnsLatencyAxis}
              width={54}
              domain={[0, 'auto']}
            />
            <Tooltip
              contentStyle={{
                background: 'hsl(var(--popover))',
                border: '1px solid hsl(var(--border))',
                borderRadius: 8,
                fontSize: 12,
              }}
              labelFormatter={(value) => formatDnsChartTime(Number(value))}
              formatter={(value, name) => [formatLatency(typeof value === 'number' ? value : null), name]}
            />
            {series.map((endpoint) => (
              <Line
                key={endpoint.key}
                type="monotone"
                dataKey={endpoint.key}
                name={endpoint.label}
                stroke={endpoint.color}
                strokeWidth={1.8}
                dot={false}
                activeDot={{ r: 3 }}
                connectNulls={false}
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="grid gap-x-3 gap-y-1 text-[10px] sm:grid-cols-2 xl:grid-cols-3" aria-label="DNS graph server colors">
        {series.map((endpoint) => (
          <span key={endpoint.key} className="flex min-w-0 items-center gap-1.5">
            <span className="h-0.5 w-3 shrink-0 rounded-full" style={{ backgroundColor: endpoint.color }} aria-hidden="true" />
            <span className="break-all text-muted-foreground">{endpoint.label}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

const DnsServerCard = memo(function DnsServerCard({
  monitor,
  isRunning,
  expanded,
  onExpandedChange,
  chartTimeRange,
  stacked,
  qualityScore,
  seriesColor,
}: {
  monitor: DnsServerMonitor;
  isRunning: boolean;
  expanded: boolean;
  onExpandedChange: (id: string, expanded: boolean) => void;
  chartTimeRange: ChartTimeRange;
  stacked: boolean;
  qualityScore: number | null;
  seriesColor: string;
}) {
  const last = monitor.results[monitor.results.length - 1];
  const stats = useMemo(() => probeStats(monitor.results), [monitor.results]);
  const heatResults = useMemo(() => toHeatResults(monitor.results), [monitor.results]);
  const dnsStatus = last?.dns?.latency != null ? 'DNS reply'
    : last?.dns?.status === 'timeout' ? 'DNS timeout'
      : last?.dns?.status === 'error' ? 'DNS error' : 'Waiting for DNS';
  const icmpStatus = last?.icmp?.status === 'success' ? 'ICMP reply'
    : last?.icmp?.status === 'timeout' ? 'ICMP timeout'
      : last?.icmp?.status === 'error' ? 'ICMP error' : 'Waiting for ICMP';
  const dnsResponding = last?.dns?.latency != null;
  const icmpResponding = last?.icmp?.status === 'success';
  const badgeText = dnsResponding ? 'Live'
    : icmpResponding ? 'Warn'
      : last ? 'Dead' : isRunning ? 'Checking' : 'Ready';
  const badgeVariant = dnsResponding ? 'success'
    : icmpResponding ? 'warning' : 'secondary';
  const targetInfo = parseDnsServerLine(monitor.server);
  const shownProtocol = last?.dns?.protocol ?? targetInfo.protocol;
  const shownProtocolLabel = formatDnsProtocol(shownProtocol);
  const serverHost = targetInfo.host ?? monitor.server;
  const provider = serverProvider(serverHost);
  const lastQueryName = last?.queryName ?? DEFAULT_DNS_QUERY;

  return (
    <Card className="glass overflow-hidden">
      <div
        role="button"
        tabIndex={0}
        className="flex min-w-0 cursor-pointer select-none items-center gap-2 rounded-md px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-ring sm:gap-3"
        onClick={() => onExpandedChange(monitor.id, !expanded)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            onExpandedChange(monitor.id, !expanded);
          }
        }}
        aria-expanded={expanded}
        aria-label={`${expanded ? 'Collapse' : 'Expand'} ${monitor.server} details`}
      >
        <div className="flex w-56 shrink-0 items-center gap-2 text-left sm:w-60 lg:w-64">
          <Activity className="h-3.5 w-3.5 shrink-0" style={{ color: seriesColor }} aria-hidden="true" />
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="truncate text-sm font-semibold" title={monitor.server}>{serverHost}</span>
            <span className="flex min-w-0 items-center gap-1">
              <Badge variant="secondary" className="shrink-0 px-1 py-0 text-[9px]" title={shownProtocolLabel}>
                {shownProtocolLabel}
              </Badge>
              <Badge variant={badgeVariant} className="shrink-0 px-1 py-0 text-[10px]">
                {badgeText}
              </Badge>
            </span>
          </span>
          {expanded
            ? <ChevronUp className="ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            : <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
        </div>

        <div className="min-w-0 flex-[1.1]">
          {heatResults.length > 0
            ? <HeatTimeline results={heatResults} cubeSize={5} gap={1} maxRows={3} />
            : <div className="flex h-12 items-center justify-center text-[10px] text-muted-foreground">Waiting for samples…</div>}
        </div>

        <div className="hidden min-h-0 min-w-0 flex-1 sm:block" style={{ height: 52 }}>
          <DnsServerChart results={monitor.results} maxPoints={80} compact timeRange={chartTimeRange} stacked={stacked} />
        </div>

        <div className="grid w-24 shrink-0 justify-end gap-1 text-right font-mono text-[10px] font-semibold tabular-nums leading-none">
          <span className="whitespace-nowrap" style={{ color: DNS_COLOR }}>DNS avg {formatLatency(stats.dnsAverage)}</span>
          <span className="whitespace-nowrap" style={{ color: ICMP_COLOR }}>ICMP avg {formatLatency(stats.icmpAverage)}</span>
          <span className="whitespace-nowrap text-muted-foreground" aria-label={qualityScore == null ? 'Quality score unavailable' : `Quality score ${Math.round(qualityScore)} out of 100`}>
            Score {qualityScore == null ? '—' : `${Math.round(qualityScore)}/100`}
          </span>
        </div>

      </div>

      {expanded && (
        <CardContent className="space-y-3 border-t border-border/40 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="truncate font-mono text-xs text-muted-foreground">
              {shownProtocolLabel} · {serverHost}{provider ? ` · ${provider}` : ''} · Query: {lastQueryName} A
            </p>
            <span className="text-[10px] text-muted-foreground">
              {monitor.results.length} {monitor.results.length === 1 ? 'sample' : 'samples'}
            </span>
          </div>

          <div className="grid gap-2 text-xs sm:grid-cols-2">
            <p className="break-words font-mono text-muted-foreground">
              <span className="font-sans font-medium" style={{ color: DNS_COLOR }}>DNS response: </span>
              {last?.dns
                ? [dnsStatus, last.dns.responseCode != null ? `RCODE ${last.dns.responseCode}` : undefined,
                    last.dns.answerCount != null ? `${last.dns.answerCount} answers` : undefined,
                    last.dns.server ? `via ${last.dns.server}` : undefined, last.dns.error]
                    .filter(Boolean).join(' · ')
                : 'Waiting for a DNS response'}
            </p>
            <p className="break-words font-mono text-muted-foreground">
              <span className="font-sans font-medium" style={{ color: ICMP_COLOR }}>ICMP ping: </span>
              {last?.icmp
                ? [icmpStatus, last.icmp.address, last.icmp.ttl != null ? `TTL ${last.icmp.ttl}` : undefined, last.icmp.error]
                    .filter(Boolean).join(' · ')
                : 'Waiting for an ICMP reply'}
            </p>
          </div>

          <div>
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                {stacked ? 'Combined latency' : 'Latency history'} · {formatChartRange(chartTimeRange)}
              </span>
              <div className="flex items-center gap-3">
                <span className="flex items-center gap-1"><span className="h-0.5 w-3" style={{ backgroundColor: DNS_COLOR }} /> DNS response</span>
                <span className="flex items-center gap-1"><span className="h-0.5 w-3" style={{ backgroundColor: ICMP_COLOR }} /> {stacked ? 'ICMP added' : 'ICMP ping'}</span>
              </div>
            </div>
            <div className="h-56 w-full sm:h-64">
              <DnsServerChart
                results={monitor.results}
                maxPoints={Math.min(monitor.results.length || 1, 2000)}
                timeRange={chartTimeRange}
                heightClass="h-full w-full"
                stacked={stacked}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            <DnsStat label="DNS average" value={formatLatency(stats.dnsAverage)} />
            <DnsStat label="DNS P95" value={formatLatency(stats.dnsP95)} />
            <DnsStat label="DNS JITTER" value={formatLatency(stats.dnsJitter)} />
            <DnsStat label="DNS reply rate" value={stats.dnsReplyRate == null ? '—' : formatPercent(stats.dnsReplyRate)} />
            <DnsStat label="ICMP average" value={formatLatency(stats.icmpAverage)} />
            <DnsStat label="ICMP loss" value={stats.icmpLoss == null ? '—' : formatPercent(stats.icmpLoss)} />
            <DnsStat
              label="DNS–ICMP RTT delta"
              value={formatLatencyDifference(stats.dnsIcmpRttDelta)}
              title="Average DNS response time minus ICMP ping time; an estimate of added resolver-path delay."
            />
            <DnsStat label="Quality score" value={qualityScore == null ? '—' : `${Math.round(qualityScore)}/100`} />
            <DnsStat label="Samples" value={String(monitor.results.length)} />
          </div>
        </CardContent>
      )}
    </Card>
  );
});

function DnsStat({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="stat-label" title={title}>{label}</span>
      <span className="truncate font-mono text-sm font-medium tabular-nums">{value}</span>
    </div>
  );
}

function formatLatencyDifference(value: number | null): string {
  if (value == null) return '—';
  return value < 0 ? `−${formatLatency(Math.abs(value))}` : formatLatency(value);
}
