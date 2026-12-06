import { Monitor, Moon, Smartphone, Sun } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { parseDnsServerList } from '@/lib/dnsServer';
import { useAppStore } from '@/store/useAppStore';
import type { ThemeMode } from '@/types';

const themes: { value: ThemeMode; icon: typeof Moon; label: string; description: string }[] = [
  { value: 'dark', icon: Moon, label: 'Dark', description: 'Low-light interface' },
  { value: 'light', icon: Sun, label: 'Light', description: 'Bright interface' },
  { value: 'oled', icon: Smartphone, label: 'OLED', description: 'True black surfaces' },
  { value: 'system', icon: Monitor, label: 'System', description: 'Follow Windows appearance' },
];

export function SettingsPanel() {
  const theme = useAppStore((state) => state.settings.theme);
  const setTheme = useAppStore((state) => state.setTheme);
  const dnsQueryName = useAppStore((state) => state.settings.dnsQueryName ?? 'example.com');
  const dnsStackedCharts = useAppStore((state) => state.settings.dnsStackedCharts ?? true);
  const dnsServers = useAppStore((state) => state.settings.dnsServers ?? '');
  const speedtestServersUrl = useAppStore((state) => state.settings.speedtestServersUrl ?? 'http://export.iperf3serverlist.net/listed_iperf3_servers.json');
  const defaultLatencySamples = useAppStore((state) => state.settings.defaultLatencySamples ?? '');
  const setSettings = useAppStore((state) => state.setSettings);
  const dnsServerAnalysis = parseDnsServerList(dnsServers);

  return (
    <section className="space-y-4" aria-labelledby="settings-heading">
      <div>
        <h2 id="settings-heading" className="text-xl font-semibold tracking-tight">Settings</h2>
        <p className="mt-1 text-sm text-muted-foreground">Adjust probes, server sources, and appearance.</p>
      </div>
      <Card className="glass max-w-2xl">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">DNS tester</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="font-medium">Query address</span>
            <Input
              type="text"
              value={dnsQueryName}
              onChange={(event) => setSettings({ dnsQueryName: event.target.value })}
              placeholder="example.com"
              aria-label="DNS query address"
              aria-describedby="dns-query-help"
            />
            <span id="dns-query-help" className="text-xs text-muted-foreground">
              Each configured endpoint receives an A-record query for this name.
            </span>
          </label>
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="font-medium">DNS servers</span>
            <textarea
              className="min-h-32 w-full resize-y rounded-md border border-input bg-background/50 px-3 py-2 font-mono text-xs shadow-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              rows={6}
              value={dnsServers}
              onChange={(event) => setSettings({ dnsServers: event.target.value })}
              placeholder="Enter one DNS endpoint per line"
              aria-label="DNS servers, one endpoint per line"
              aria-describedby="dns-servers-help dns-servers-summary"
            />
            <span id="dns-servers-help" className="text-xs text-muted-foreground">
              Start in DNS Tester uses this list. Bare addresses use UDP/53; use tcp://, tls://, https://, quic://, or an sdns:// DNSCrypt stamp. HTTPS tests HTTP/2 and HTTP/3. Duplicate endpoints are ignored when testing starts.
            </span>
            <span id="dns-servers-summary" className="text-xs text-muted-foreground" aria-live="polite">
              {dnsServers.trim() ? (
                <>
                {dnsServerAnalysis.targets.length} unique endpoint{dnsServerAnalysis.targets.length === 1 ? '' : 's'}
                {dnsServerAnalysis.duplicateCount ? ` · ${dnsServerAnalysis.duplicateCount} duplicate${dnsServerAnalysis.duplicateCount === 1 ? '' : 's'} ignored` : ''}
                {dnsServerAnalysis.invalidCount ? ` · ${dnsServerAnalysis.invalidCount} need review` : ''}
                </>
              ) : 'No endpoints configured. Add at least one DNS server before starting.'}
            </span>
            {dnsServers.trim() && dnsServerAnalysis.error && <span className="text-xs text-destructive" role="alert">{dnsServerAnalysis.error}</span>}
          </label>
          <Button
            type="button"
            variant={dnsStackedCharts ? 'secondary' : 'outline'}
            className="h-auto w-full justify-between gap-4 px-3 py-3 text-left"
            onClick={() => setSettings({ dnsStackedCharts: !dnsStackedCharts })}
            aria-pressed={dnsStackedCharts}
          >
            <span className="flex min-w-0 flex-col items-start gap-1">
              <span>Stack DNS and ICMP charts</span>
              <span className="text-xs font-normal text-muted-foreground">
                Add ICMP latency above DNS response time; the top edge shows their combined latency.
              </span>
            </span>
            <span className="shrink-0 text-xs font-medium text-muted-foreground">
              {dnsStackedCharts ? 'On' : 'Off'}
            </span>
          </Button>
        </CardContent>
      </Card>
      <Card className="glass max-w-2xl">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Speedtest server list</CardTitle>
          <p className="text-xs text-muted-foreground">Choose the JSON feed used to find and rank public iPerf3 servers.</p>
        </CardHeader>
        <CardContent>
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="font-medium">Server list URL</span>
            <Input
              type="url"
              value={speedtestServersUrl}
              onChange={(event) => setSettings({ speedtestServersUrl: event.target.value })}
              placeholder="http://export.iperf3serverlist.net/listed_iperf3_servers.json"
              aria-label="Speedtest server list JSON URL"
              aria-describedby="speedtest-servers-help"
            />
            <span id="speedtest-servers-help" className="text-xs text-muted-foreground">
              The list is refreshed when you choose Find nearest server. The default feed redirects to HTTPS.
            </span>
          </label>
        </CardContent>
      </Card>
      <Card className="glass max-w-2xl">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Default latency targets</CardTitle>
          <p className="text-xs text-muted-foreground">One website per line. Use Load defaults in the Latency monitor tab to add these targets.</p>
        </CardHeader>
        <CardContent>
          <label className="flex flex-col gap-1.5 text-sm">
            <span className="font-medium">Latency monitor targets</span>
            <textarea
              className="min-h-28 w-full resize-y rounded-md border border-input bg-background/50 px-3 py-2 font-mono text-xs shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              rows={5}
              value={defaultLatencySamples}
              onChange={(event) => setSettings({ defaultLatencySamples: event.target.value })}
              aria-label="Default latency monitor websites, one per line"
            />
          </label>
        </CardContent>
      </Card>
      <Card className="glass max-w-2xl">
        <CardHeader className="pb-2">
          <CardTitle className="text-sm">Appearance</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-2 sm:grid-cols-2">
          {themes.map(({ value, icon: Icon, label, description }) => (
            <Button
              key={value}
              type="button"
              variant={theme === value ? 'secondary' : 'outline'}
              className="h-auto justify-start gap-3 px-3 py-3 text-left"
              onClick={() => setTheme(value)}
              aria-pressed={theme === value}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="flex min-w-0 flex-1 flex-col items-start">
                <span>{label}</span>
                <span className="text-xs font-normal text-muted-foreground">{description}</span>
              </span>
              {theme === value && <Badge variant="success">Current</Badge>}
            </Button>
          ))}
        </CardContent>
      </Card>
    </section>
  );
}
