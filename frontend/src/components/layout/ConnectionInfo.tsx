import { useEffect, useState } from 'react';
import type { NetworkInfo, BrowserInfo } from '@/types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Activity, Wifi, WifiOff } from 'lucide-react';
import { isDesktop, readWindowsConnection, type WindowsConnection } from '@/lib/desktop';

function getBrowserInfo(): BrowserInfo {
  return {
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    language: navigator.language,
    cookieEnabled: navigator.cookieEnabled,
    hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemory: (navigator as Navigator & { deviceMemory?: number }).deviceMemory,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

function getNetworkInfo(): NetworkInfo {
  const conn = (navigator as Navigator & {
    connection?: {
      effectiveType?: string;
      downlink?: number;
      rtt?: number;
      saveData?: boolean;
      type?: string;
    };
  }).connection;

  return {
    online: navigator.onLine,
    effectiveType: conn?.effectiveType,
    downlink: conn?.downlink,
    rtt: conn?.rtt,
    saveData: conn?.saveData,
    type: conn?.type,
  };
}

export function ConnectionInfo({ activityStatus }: { activityStatus?: 'Monitoring' | 'Paused' }) {
  const [network, setNetwork] = useState<NetworkInfo>(getNetworkInfo);
  const [browser] = useState<BrowserInfo>(getBrowserInfo);
  const [windows, setWindows] = useState<WindowsConnection | null>(null);
  const [samplingFailed, setSamplingFailed] = useState(false);

  useEffect(() => {
    if (isDesktop) {
      let stopped = false;
      let timer: number | undefined;
      const sample = async () => {
        try {
          const reading = await readWindowsConnection();
          if (!stopped && reading) {
            setWindows(reading);
            setSamplingFailed(false);
          }
        } catch {
          if (!stopped) setSamplingFailed(true);
        } finally {
          if (!stopped) timer = window.setTimeout(sample, 1000);
        }
      };
      void sample();
      return () => {
        stopped = true;
        window.clearTimeout(timer);
      };
    }

    const update = () => setNetwork(getNetworkInfo());
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    const conn = (navigator as Navigator & { connection?: EventTarget }).connection;
    conn?.addEventListener?.('change', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
      conn?.removeEventListener?.('change', update);
    };
  }, []);

  const online = isDesktop ? windows?.online === true : network.online;
  const status = isDesktop && samplingFailed ? 'Unavailable'
    : isDesktop && !windows ? 'Detecting…' : online ? 'Online' : 'Offline';
  const wifi = samplingFailed ? undefined : windows?.wifi;
  const adapterType = wifi?.generation ?? windows?.interfaceType;
  const radioDetails = wifi && ([
    ['Wi-Fi standard', wifi.standard],
    ['Network name', wifi.ssid],
    ['Access point', wifi.bssid],
    ['Security', wifi.security],
    ['Multi-link', wifi.multiLink ? 'Active' : undefined],
  ] as const).filter(([, value]) => value);

  return (
    <Card className="glass">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-sm">
          {status === 'Offline' ? (
            <WifiOff className="h-4 w-4 text-red-400" />
          ) : (
            <Wifi className={status === 'Online' ? 'h-4 w-4 text-emerald-400' : 'h-4 w-4 text-muted-foreground'} />
          )}
          Connection
          <Badge variant={status === 'Online' ? 'success' : status === 'Offline' ? 'danger' : 'secondary'}>
            {status}
          </Badge>
          {activityStatus && (
            <Badge variant={activityStatus === 'Monitoring' ? 'success' : 'warning'} className="gap-1">
              <Activity className="h-3 w-3" aria-hidden="true" />
              {activityStatus}
            </Badge>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2 text-xs sm:grid-cols-2">
        {isDesktop ? (
          <>
            <Reading label="Interface" value={adapterType} />
            <Reading label="Downlink" value={formatRate(samplingFailed ? undefined : windows?.rxMbps)} />
            <Reading label="Uplink" value={formatRate(samplingFailed ? undefined : windows?.txMbps)} />
            {windows?.interfaceType === 'Wi-Fi' && (
              <>
                <Reading label="Channel" value={[wifi?.channel, wifi?.band].filter((value) => value != null).join(' · ')} />
                <Reading label="Signal" value={wifi?.signal != null ? `${wifi.signal}%` : undefined} />
              </>
            )}
            {windows?.adapter && <Reading label="Adapter" value={windows.adapter} wide />}
            {!samplingFailed && (windows?.rxLinkMbps != null || windows?.txLinkMbps != null || wifi) && (
              <details className="sm:col-span-2">
                <summary className="cursor-pointer text-muted-foreground">
                  {wifi ? 'Wi-Fi details' : 'Link details'}
                </summary>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  {windows?.rxLinkMbps != null && <Reading label="Receive link speed" value={formatRate(windows.rxLinkMbps)} />}
                  {windows?.txLinkMbps != null && <Reading label="Send link speed" value={formatRate(windows.txLinkMbps)} />}
                  {radioDetails && radioDetails.map(([label, value]) => (
                    <Reading key={label} label={label} value={value} />
                  ))}
                  {wifi?.links.map((link, index) => (
                    <Reading
                      key={index}
                      wide
                      label={wifi.links.length > 1 ? `Radio link ${index + 1}` : 'Radio'}
                      value={[
                        link.frequencyMhz != null ? `${link.frequencyMhz} MHz` : undefined,
                        link.bandwidthMhz != null ? `${link.bandwidthMhz} MHz wide` : undefined,
                        link.rssiDbm != null ? `${link.rssiDbm} dBm` : undefined,
                      ].filter(Boolean).join(' · ')}
                    />
                  ))}
                </div>
              </details>
            )}
          </>
        ) : (
          <>
            <Reading label="Effective type" value={network.effectiveType} />
            <Reading label="Downlink" value={formatRate(network.downlink)} />
            <Reading label="RTT" value={network.rtt != null ? `${network.rtt} ms` : undefined} />
            <Reading label="Save-Data" value={network.saveData ? 'on' : 'off'} />
          </>
        )}
        <div className="sm:col-span-2">
          <span className="text-muted-foreground">Timezone</span>
          <p className="font-mono">{browser.timezone}</p>
        </div>
        <div className="sm:col-span-2">
          <span className="text-muted-foreground">Platform</span>
          <p className="truncate font-mono" title={browser.userAgent}>
            {browser.platform} · {browser.language}
          </p>
        </div>
      </CardContent>
    </Card>
  );
}

function formatRate(rate: number | undefined) {
  if (rate == null) return undefined;
  return `${rate.toFixed(rate > 0 && rate < 0.1 ? 3 : 2)} Mb/s`;
}

function Reading({ label, value, wide }: { label: string; value?: string; wide?: boolean }) {
  return (
    <div className={wide ? 'sm:col-span-2' : undefined}>
      <span className="text-muted-foreground">{label}</span>
      <p className="break-words font-mono">{value || '—'}</p>
    </div>
  );
}
