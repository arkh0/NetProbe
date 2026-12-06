/** Core domain types for NetProbe */

export type ProbeStatus = 'success' | 'timeout' | 'error' | 'aborted' | 'offline';

export type HealthStatus = 'excellent' | 'good' | 'moderate' | 'poor' | 'offline' | 'unknown';

/** Probe interval in milliseconds (user-editable; presets are suggestions only) */
export type IntervalOption = number;

/** Probe timeout in milliseconds (user-editable) */
export type TimeoutOption = number;

/** Max samples retained in history (user-editable) */
export type HistoryLimit = number;

export type ThemeMode = 'dark' | 'light' | 'oled' | 'system';

export type SpeedtestProtocol = 'tcp' | 'udp';
export type SpeedtestDirection = 'both' | 'download' | 'upload';

export interface IperfServer {
  host: string;
  ports: number[];
  provider: string;
  country: string;
  site: string;
  options: string;
}

export interface SpeedtestSettings {
  protocol: SpeedtestProtocol;
  direction: SpeedtestDirection;
  durationSeconds: number;
  parallelStreams: number;
  udpBitrateMbps: number;
}

export interface SpeedtestEvent {
  runId: string;
  status: 'running' | 'phase' | 'interval' | 'phase-complete' | 'completed' | 'error' | 'cancelled' | string;
  direction?: 'download' | 'upload';
  throughputMbps?: number;
  averageMbps?: number;
  elapsedSeconds?: number;
  downloadMbps?: number;
  uploadMbps?: number;
  message?: string;
}

export interface SpeedtestPollResult {
  events: SpeedtestEvent[];
  finished: boolean;
}

export interface MlabServer {
  id: string;
  host: string;
  city?: string;
  country?: string;
}

export type MlabDirection = 'both' | 'download' | 'upload';

export interface MlabTestSettings {
  direction: MlabDirection;
  durationSeconds: number;
}

export interface MlabEvent {
  runId: string;
  status: 'connecting' | 'phase' | 'interval' | 'phase-complete' | 'completed' | 'error' | 'cancelled' | string;
  direction?: 'download' | 'upload';
  throughputMbps?: number;
  elapsedSeconds?: number;
  downloadMbps?: number;
  uploadMbps?: number;
  message?: string;
}

export interface MlabPollResult {
  events: MlabEvent[];
  finished: boolean;
}

export const CHART_TIME_RANGES = [
  { value: 60_000, label: '1 min', shortLabel: '1m', durationMs: 60_000 },
  { value: 5 * 60_000, label: '5 min', shortLabel: '5m', durationMs: 5 * 60_000 },
  { value: 10 * 60_000, label: '10 min', shortLabel: '10m', durationMs: 10 * 60_000 },
  { value: 30 * 60_000, label: '30 min', shortLabel: '30m', durationMs: 30 * 60_000 },
  { value: 60 * 60_000, label: '1 hour', shortLabel: '1h', durationMs: 60 * 60_000 },
  { value: 6 * 60 * 60_000, label: '6 hours', shortLabel: '6h', durationMs: 6 * 60 * 60_000 },
  { value: 24 * 60 * 60_000, label: '24 hours', shortLabel: '24h', durationMs: 24 * 60 * 60_000 },
  { value: 'all', label: 'All', shortLabel: 'All', durationMs: null },
] as const;

export type ChartTimeRange = number | 'all';

export interface IcmpResult {
  latency: number | null;
  status: 'success' | 'timeout' | 'error' | 'skipped';
  address?: string;
  ttl?: number;
  error?: string;
}

export interface DnsResult {
  latency: number | null;
  status: 'success' | 'error' | 'skipped';
  addresses?: string[];
  error?: string;
}

