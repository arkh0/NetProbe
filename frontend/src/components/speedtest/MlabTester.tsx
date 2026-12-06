import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Activity, CheckCircle2, Download, Gauge, Globe2, MapPin, Play, RefreshCw, Server, Square, Upload } from 'lucide-react';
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
import { locateMlabServers, pingWindowsHost, pollMlabTest, selectMlabServer, startMlabTest, stopMlabTest } from '@/lib/desktop';
import type { MlabDirection, MlabEvent, MlabServer, MlabTestSettings } from '@/types';

type MlabStatus = 'ready' | 'locating' | 'starting' | 'running' | 'completed' | 'error' | 'cancelled';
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

function formatSpeed(value: number | null) {
  if (value == null || !Number.isFinite(value)) return '—';
  return value >= 100 ? value.toFixed(0) : value.toFixed(1);
}

function labelFor(status: MlabStatus, direction: string) {
  if (status === 'locating') return 'Finding nearest server';
  if (status === 'starting') return 'Starting NDT7';
  if (status === 'running') return direction ? `${direction} running` : 'NDT7 running';
  if (status === 'completed') return 'Complete';
  if (status === 'error') return 'Test error';
  if (status === 'cancelled') return 'Stopped';
  return 'Ready';
}

export function MlabTester() {
  const [status, setStatus] = useState<MlabStatus>('ready');
  const [servers, setServers] = useState<MlabServer[]>([]);
  const [server, setServer] = useState<MlabServer | null>(null);
  const [serverPings, setServerPings] = useState<Record<string, number | null>>({});
  const [settings, setSettings] = useState<MlabTestSettings>({ direction: 'both', durationSeconds: 10 });
  const [serverSelectionBusy, setServerSelectionBusy] = useState(false);
  const [pingMs, setPingMs] = useState<number | null>(null);
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [direction, setDirection] = useState('');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [downloadMbps, setDownloadMbps] = useState<number | null>(null);
  const [uploadMbps, setUploadMbps] = useState<number | null>(null);
  const [downloadLive, setDownloadLive] = useState<number | null>(null);
  const [uploadLive, setUploadLive] = useState<number | null>(null);
  const [points, setPoints] = useState<ThroughputPoint[]>([]);
  const [activeLatencyPhase, setActiveLatencyPhase] = useState<TestPhase | null>(null);
  const [phaseLatency, setPhaseLatency] = useState<Record<TestPhase, PhaseLatencyStats>>(() => emptyPhaseLatencyStats());
  const [error, setError] = useState('');
  const firstSampleSeconds = useRef<{ download: number | null; upload: number | null }>({ download: null, upload: null });
  const phaseLatencySamples = useRef<Record<TestPhase, number[]>>({ download: [], upload: [] });
  const phaseLatencyAttempts = useRef<Record<TestPhase, number>>({ download: 0, upload: 0 });

  function resetPhaseLatency() {
    phaseLatencySamples.current = { download: [], upload: [] };
    phaseLatencyAttempts.current = { download: 0, upload: 0 };
    setPhaseLatency(emptyPhaseLatencyStats());
    setActiveLatencyPhase(null);
  }

  const applyEvent = useCallback((event: MlabEvent) => {
    if (event.direction) setDirection(event.direction);
    if (event.elapsedSeconds != null) setElapsedSeconds(event.elapsedSeconds);
    if ((event.status === 'phase' || event.status === 'interval') && (event.direction === 'download' || event.direction === 'upload')) {
      setActiveLatencyPhase(event.direction);
    }
    if (['phase-complete', 'completed', 'error', 'cancelled'].includes(event.status)) setActiveLatencyPhase(null);
    if (event.status === 'connecting' || event.status === 'phase' || event.status === 'interval' || event.status === 'phase-complete') {
      setStatus('running');
    }
    if (event.status === 'interval' && event.direction && event.throughputMbps != null) {
      const key = event.direction === 'download' ? 'downloadMbps' : 'uploadMbps';
      const elapsed = event.elapsedSeconds ?? 0;
      const phaseOffset = settings.direction === 'both' && event.direction === 'upload'
        ? settings.durationSeconds
        : 0;
      const directionKey = event.direction === 'download' ? 'download' : 'upload';
      const phaseSeconds = Math.max(0, elapsed - phaseOffset);
      if (firstSampleSeconds.current[directionKey] == null) firstSampleSeconds.current[directionKey] = phaseSeconds;
      const firstSample = firstSampleSeconds.current[directionKey] ?? 0;
      const sampleSpan = Math.max(0.001, settings.durationSeconds - firstSample);
      const second = Math.min(settings.durationSeconds, Math.max(0, (phaseSeconds - firstSample) * settings.durationSeconds / sampleSpan));
      if (event.direction === 'download') setDownloadLive(event.throughputMbps);
      else setUploadLive(event.throughputMbps);
      setPoints((current) => {
        const index = current.findIndex((point) => Math.abs(point.seconds - second) < 0.12);
        if (index < 0) return [...current, { seconds: second, [key]: event.throughputMbps } as ThroughputPoint]
          .sort((left, right) => left.seconds - right.seconds);
        const updated = current.slice();
        updated[index] = { ...updated[index], [key]: event.throughputMbps };
        return updated;
      });
    }
    if (event.status === 'phase-complete' && event.direction && event.throughputMbps != null) {
      if (event.direction === 'download') setDownloadMbps(event.throughputMbps);
      else setUploadMbps(event.throughputMbps);
    }
    if (event.status === 'completed') {
      setStatus('completed');
      setDownloadMbps(event.downloadMbps ?? null);
      setUploadMbps(event.uploadMbps ?? null);
      setError('');
    }
    if (event.status === 'error') {
      setStatus('error');
      setError(event.message || 'The M-Lab test could not be completed.');
    }
    if (event.status === 'cancelled') {
      setStatus('cancelled');
      setError('');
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
        const result = await pollMlabTest(runId!);
        if (disposed) return;
        for (const event of result.events) {
          if (event.runId !== runId) continue;
          applyEvent(event);
          if (['completed', 'error', 'cancelled'].includes(event.status)) sawTerminalEvent = true;
        }
        if (result.finished) {
          if (!sawTerminalEvent) {
            setStatus('error');
            setError('The M-Lab connection ended without a final result. Locate a server and try again.');
          }
          setActiveRunId(null);
        }
      } catch (cause) {
        if (disposed) return;
        setStatus('error');
        setError(cause instanceof Error ? cause.message : 'Could not read M-Lab test progress.');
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
  }, [activeRunId, applyEvent]);

  useEffect(() => {
    const host = server?.host;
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
  }, [activeLatencyPhase, server?.host, status]);

  async function locateServer() {
    setStatus('locating');
    setError('');
    setPingMs(null);
    resetPhaseLatency();
    try {
      const results = await locateMlabServers();
      if (!results.length) throw new Error('M-Lab did not return any nearby NDT7 servers.');
      const pings = await Promise.all(results.map(async (candidate) => {
        const ping = await pingWindowsHost(candidate.host, 1_500);
        return [candidate.id, ping?.status === 'success' ? ping.latency : null] as const;
      }));
      const measured = Object.fromEntries(pings);
      const best = [...results].sort((left, right) => {
        const leftPing = measured[left.id];
        const rightPing = measured[right.id];
        if (leftPing == null && rightPing != null) return 1;
        if (leftPing != null && rightPing == null) return -1;
        return (leftPing ?? Number.MAX_SAFE_INTEGER) - (rightPing ?? Number.MAX_SAFE_INTEGER)
          || left.host.localeCompare(right.host);
      })[0];
      const selected = await selectMlabServer(best.id);
      setServers(results);
      setServerPings(measured);
      setServer(selected);
      setPingMs(measured[selected.id] ?? null);
      setStatus('ready');
    } catch (cause) {
      setStatus('error');
      setError(cause instanceof Error ? cause.message : 'Could not find an M-Lab server.');
    }
  }

  async function changeServer(serverId: string) {
    setServerSelectionBusy(true);
    setError('');
    setPingMs(null);
    resetPhaseLatency();
    try {
      const selected = await selectMlabServer(serverId);
      setServer(selected);
      let latency = serverPings[selected.id];
      if (latency === undefined) {
        const ping = await pingWindowsHost(selected.host, 1_500);
        latency = ping?.status === 'success' ? ping.latency : null;
        setServerPings((current) => ({ ...current, [selected.id]: latency }));
      }
      setPingMs(latency ?? null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not select the M-Lab server.');
    } finally {
      setServerSelectionBusy(false);
    }
  }

  async function startTest() {
    if (!server || status === 'starting' || status === 'running') return;
    setStatus('starting');
    setDirection('Connecting');
    setError('');
    setElapsedSeconds(0);
    setDownloadMbps(null);
    setUploadMbps(null);
    setDownloadLive(null);
    setUploadLive(null);
    setPoints([]);
    firstSampleSeconds.current = { download: null, upload: null };
    resetPhaseLatency();
    try {
      setActiveRunId(await startMlabTest(settings));
    } catch (cause) {
      setStatus('error');
      setError(cause instanceof Error ? cause.message : 'Could not start the M-Lab test.');
    }
  }

  async function stopTest() {
    try {
      await stopMlabTest();
    } catch (cause) {
      setStatus('error');
      setError(cause instanceof Error ? cause.message : 'Could not stop the M-Lab test.');
    }
  }

  const busy = status === 'starting' || status === 'running';
  const isRunning = status === 'running';
  const totalDurationSeconds = settings.durationSeconds * (settings.direction === 'both' ? 2 : 1);
  const progress = Math.min(100, elapsedSeconds / totalDurationSeconds * 100);
  const serverLocation = [server?.city, server?.country].filter(Boolean).join(', ');
  const serverChoices = [...servers].sort((left, right) => {
    const leftPing = serverPings[left.id];
    const rightPing = serverPings[right.id];
    if (leftPing == null && rightPing == null) return left.host.localeCompare(right.host);
    if (leftPing == null) return 1;
    if (rightPing == null) return -1;
    return leftPing - rightPing;
  });
  const downloadStats = summarizeThroughput(points, 'downloadMbps', downloadMbps);
  const uploadStats = summarizeThroughput(points, 'uploadMbps', uploadMbps);

  return (
    <section className="space-y-4" aria-labelledby="mlab-heading">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="mlab-heading" className="text-xl font-semibold tracking-tight">M-Lab speedtest</h2>
          <p className="mt-1 text-sm text-muted-foreground">Measure download and upload with Measurement Lab’s NDT7 protocol.</p>
        </div>
        <Badge variant={status === 'running' || status === 'completed' ? 'success' : status === 'error' ? 'destructive' : 'secondary'} className="mt-1 gap-2 px-3 py-1.5">
          <span className={`h-2 w-2 rounded-full ${status === 'running' ? 'animate-pulse bg-emerald-400' : status === 'completed' ? 'bg-emerald-400' : status === 'error' ? 'bg-destructive-foreground' : 'bg-muted-foreground'}`} />
          {labelFor(status, direction)}
        </Badge>
      </header>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.8fr)_minmax(270px,0.85fr)]">
        <div className="space-y-4">
          <Card className="glass">
            <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-4">
              <div className="min-w-0">
                <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Selected M-Lab server</p>
                <p className="mt-1 truncate text-base font-semibold">{server?.host ?? 'No server located'}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {server ? serverLocation || 'Location unavailable' : 'Locate a nearby NDT7 server before starting a test.'}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={() => void locateServer()} disabled={busy || status === 'locating'}>
                  {status === 'locating' ? <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" /> : <MapPin className="h-4 w-4" aria-hidden="true" />}
                  {server ? 'Refresh server list' : 'Find nearest server'}
                </Button>
                {server && <Button type="button" onClick={() => void startTest()} disabled={busy || status === 'locating'}><Play className="h-4 w-4" aria-hidden="true" />{status === 'completed' ? 'Run again' : 'Start test'}</Button>}
              </div>
            </CardContent>
          </Card>

          <Card className="glass">
            <CardHeader className="flex-row items-center justify-between gap-3 pb-3">
              <CardTitle className="text-sm">Throughput</CardTitle>
              <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">NDT7 · TCP</span>
            </CardHeader>
            <CardContent>
              <div className="grid gap-3 sm:grid-cols-2">
                <Metric label="Download" color="bg-emerald-500" value={busy && direction === 'download' ? downloadLive ?? downloadMbps : downloadMbps} live={busy && direction === 'download'} stats={downloadStats} />
                <Metric label="Upload" color="bg-blue-500" value={busy && direction === 'upload' ? uploadLive ?? uploadMbps : uploadMbps} live={busy && direction === 'upload'} stats={uploadStats} />
              </div>
              {busy && <div className="mt-4 space-y-2" aria-label="Test progress">
                <div className="h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{ width: `${progress}%`, transition: 'width 125ms linear' }} /></div>
                <div className="flex justify-between text-[11px] text-muted-foreground"><span>{direction || 'Connecting'} phase · up to {settings.durationSeconds} sec</span><span>{Math.floor(elapsedSeconds)} / {totalDurationSeconds} sec</span></div>
              </div>}
              {error && <p className="mt-3 text-xs text-destructive" role="alert">{error}</p>}
            </CardContent>
          </Card>

          <Card className="glass">
            <CardHeader className="flex-row items-center justify-between pb-3">
              <CardTitle className="text-sm">Latency</CardTitle>
              <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">ICMP</span>
            </CardHeader>
            <CardContent>
              <div className="grid gap-3 sm:grid-cols-3">
                <LatencyMetric icon={<Gauge className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />} label="Idle RTT" value={pingMs} detail={pingMs == null ? 'No baseline reply' : 'Baseline before load'} />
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
              {points.length ? (
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={points} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" className="stroke-border/50" />
                    <XAxis dataKey="seconds" type="number" domain={[0, settings.durationSeconds]} tickFormatter={(value: number) => `${value.toFixed(0)}s`} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                    <YAxis tickFormatter={(value: number) => `${value}`} unit=" Mbps" width={54} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                    <Tooltip content={(props) => <ThroughputTooltip active={props.active} label={props.label} points={points} />} />
                    <Line type="monotone" dataKey="downloadMbps" name="Download" stroke="#10b981" strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
                    <Line type="monotone" dataKey="uploadMbps" name="Upload" stroke="#3b82f6" strokeWidth={2} dot={false} connectNulls={false} isAnimationActive={false} />
                  </LineChart>
                </ResponsiveContainer>
              ) : (
                <div className="grid h-full place-items-center rounded-lg border-t border-border/60 text-center text-xs text-muted-foreground"><span><Activity className="mx-auto mb-2 h-5 w-5 opacity-60" />Start a test to collect throughput samples.</span></div>
              )}
            </CardContent>
          </Card>
        </div>

        <aside className="space-y-4">
          <Card className="glass">
            <CardHeader className="flex-row items-center justify-between pb-2"><CardTitle className="text-sm">NDT7 test</CardTitle><Globe2 className="h-4 w-4 text-primary" aria-hidden="true" /></CardHeader>
            <CardContent className="space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <Fact label="Transport" value="TCP over TLS" />
                <Fact label="Protocol" value="NDT7" />
                <Fact label="Duration" value={`Up to ${totalDurationSeconds} sec`} />
              </div>
              {isRunning ? (
                <Button type="button" variant="secondary" className="w-full" onClick={() => void stopTest()}><Square className="h-3.5 w-3.5 fill-current" />Stop test</Button>
              ) : status === 'starting' ? (
                <Button type="button" variant="secondary" className="w-full" disabled><RefreshCw className="h-3.5 w-3.5 animate-spin" />Starting…</Button>
              ) : server ? (
                <Button type="button" className="w-full" onClick={() => void startTest()} disabled={status === 'locating'}><Play className="h-3.5 w-3.5" />{status === 'completed' ? 'Run another test' : 'Start test'}</Button>
              ) : (
                <Button type="button" variant="outline" className="w-full" onClick={() => void locateServer()} disabled={status === 'locating'}><MapPin className="h-3.5 w-3.5" />Find nearest server</Button>
              )}
              <p className="text-[10px] leading-relaxed text-muted-foreground">M-Lab collects NDT test measurements for its research dataset. The test sends throughput data to the selected M-Lab server.</p>
            </CardContent>
          </Card>

          <Card className="glass">
            <CardHeader className="flex-row items-center justify-between pb-2"><CardTitle className="text-sm">Test settings</CardTitle><span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">NDT7</span></CardHeader>
            <CardContent className="space-y-3">
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="text-muted-foreground">M-Lab server</span>
                <select className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" value={server?.id ?? ''} disabled={busy || serverSelectionBusy || servers.length === 0} onChange={(event) => void changeServer(event.target.value)} aria-label="Choose M-Lab server">
                  {serverChoices.length === 0 ? <option value="">Find servers first</option> : serverChoices.map((candidate) => <option key={candidate.id} value={candidate.id}>{serverPings[candidate.id] == null ? '— ms' : `${serverPings[candidate.id]} ms`} · {candidate.host}{candidate.city || candidate.country ? ` · ${[candidate.city, candidate.country].filter(Boolean).join(', ')}` : ''}</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="text-muted-foreground">Directions</span>
                <select className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" value={settings.direction} disabled={busy} onChange={(event) => setSettings((current) => ({ ...current, direction: event.target.value as MlabDirection }))}>
                  <option value="both">Download + upload</option>
                  <option value="download">Download only</option>
                  <option value="upload">Upload only</option>
                </select>
              </label>
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="text-muted-foreground">Duration per direction · maximum 10 sec</span>
                <Input type="number" min={1} max={10} step={1} value={settings.durationSeconds} disabled={busy} aria-label="M-Lab duration in seconds" onChange={(event) => {
                  const value = Number(event.target.value);
                  if (Number.isFinite(value)) setSettings((current) => ({ ...current, durationSeconds: Math.max(1, Math.min(10, Math.round(value))) }));
                }} />
              </label>
              <p className="text-[10px] leading-relaxed text-muted-foreground">NDT7 uses one TCP connection per direction. Servers may end a phase early when the result is stable.</p>
            </CardContent>
          </Card>

          {server && (
            <Card className="glass">
              <CardHeader className="flex-row items-center gap-2 pb-2"><Server className="h-4 w-4 text-primary" /><CardTitle className="text-sm">Selected server</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-xs">
                <p className="break-all font-medium">{server.host}</p>
                <p className="text-muted-foreground">{serverLocation || 'Location unavailable'}</p>
                {status === 'completed' && <p className="inline-flex items-center gap-1.5 text-emerald-500"><CheckCircle2 className="h-3.5 w-3.5" />Test completed</p>}
              </CardContent>
            </Card>
          )}
        </aside>
      </div>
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

function Metric({ label, color, value, live, stats }: { label: string; color: string; value: number | null; live: boolean; stats: ThroughputStats }) {
  return (
    <div className="rounded-lg bg-muted/40 px-3 py-3">
      <p className="flex items-center gap-2 text-[11px] text-muted-foreground"><i className={`h-2 w-2 rounded-full ${color}`} />{label}{live && <span className="text-emerald-500">· live</span>}</p>
      <p className="mt-1.5 font-mono text-2xl font-semibold tabular-nums">{formatSpeed(value)}<span className="ml-1.5 text-xs font-normal text-muted-foreground">Mbps</span></p>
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

function Fact({ label, value }: { label: string; value: string }) {
  return <div className="rounded-md border border-border/70 bg-background/40 p-2"><p className="text-[10px] text-muted-foreground">{label}</p><p className="mt-0.5 font-medium">{value}</p></div>;
}
