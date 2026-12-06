import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import {
  CheckCircle2,
  Download,
  Gauge,
  MapPin,
  Play,
  RefreshCw,
  Search,
  Square,
  Upload,
  Wifi,
  X,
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
import { ThroughputTooltip, type ThroughputPoint } from '@/components/speedtest/ThroughputTooltip';
import { fetchIperfServers, pingWindowsHost, pollIperfTest, startIperfTest, stopIperfTest } from '@/lib/desktop';
import { useAppStore } from '@/store/useAppStore';
import type { IperfServer, SpeedtestDirection, SpeedtestEvent, SpeedtestProtocol, SpeedtestSettings } from '@/types';

interface RankedServer extends IperfServer {
  pingMs: number | null;
}

type TestStatus = 'ready' | 'scanning' | 'starting' | 'running' | 'completed' | 'error' | 'cancelled';
type TestPhase = 'download' | 'upload';

interface PhaseLatencyStats {
  averageMs: number | null;
  p95Ms: number | null;
  jitterMs: number | null;
  lossPercent: number | null;
  attempts: number;
  replies: number;
}

function emptyPhaseLatencyStats(): Record<TestPhase, PhaseLatencyStats> {
  const empty = (): PhaseLatencyStats => ({ averageMs: null, p95Ms: null, jitterMs: null, lossPercent: null, attempts: 0, replies: 0 });
  return { download: empty(), upload: empty() };
}

function summarizePhaseLatency(samples: number[], attempts: number): PhaseLatencyStats {
  const sorted = [...samples].sort((left, right) => left - right);
  const averageMs = samples.length ? samples.reduce((total, sample) => total + sample, 0) / samples.length : null;
  const p95Ms = sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : null;
  const jitterSamples = samples.slice(1).map((sample, index) => Math.abs(sample - samples[index]));
  const jitterMs = jitterSamples.length ? jitterSamples.reduce((total, sample) => total + sample, 0) / jitterSamples.length : null;
  return {
    averageMs,
    p95Ms,
    jitterMs,
    lossPercent: attempts ? ((attempts - samples.length) / attempts) * 100 : null,
    attempts,
    replies: samples.length,
  };
}

function formatLatency(value: number | null): string {
  return value == null || !Number.isFinite(value) ? '—' : `${value.toFixed(1)} ms`;
}

function phaseLatencyDetails(stats: PhaseLatencyStats, sampling: boolean): string {
  if (!stats.attempts) return sampling ? 'Sampling ICMP…' : 'No samples yet';
  const p95 = stats.p95Ms == null ? '—' : `${stats.p95Ms.toFixed(1)} ms`;
  const jitter = stats.jitterMs == null ? '—' : `${stats.jitterMs.toFixed(1)} ms`;
  const loss = stats.lossPercent == null ? '—' : `${stats.lossPercent.toFixed(0)}%`;
  return `${stats.replies}/${stats.attempts} replies · P95 ${p95} · jitter ${jitter} · loss ${loss}`;
}

interface ThroughputStats {
  min: number | null;
  max: number | null;
  average: number | null;
}

function summarizeThroughput(points: ThroughputPoint[], key: 'downloadMbps' | 'uploadMbps', finalAverage: number | null): ThroughputStats {
  const samples = points.map((point) => point[key]).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  return {
    min: samples.length ? Math.min(...samples) : null,
    max: samples.length ? Math.max(...samples) : null,
    average: finalAverage ?? (samples.length ? samples.reduce((total, value) => total + value, 0) / samples.length : null),
  };
}

const DEFAULT_OPTIONS: SpeedtestSettings = {
  protocol: 'tcp',
  direction: 'both',
  durationSeconds: 10,
  parallelStreams: 4,
  udpBitrateMbps: 10,
};

function formatSpeed(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return '—';
  return value >= 100 ? value.toFixed(0) : value.toFixed(1);
}

function serverDescription(server: IperfServer): string {
  return [server.site, server.country, server.provider].filter(Boolean).join(' · ') || 'Location not listed';
}

function statusLabel(status: TestStatus, direction: string): string {
  if (status === 'scanning') return 'Finding servers';
  if (status === 'starting') return 'Starting test';
  if (status === 'running') return `${direction || 'Speed'} test running`;
  if (status === 'completed') return 'Complete';
  if (status === 'error') return 'Test error';
  if (status === 'cancelled') return 'Stopped';
  return 'Ready';
}

export function SpeedtestTester(_props: { onOpenSettings: () => void }) {
  const sourceUrl = useAppStore((state) => state.settings.speedtestServersUrl);
  const [settings, setSettings] = useState<SpeedtestSettings>(DEFAULT_OPTIONS);
  const [status, setStatus] = useState<TestStatus>('ready');
  const [serversOpen, setServersOpen] = useState(false);
  const [serverSearch, setServerSearch] = useState('');
  const [rankedServers, setRankedServers] = useState<RankedServer[]>([]);
  const [scanProgress, setScanProgress] = useState({ completed: 0, total: 0 });
  const [scanError, setScanError] = useState('');
  const [testError, setTestError] = useState('');
  const [selectedServer, setSelectedServer] = useState<RankedServer | null>(null);
  const [direction, setDirection] = useState('');
  const [downloadMbps, setDownloadMbps] = useState<number | null>(null);
  const [uploadMbps, setUploadMbps] = useState<number | null>(null);
  const [downloadLive, setDownloadLive] = useState<number | null>(null);
  const [uploadLive, setUploadLive] = useState<number | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [chartPoints, setChartPoints] = useState<ThroughputPoint[]>([]);
  const [activeLatencyPhase, setActiveLatencyPhase] = useState<TestPhase | null>(null);
  const [phaseLatency, setPhaseLatency] = useState<Record<TestPhase, PhaseLatencyStats>>(() => emptyPhaseLatencyStats());
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const scanGeneration = useRef(0);
  const firstSampleSeconds = useRef<{ download: number | null; upload: number | null }>({ download: null, upload: null });
  const phaseLatencySamples = useRef<Record<TestPhase, number[]>>({ download: [], upload: [] });
  const phaseLatencyAttempts = useRef<Record<TestPhase, number>>({ download: 0, upload: 0 });

  function resetPhaseLatency() {
    phaseLatencySamples.current = { download: [], upload: [] };
    phaseLatencyAttempts.current = { download: 0, upload: 0 };
    setPhaseLatency(emptyPhaseLatencyStats());
    setActiveLatencyPhase(null);
  }

  const applySpeedtestEvent = useCallback((event: SpeedtestEvent) => {
    if (event.direction) setDirection(event.direction);
    if (event.elapsedSeconds != null) setElapsedSeconds(event.elapsedSeconds);
    if ((event.status === 'phase' || event.status === 'interval') && (event.direction === 'download' || event.direction === 'upload')) {
      setActiveLatencyPhase(event.direction);
    }
    if (['phase-complete', 'completed', 'error', 'cancelled'].includes(event.status)) setActiveLatencyPhase(null);
    if (event.status === 'running' || event.status === 'phase' || event.status === 'interval' || event.status === 'phase-complete') {
      setStatus('running');
    }
    if (event.status === 'interval' && event.direction && event.throughputMbps != null) {
      const value = event.throughputMbps;
      const elapsed = event.elapsedSeconds ?? 0;
      const uploadOffset = settings.direction === 'both' && event.direction === 'upload'
        ? settings.durationSeconds
        : 0;
      const directionKey = event.direction === 'download' ? 'download' : 'upload';
      const phaseSeconds = Math.max(0, elapsed - uploadOffset);
      if (firstSampleSeconds.current[directionKey] == null) firstSampleSeconds.current[directionKey] = phaseSeconds;
      const firstSample = firstSampleSeconds.current[directionKey] ?? 0;
      const sampleSpan = Math.max(0.001, settings.durationSeconds - firstSample);
      const seconds = Math.min(settings.durationSeconds, Math.max(0, (phaseSeconds - firstSample) * settings.durationSeconds / sampleSpan));
      if (event.direction === 'download') setDownloadLive(value);
      else setUploadLive(value);
      setChartPoints((current) => {
        const index = current.findIndex((point) => Math.abs(point.seconds - seconds) < 0.01);
        if (index === -1) return [...current, {
          seconds,
          [event.direction === 'download' ? 'downloadMbps' : 'uploadMbps']: value,
        } as ThroughputPoint].sort((left, right) => left.seconds - right.seconds);
        const updated = current.slice();
        updated[index] = {
          ...updated[index],
          [event.direction === 'download' ? 'downloadMbps' : 'uploadMbps']: value,
        };
        return updated;
      });
    }
    if (event.status === 'phase-complete' && event.averageMbps != null) {
      if (event.direction === 'download') setDownloadMbps(event.averageMbps);
      if (event.direction === 'upload') setUploadMbps(event.averageMbps);
    }
    if (event.status === 'completed') {
      setStatus('completed');
      setDownloadMbps(event.downloadMbps ?? null);
      setUploadMbps(event.uploadMbps ?? null);
      setTestError('');
    }
    if (event.status === 'error') {
      setStatus('error');
      setTestError(event.message || 'The speed test could not be completed.');
    }
    if (event.status === 'cancelled') {
      setStatus('cancelled');
      setTestError('');
    }
  }, [settings.direction, settings.durationSeconds]);

  useEffect(() => {
    const runId = activeRunId;
    if (!runId) return;
    let disposed = false;
    let inFlight = false;
    let sawTerminalEvent = false;
    async function poll() {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await pollIperfTest(runId!);
        if (disposed) return;
        for (const event of result.events) {
          if (event.runId !== runId) continue;
          applySpeedtestEvent(event);
          if (['completed', 'error', 'cancelled'].includes(event.status)) sawTerminalEvent = true;
        }
        if (result.finished) {
          if (!sawTerminalEvent) {
            setStatus('error');
            setTestError('The iPerf3 process ended without a final result. Try another server.');
          }
          setActiveRunId(null);
        }
      } catch (error) {
        if (disposed) return;
        setStatus('error');
        setTestError(error instanceof Error ? error.message : 'Could not read speed-test progress.');
        setActiveRunId(null);
      } finally {
        inFlight = false;
      }
    }
    void poll();
    const timer = window.setInterval(() => void poll(), 100);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [activeRunId, applySpeedtestEvent]);

  useEffect(() => {
    const host = selectedServer?.host;
    const phase = activeLatencyPhase;
    if (status !== 'running' || !host || !phase) return;
    const pingHost: string = host;
    const phaseKey: TestPhase = phase;

    let disposed = false;
    let inFlight = false;
    async function collectLatency() {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await pingWindowsHost(pingHost, 1_000);
        if (disposed) return;
        phaseLatencyAttempts.current[phaseKey] += 1;
        if (result?.status === 'success' && result.latency != null) phaseLatencySamples.current[phaseKey].push(result.latency);
        const summary = summarizePhaseLatency(phaseLatencySamples.current[phaseKey], phaseLatencyAttempts.current[phaseKey]);
        setPhaseLatency((current) => ({ ...current, [phaseKey]: summary }));
      } finally {
        inFlight = false;
      }
    }

    void collectLatency();
    const timer = window.setInterval(() => void collectLatency(), 125);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [activeLatencyPhase, selectedServer?.host, status]);

  async function openServerPicker() {
    const generation = ++scanGeneration.current;
    setServersOpen(true);
    setServerSearch('');
    setStatus('scanning');
    setScanError('');
    setTestError('');
    setRankedServers([]);
    setScanProgress({ completed: 0, total: 0 });
    try {
      if (!sourceUrl?.trim()) throw new Error('Add a server-list URL in Settings before searching.');
      const servers = await fetchIperfServers(sourceUrl.trim());
      if (generation !== scanGeneration.current) return;
      setScanProgress({ completed: 0, total: servers.length });
      const results: RankedServer[] = new Array(servers.length);
      let next = 0;
      let completed = 0;
      const workerCount = Math.min(24, servers.length);
      await Promise.all(Array.from({ length: workerCount }, async () => {
        while (generation === scanGeneration.current) {
          const index = next++;
          if (index >= servers.length) return;
          const server = servers[index];
          const ping = await pingWindowsHost(server.host, 1_000);
          results[index] = { ...server, pingMs: ping?.status === 'success' ? ping.latency : null };
          completed += 1;
          setScanProgress({ completed, total: servers.length });
        }
      }));
      if (generation !== scanGeneration.current) return;
      results.sort((left, right) => {
        if (left.pingMs == null && right.pingMs != null) return 1;
        if (left.pingMs != null && right.pingMs == null) return -1;
        return (left.pingMs ?? Number.MAX_SAFE_INTEGER) - (right.pingMs ?? Number.MAX_SAFE_INTEGER)
          || left.host.localeCompare(right.host);
      });
      setRankedServers(results);
      setStatus('ready');
    } catch (error) {
      if (generation !== scanGeneration.current) return;
      setStatus('error');
      setScanError(error instanceof Error ? error.message : 'Could not load the server list.');
    }
  }

  function selectServer(server: RankedServer) {
    setServersOpen(false);
    setSelectedServer(server);
    setStatus('ready');
    setDirection('');
    setTestError('');
    setDownloadMbps(null);
    setUploadMbps(null);
    setDownloadLive(null);
    setUploadLive(null);
    setElapsedSeconds(0);
    setChartPoints([]);
    firstSampleSeconds.current = { download: null, upload: null };
    resetPhaseLatency();
    setActiveRunId(null);
  }

  async function startTest() {
    if (!selectedServer || status === 'starting' || status === 'running') return;
    setStatus('starting');
    setDirection('Connecting');
    setTestError('');
    setDownloadMbps(null);
    setUploadMbps(null);
    setDownloadLive(null);
    setUploadLive(null);
    setElapsedSeconds(0);
    setChartPoints([]);
    firstSampleSeconds.current = { download: null, upload: null };
    resetPhaseLatency();
    try {
      const runId = await startIperfTest(selectedServer, settings);
      setActiveRunId(runId);
    } catch (error) {
      setStatus('error');
      setTestError(error instanceof Error ? error.message : 'Could not start the speed test.');
    }
  }

  async function stopTest() {
    try {
      await stopIperfTest();
    } catch {
      setStatus('error');
      setTestError('Could not stop the iPerf3 process.');
    }
  }

  const totalDuration = settings.durationSeconds * (settings.direction === 'both' ? 2 : 1);
  const progress = status === 'running' ? Math.min(100, (elapsedSeconds / totalDuration) * 100) : 0;
  const isRunning = status === 'running';
  const isBusy = status === 'starting' || isRunning;
  const normalizedServerSearch = serverSearch.trim().toLowerCase();
  const visibleServers = rankedServers.filter((server) => [
    server.host,
    server.site,
    server.country,
    server.provider,
    ...server.ports.map(String),
  ].join(' ').toLowerCase().includes(normalizedServerSearch));
  const downloadStats = summarizeThroughput(chartPoints, 'downloadMbps', downloadMbps);
  const uploadStats = summarizeThroughput(chartPoints, 'uploadMbps', uploadMbps);

  return (
    <section className="space-y-4" aria-labelledby="speedtest-heading">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="speedtest-heading" className="text-xl font-semibold tracking-tight">Speedtest</h2>
          <p className="mt-1 text-sm text-muted-foreground">Measure download and upload throughput with public iPerf3 servers.</p>
        </div>
        <Badge variant={status === 'running' || status === 'completed' ? 'success' : status === 'error' ? 'destructive' : 'secondary'} className="mt-1 gap-2 px-3 py-1.5">
          <span className={`h-2 w-2 rounded-full ${status === 'running' ? 'animate-pulse bg-emerald-400' : status === 'completed' ? 'bg-emerald-400' : status === 'error' ? 'bg-destructive-foreground' : 'bg-muted-foreground'}`} />
          {statusLabel(status, direction)}
        </Badge>
      </header>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.8fr)_minmax(270px,0.85fr)]">
        <div className="space-y-4">
          <Card className="glass">
            <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-4">
              <div className="min-w-0">
                <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Test server</p>
                <p className="mt-1 truncate text-base font-semibold">{selectedServer?.host ?? 'No server selected'}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {selectedServer
                    ? serverDescription(selectedServer)
                    : 'Choose the closest available server to begin.'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => void openServerPicker()} disabled={isBusy || status === 'scanning'}>
                  <MapPin className="h-4 w-4" aria-hidden="true" />
                  {selectedServer ? 'Change server' : 'Find nearest server'}
                </Button>
                {selectedServer && (
                  <Button type="button" onClick={() => void startTest()} disabled={isBusy}>
                    <Play className="h-4 w-4" aria-hidden="true" />
                    {status === 'completed' ? 'Run again' : 'Start test'}
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>

          <Card className="glass">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">Throughput</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid gap-3 sm:grid-cols-2">
                <ThroughputMetric label="Download" color="bg-emerald-500" value={isRunning && direction === 'download' ? downloadLive ?? downloadMbps : downloadMbps} live={isRunning && direction === 'download'} stats={downloadStats} />
                <ThroughputMetric label="Upload" color="bg-blue-500" value={isRunning && direction === 'upload' ? uploadLive ?? uploadMbps : uploadMbps} live={isRunning && direction === 'upload'} stats={uploadStats} />
              </div>
              {isRunning && (
                <div className="mt-4 space-y-2" aria-label="Test progress">
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${progress}%`, transition: 'width 125ms linear' }} /></div>
                  <div className="flex justify-between text-[11px] text-muted-foreground">
                    <span>{direction} phase · {Math.min(settings.durationSeconds, Math.max(0, Math.floor(elapsedSeconds % settings.durationSeconds)))} of {settings.durationSeconds} sec</span>
                    <span>{Math.floor(elapsedSeconds)} sec</span>
                  </div>
                </div>
              )}
              {testError && <p className="mt-3 text-xs text-destructive" role="alert">{testError}</p>}
            </CardContent>
          </Card>

          <Card className="glass">
            <CardHeader className="flex-row items-center justify-between pb-3">
              <CardTitle className="text-sm">Latency</CardTitle>
              <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">ICMP</span>
            </CardHeader>
            <CardContent>
              <div className="grid gap-3 sm:grid-cols-3">
                <LatencyMetric icon={<Gauge className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />} label="Idle RTT" value={selectedServer?.pingMs ?? null} detail={selectedServer?.pingMs == null ? 'No baseline reply' : 'Baseline before load'} />
                <LatencyMetric icon={<Download className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />} label="Download RTT" value={phaseLatency.download.averageMs} detail={phaseLatencyDetails(phaseLatency.download, status === 'running' && activeLatencyPhase === 'download')} />
                <LatencyMetric icon={<Upload className="h-3.5 w-3.5 text-blue-500" aria-hidden="true" />} label="Upload RTT" value={phaseLatency.upload.averageMs} detail={phaseLatencyDetails(phaseLatency.upload, status === 'running' && activeLatencyPhase === 'upload')} />
              </div>
            </CardContent>
          </Card>

          <Card className="glass">
            <CardHeader className="flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm">Throughput over time</CardTitle>
              <div className="flex gap-3 text-[11px] text-muted-foreground">
                <span className="inline-flex items-center gap-1.5"><i className="h-2 w-2 rounded-full bg-emerald-500" />Download</span>
                <span className="inline-flex items-center gap-1.5"><i className="h-2 w-2 rounded-full bg-blue-500" />Upload</span>
              </div>
            </CardHeader>
            <CardContent className="h-64 pt-2">
              {chartPoints.length ? (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={chartPoints} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" className="stroke-border/50" />
                    <XAxis dataKey="seconds" type="number" domain={[0, settings.durationSeconds]} tickFormatter={(value: number) => `${value}s`} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                    <YAxis tickFormatter={(value: number) => `${value}`} unit=" Mbps" width={54} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                    <Tooltip content={(props) => <ThroughputTooltip active={props.active} label={props.label} points={chartPoints} />} />
                    <Line type="monotone" dataKey="downloadMbps" name="Download" stroke="#10b981" strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
                    <Line type="monotone" dataKey="uploadMbps" name="Upload" stroke="#3b82f6" strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              ) : (
                <div className="grid h-full place-items-center rounded-lg border-t border-border/60 text-center text-xs text-muted-foreground">
                  <span><Gauge className="mx-auto mb-2 h-5 w-5 opacity-60" />Start a test to collect throughput samples.</span>
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <aside className="space-y-4">
          <Card className="glass">
            <CardHeader className="flex-row items-center justify-between pb-2">
              <CardTitle className="text-sm">iPerf settings</CardTitle>
              <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Per run</span>
            </CardHeader>
            <CardContent className="space-y-3">
              <Field label="Transport">
                <select className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" value={settings.protocol} disabled={isBusy} onChange={(event) => setSettings((current) => ({ ...current, protocol: event.target.value as SpeedtestProtocol }))}>
                  <option value="tcp">TCP</option>
                  <option value="udp">UDP</option>
                </select>
              </Field>
              <Field label="Direction">
                <select className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" value={settings.direction} disabled={isBusy} onChange={(event) => setSettings((current) => ({ ...current, direction: event.target.value as SpeedtestDirection }))}>
                  <option value="both">Download + upload</option>
                  <option value="download">Download only</option>
                  <option value="upload">Upload only</option>
                </select>
              </Field>
              {settings.protocol === 'udp' && (
                <Field label="UDP target rate">
                  <div className="flex items-center gap-2"><Input type="number" min={1} max={1000} value={settings.udpBitrateMbps} disabled={isBusy} onChange={(event) => setSettings((current) => ({ ...current, udpBitrateMbps: Number(event.target.value) }))} aria-label="UDP target rate in megabits per second" /><span className="text-xs text-muted-foreground">Mbps</span></div>
                  <span className="text-[10px] text-muted-foreground">A target cap helps avoid overloading a public server.</span>
                </Field>
              )}
              <div className="grid grid-cols-2 gap-3">
                <Field label="Duration per direction">
                  <div className="flex items-center gap-2"><Input type="number" min={3} max={60} value={settings.durationSeconds} disabled={isBusy} onChange={(event) => setSettings((current) => ({ ...current, durationSeconds: Number(event.target.value) }))} aria-label="Test duration in seconds" /><span className="text-xs text-muted-foreground">sec</span></div>
                </Field>
                <Field label="Parallel streams">
                  <Input type="number" min={1} max={16} value={settings.parallelStreams} disabled={isBusy} onChange={(event) => setSettings((current) => ({ ...current, parallelStreams: Number(event.target.value) }))} aria-label="Number of parallel streams" />
                </Field>
              </div>
              {isRunning ? (
                <Button type="button" variant="secondary" className="w-full" onClick={() => void stopTest()}><Square className="h-3.5 w-3.5 fill-current" />Stop test</Button>
              ) : status === 'starting' ? (
                <Button type="button" variant="secondary" className="w-full" disabled><RefreshCw className="h-3.5 w-3.5 animate-spin" />Starting…</Button>
              ) : selectedServer ? (
                <Button type="button" className="w-full" onClick={() => void startTest()}><Play className="h-3.5 w-3.5" />{status === 'completed' ? 'Run another test' : 'Start test'}</Button>
              ) : (
                <Button type="button" variant="outline" className="w-full" onClick={() => void openServerPicker()}><RefreshCw className="h-3.5 w-3.5" />{status === 'completed' ? 'Run another test' : 'Choose server'}</Button>
              )}
            </CardContent>
          </Card>

          {selectedServer && (
            <Card className="glass">
              <CardHeader className="flex-row items-center gap-2 pb-2"><Wifi className="h-4 w-4 text-emerald-500" /><CardTitle className="text-sm">Selected server</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-xs">
                <p className="break-all font-medium">{selectedServer.host}</p>
                <p className="text-muted-foreground">Ports {selectedServer.ports.length > 1 ? `${selectedServer.ports[0]}–${selectedServer.ports[selectedServer.ports.length - 1]}` : selectedServer.ports[0]}</p>
                {selectedServer.options && <p className="text-muted-foreground">Advertised options: {selectedServer.options}</p>}
                {status === 'completed' && <p className="inline-flex items-center gap-1.5 text-emerald-500"><CheckCircle2 className="h-3.5 w-3.5" />Test completed</p>}
              </CardContent>
            </Card>
          )}
        </aside>
      </div>

      {serversOpen && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/55 p-4" onClick={() => setServersOpen(false)}>
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="speedtest-server-dialog-title"
            aria-describedby="speedtest-server-dialog-description"
            className="flex max-h-[min(650px,90vh)] w-full max-w-2xl flex-col rounded-xl border border-border bg-card p-4 shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="flex items-start justify-between gap-4">
              <div>
                <h3 id="speedtest-server-dialog-title" className="text-base font-semibold">Choose a nearby server</h3>
                <p id="speedtest-server-dialog-description" className="mt-1 text-xs text-muted-foreground">Sorted by Windows ICMP round-trip time. Selecting a server only chooses it; start the test when you’re ready.</p>
              </div>
              <Button variant="ghost" size="icon" aria-label="Close server selection" onClick={() => setServersOpen(false)}><X className="h-4 w-4" /></Button>
            </header>
            <label className="relative mt-4 block">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input type="search" value={serverSearch} onChange={(event) => setServerSearch(event.target.value)} placeholder="Search servers, locations, or providers" aria-label="Search iPerf servers" className="pl-9" />
            </label>
            {scanProgress.total > 0 && (
              <div className="mt-4" aria-live="polite">
                <div className="mb-1.5 flex justify-between text-[11px] text-muted-foreground"><span>Pinging servers</span><span>{scanProgress.completed} / {scanProgress.total}</span></div>
                <div className="h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary transition-[width] duration-200" style={{ width: `${scanProgress.total ? scanProgress.completed / scanProgress.total * 100 : 0}%` }} /></div>
              </div>
            )}
            {scanError ? (
              <div className="mt-4 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-xs text-destructive" role="alert">
                <p>{scanError}</p>
                <Button type="button" size="sm" variant="outline" className="mt-3" onClick={() => void openServerPicker()}>Try again</Button>
              </div>
            ) : rankedServers.length ? visibleServers.length ? (
              <div className="mt-4 min-h-0 space-y-2 overflow-y-auto pr-1" aria-label="Servers ranked by ping">
                {visibleServers.map((server) => (
                  <button key={`${server.host}:${server.ports.join(',')}`} type="button" className="grid w-full grid-cols-[minmax(0,1fr)_70px] items-center gap-3 rounded-lg border border-border bg-background/40 px-3 py-2.5 text-left transition-colors hover:border-primary/50 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => void selectServer(server)}>
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-semibold">{server.host}</span>
                      <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">{serverDescription(server)} · ports {server.ports[0]}{server.ports.length > 1 ? `–${server.ports[server.ports.length - 1]}` : ''}</span>
                    </span>
                    <span className={`text-right text-xs font-semibold tabular-nums ${server.pingMs == null ? 'text-muted-foreground' : 'text-emerald-500'}`}>
                      {server.pingMs == null ? 'Unavailable' : `${server.pingMs} ms`}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="mt-4 rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">No servers match this search.</div>
            ) : status === 'scanning' ? (
              <div className="grid min-h-36 place-items-center text-center text-xs text-muted-foreground">
                <span><RefreshCw className="mx-auto mb-2 h-5 w-5 animate-spin" />Loading the server list and measuring ping…</span>
              </div>
            ) : (
              <div className="mt-4 rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">No servers found. Check your server list URL in Settings and try again.</div>
            )}
            {!scanError && rankedServers.length > 0 && <p className="mt-3 shrink-0 text-[10px] text-muted-foreground">Servers that do not respond to ICMP stay selectable at the bottom.</p>}
          </section>
        </div>
      )}
    </section>
  );
}

function LatencyMetric({ icon, label, value, detail }: { icon: ReactNode; label: string; value: number | null; detail: string }) {
  return (
    <div className="rounded-lg bg-muted/40 px-3 py-3">
      <p className="flex items-center gap-2 text-[11px] font-medium text-muted-foreground">{icon}{label}</p>
      <p className="mt-1.5 font-mono text-xl font-semibold tabular-nums">{formatLatency(value)}</p>
      <p className="mt-1 text-[10px] leading-4 text-muted-foreground">{detail}</p>
    </div>
  );
}

function ThroughputMetric({ label, color, value, live, stats }: { label: string; color: string; value: number | null; live: boolean; stats: ThroughputStats }) {
  return (
    <div className="rounded-lg bg-muted/40 px-3 py-3">
      <p className="flex items-center gap-2 text-[11px] text-muted-foreground"><i className={`h-2 w-2 rounded-full ${color}`} />{label}{live ? <span className="text-emerald-500">· live</span> : null}</p>
      <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums">
        {formatSpeed(value)}<span className="ml-1.5 text-xs font-normal text-muted-foreground">Mbps</span>
      </p>
      <div className="mt-2 grid grid-cols-3 gap-2 border-t border-border/60 pt-2">
        {([['Min', stats.min], ['Avg', stats.average], ['Max', stats.max]] as const).map(([labelText, metricValue]) => (
          <div key={labelText}>
            <p className="text-[9px] uppercase tracking-wide text-muted-foreground">{labelText}</p>
            <p className="mt-0.5 font-mono text-xs font-medium tabular-nums">{formatSpeed(metricValue)} <span className="text-[9px] font-normal text-muted-foreground">Mbps</span></p>
          </div>
        ))}
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="flex flex-col gap-1.5 text-xs"><span className="text-muted-foreground">{label}</span>{children}</label>;
}
