import type { DnsResult, DnsServerProbeResult, IcmpResult, IperfServer, MlabPollResult, MlabServer, MlabTestSettings, SpeedtestPollResult, SpeedtestSettings } from '@/types';
import { dnsServerIcmpHost } from '@/lib/dnsServer';

interface DesktopApi {
  core: { invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> };
}

interface WifiLink {
  frequencyMhz?: number;
  bandwidthMhz?: number;
  rssiDbm?: number;
}

interface WifiConnection {
  standard?: string;
  generation?: string;
  channel?: number;
  band?: string;
  signal?: number;
  ssid?: string;
  bssid?: string;
  security?: string;
  multiLink: boolean;
  links: WifiLink[];
}

export interface WindowsConnection {
  online: boolean;
  interfaceType?: string;
  adapter?: string;
  rxMbps?: number;
  txMbps?: number;
  rxLinkMbps?: number;
  txLinkMbps?: number;
  wifi?: WifiConnection;
}

const desktop = typeof window === 'undefined'
  ? undefined
  : (window as Window & { __TAURI__?: DesktopApi }).__TAURI__;

export const isDesktop = desktop !== undefined;

export function readWindowsConnection() {
  return desktop?.core.invoke<WindowsConnection>('connection_snapshot');
}

export function pingWindowsTarget(url: string, timeoutMs: number) {
  if (!desktop) return;
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  return desktop.core.invoke<IcmpResult>('icmp_probe', { host, timeoutMs }).catch(
    (): IcmpResult => ({ latency: null, status: 'error', error: 'Windows ICMP probe failed' })
  );
}

export function pingWindowsHost(host: string, timeoutMs: number) {
  return desktop?.core.invoke<IcmpResult>('icmp_probe', { host, timeoutMs }).catch(
    (): IcmpResult => ({ latency: null, status: 'error', error: 'Windows ICMP probe failed' })
  );
}

export function fetchIperfServers(sourceUrl: string) {
  if (!desktop) return Promise.reject(new Error('Speedtest is available in the Windows desktop app.'));
  return desktop.core.invoke<IperfServer[]>('fetch_iperf_servers', { sourceUrl });
}

export function startIperfTest(server: IperfServer, settings: SpeedtestSettings) {
  if (!desktop) return Promise.reject(new Error('Speedtest is available in the Windows desktop app.'));
  return desktop.core.invoke<string>('start_iperf_test', { server, settings });
}

export function pollIperfTest(runId: string) {
  if (!desktop) return Promise.reject(new Error('Speedtest is available in the Windows desktop app.'));
  return desktop.core.invoke<SpeedtestPollResult>('poll_iperf_test', { runId });
}

export function stopIperfTest() {
  if (!desktop) return Promise.resolve();
  return desktop.core.invoke<void>('stop_iperf_test');
}

export function locateMlabServers() {
  if (!desktop) return Promise.reject(new Error('M-Lab speedtest is available in the Windows desktop app.'));
  return desktop.core.invoke<MlabServer[]>('locate_mlab_servers');
}

export function selectMlabServer(serverId: string) {
  if (!desktop) return Promise.reject(new Error('M-Lab speedtest is available in the Windows desktop app.'));
  return desktop.core.invoke<MlabServer>('select_mlab_server', { serverId });
}

export function startMlabTest(settings: MlabTestSettings) {
  if (!desktop) return Promise.reject(new Error('M-Lab speedtest is available in the Windows desktop app.'));
  return desktop.core.invoke<string>('start_mlab_test', { settings });
}

export function pollMlabTest(runId: string) {
  if (!desktop) return Promise.reject(new Error('M-Lab speedtest is available in the Windows desktop app.'));
  return desktop.core.invoke<MlabPollResult>('poll_mlab_test', { runId });
}

export function stopMlabTest() {
  if (!desktop) return Promise.resolve();
  return desktop.core.invoke<void>('stop_mlab_test');
}

export function resolveWindowsTarget(url: string) {
  if (!desktop) return;
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  return desktop.core.invoke<DnsResult>('dns_probe', { host }).catch(
    (): DnsResult => ({ latency: null, status: 'error', error: 'Windows DNS lookup failed' })
  );
}

export function queryDnsServer(server: string, timeoutMs: number, queryName: string) {
  if (!desktop) return;
  return desktop.core.invoke<DnsServerProbeResult>('dns_server_probe', { server, timeoutMs, queryName }).catch(
    (): DnsServerProbeResult => ({
      latency: null,
      status: 'error',
      error: 'DNS server query failed',
    })
  );
}

export function pingDnsServer(server: string, timeoutMs: number) {
  if (!desktop) return;
  const host = dnsServerIcmpHost(server);
  if (!host) {
    return Promise.resolve<IcmpResult>({
      latency: null,
      status: 'skipped',
      error: 'This DNS endpoint stamp does not expose a pingable server address',
    });
  }
  return desktop.core.invoke<IcmpResult>('icmp_probe', { host, timeoutMs }).catch(
    (): IcmpResult => ({ latency: null, status: 'error', error: 'ICMP probe failed' })
  );
}