export interface DnsServerProbeResult {
  latency: number | null;
  status: 'success' | 'timeout' | 'error' | 'skipped';
  protocol?: 'UDP' | 'TCP' | 'DoT' | 'DoH' | 'DoH2' | 'DoH3' | 'DoQ' | 'DNSCrypt';
  server?: string;
  responseCode?: number;
  answerCount?: number;
  error?: string;
}

export interface DnsServerSample {
  id: string;
  timestamp: number;
  queryName?: string;
  dns?: DnsServerProbeResult;
  icmp?: IcmpResult;
}

export interface DnsServerMonitor {
  id: string;
  server: string;
  startedAt: number;
  results: DnsServerSample[];
}

export interface ProbeResult {
  id: string;
  timestamp: number;
  latency: number | null;
  status: ProbeStatus;
  error?: string;
  httpStatus?: number;
  redirected?: boolean;
  size?: number;
  icmp?: IcmpResult;
  dns?: DnsResult;
}

export interface ProbeStatistics {
  count: number;
  successCount: number;
  failureCount: number;
  timeoutCount: number;
  consecutiveFailures: number;
  longestOutageMs: number;
  current: number | null;
  average: number | null;
  median: number | null;
  min: number | null;
  max: number | null;
  p95: number | null;
  p99: number | null;
  jitter: number | null;
  packetLoss: number;
  successRate: number;
  stdDev: number | null;
  variance: number | null;
  ewma: number | null;
  rollingAvg: number | null;
  rollingMedian: number | null;
  monitoringDurationMs: number;
}

export interface MonitorConfig {
  id: string;
  target: string;
  normalizedUrl: string;
  interval: IntervalOption;
  timeout: TimeoutOption;
  historyLimit: HistoryLimit;
  warningThreshold: number;
  criticalThreshold: number;
  pauseWhenHidden: boolean;
  enabled: boolean;
  createdAt: number;
}

export interface MonitorState {
  config: MonitorConfig;
  results: ProbeResult[];
  /** Position of the first retained result in the current heatmap sequence. */
  historyStartIndex?: number;
  isRunning: boolean;
  isPaused: boolean;
  startedAt: number | null;
  lastProbeAt: number | null;
  stats: ProbeStatistics;
  health: HealthStatus;
}

export interface NetworkInfo {
  online: boolean;
  effectiveType?: string;
  downlink?: number;
  rtt?: number;
  saveData?: boolean;
  type?: string;
}

export interface BrowserInfo {
  userAgent: string;
  platform: string;
  language: string;
  cookieEnabled: boolean;
  hardwareConcurrency?: number;
  deviceMemory?: number;
  timezone: string;
}

export interface ConnectionInfo {
  protocol: string;
  secure: boolean;
  origin: string;
  currentPage: string;
  targetUrl: string;
  timeStarted: number | null;
  elapsedMs: number;
  browser: BrowserInfo;
  network: NetworkInfo;
}

export interface AlertThresholds {
  warningLatency: number;
  criticalLatency: number;
  packetLossWarning: number;
  packetLossCritical: number;
}

export interface AppSettings {
  theme: ThemeMode;
  dnsQueryName: string;
  dnsStackedCharts: boolean;
  defaultLatencySamples: string;
  dnsServers: string;
  speedtestServersUrl: string;
  alertThresholds: AlertThresholds;
  notificationsEnabled: boolean;
  wakeLockEnabled: boolean;
  defaultInterval: IntervalOption;
  defaultTimeout: TimeoutOption;
  defaultHistoryLimit: HistoryLimit;
  showSparklines: boolean;
  graphAnimation: boolean;
  reducedMotion: boolean;
}

export interface DashboardLayout {
  monitorOrder: string[];
  collapsedIds: string[];
}

export type LatencyBand =
  | 'excellent'
  | 'good'
  | 'moderate'
  | 'elevated'
  | 'high'
  | 'critical'
  | 'timeout';

export interface LatencyColorMap {
  band: LatencyBand;
  color: string;
  label: string;
  minMs: number;
  maxMs: number | null;
}
