import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { Activity, Gauge, Globe2, Server, Settings2 } from 'lucide-react';
import { AddMonitorForm } from '@/components/layout/AddMonitorForm';
import { ConnectionInfo } from '@/components/layout/ConnectionInfo';
import { GlobalControls } from '@/components/layout/GlobalControls';
import { DnsTester } from '@/components/dns/DnsTester';
import { SpeedtestTester } from '@/components/speedtest/SpeedtestTester';
import { MlabTester } from '@/components/speedtest/MlabTester';
import { MonitorCard } from '@/components/monitor/MonitorCard';
import { SettingsPanel } from '@/components/layout/SettingsPanel';
import { useAppStore } from '@/store/useAppStore';
import { LATENCY_BANDS } from '@/lib/latency';
import { average, percentile } from '@/lib/utils';
import { displayTarget } from '@/lib/url';
import { DEFAULT_TARGET_SORT, sortTargets, type TargetRankingMetrics, type TargetSortOptions } from '@/lib/targetRanking';
import type { ChartTimeRange, MonitorState } from '@/types';
import { Button } from '@/components/ui/button';

function monitorRankingMetrics(monitor: MonitorState): TargetRankingMetrics {
  const icmpSamples = monitor.results.filter((sample) => sample.icmp && sample.icmp.status !== 'skipped');
  const icmpLatencies = icmpSamples.flatMap((sample) =>
    sample.icmp?.status === 'success' && sample.icmp.latency != null ? [sample.icmp.latency] : []
  );
  const dnsSamples = monitor.results.filter((sample) => sample.dns && sample.dns.status !== 'skipped');
  const dnsLatencies = dnsSamples.flatMap((sample) => sample.dns?.latency == null ? [] : [sample.dns.latency]);

  return {
    name: displayTarget(monitor.config.normalizedUrl),
    latency: monitor.stats.average,
    packetLoss: icmpSamples.length ? ((icmpSamples.length - icmpLatencies.length) / icmpSamples.length) * 100 : null,
    closest: average(icmpLatencies),
    fastestAnswer: monitor.stats.average,
    dnsReplyRate: dnsSamples.length
      ? (dnsSamples.filter((sample) => sample.dns?.status === 'success').length / dnsSamples.length) * 100
      : null,
    dnsP95: percentile(dnsLatencies, 95),
  };
}

export default function App() {
  const monitors = useAppStore((s) => s.monitors);
  const order = useAppStore((s) => s.layout.monitorOrder);
  const settings = useAppStore((s) => s.settings);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [chartTimeRange, setChartTimeRange] = useState<ChartTimeRange>('all');
  const [activeTab, setActiveTab] = useState<'latency' | 'dns' | 'speedtest' | 'mlab' | 'settings'>('latency');
  const [sortOptions, setSortOptions] = useState<TargetSortOptions>(DEFAULT_TARGET_SORT);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove('dark', 'oled', 'light');
    let theme = settings.theme;
    if (theme === 'system') {
      theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    if (theme === 'dark') root.classList.add('dark');
    else if (theme === 'oled') root.classList.add('oled', 'dark');
  }, [settings.theme]);

  useEffect(() => {
    if (
      settings.notificationsEnabled &&
      'Notification' in window &&
      Notification.permission === 'default'
    ) {
      void Notification.requestPermission();
    }
  }, [settings.notificationsEnabled]);

  useEffect(() => {
    let wakeLock: WakeLockSentinel | null = null;
    async function request() {
      if (settings.wakeLockEnabled && 'wakeLock' in navigator) {
        try {
          wakeLock = await navigator.wakeLock.request('screen');
        } catch {
          /* unsupported or denied */
        }
      }
    }
    void request();
    return () => {
      void wakeLock?.release();
    };
  }, [settings.wakeLockEnabled]);

  const ordered = order
    .map((id) => monitors[id])
    .filter(Boolean)
    .concat(Object.values(monitors).filter((m) => !order.includes(m.config.id)));
  const allExpanded = ordered.length > 0 && ordered.every((monitor) => expandedIds.has(monitor.config.id));
  const rankedMonitors = useMemo(() => sortTargets(
    ordered.map((monitor) => ({ id: monitor.config.id, monitor })),
    ({ monitor }) => monitorRankingMetrics(monitor),
    sortOptions,
  ), [ordered, sortOptions]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-background via-background to-primary/5">
      <main className="mx-auto grid max-w-7xl gap-5 px-4 py-6 md:grid-cols-[3.5rem_minmax(0,1fr)]">
        <nav className="flex gap-2 overflow-x-auto border-b border-border/50 pb-3 md:sticky md:top-4 md:h-fit md:flex-col md:overflow-visible md:border-b-0 md:border-r md:pb-0 md:pr-3" aria-label="App sections">
          <Button
            variant={activeTab === 'latency' ? 'secondary' : 'ghost'}
            size="icon"
            className="shrink-0"
            onClick={() => setActiveTab('latency')}
            aria-current={activeTab === 'latency' ? 'page' : undefined}
            aria-label="Latency monitor"
            title="Latency monitor"
          >
            <Activity className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button
            variant={activeTab === 'dns' ? 'secondary' : 'ghost'}
            size="icon"
            className="shrink-0"
            onClick={() => setActiveTab('dns')}
            aria-current={activeTab === 'dns' ? 'page' : undefined}
            aria-label="DNS Tester"
            title="DNS Tester"
          >
            <Server className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button
            variant={activeTab === 'speedtest' ? 'secondary' : 'ghost'}
            size="icon"
            className="shrink-0"
            onClick={() => setActiveTab('speedtest')}
            aria-current={activeTab === 'speedtest' ? 'page' : undefined}
            aria-label="Speedtest"
            title="Speedtest"
          >
            <Gauge className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button
            variant={activeTab === 'mlab' ? 'secondary' : 'ghost'}
            size="icon"
            className="shrink-0"
            onClick={() => setActiveTab('mlab')}
            aria-current={activeTab === 'mlab' ? 'page' : undefined}
            aria-label="M-Lab speedtest"
            title="M-Lab speedtest"
          >
            <Globe2 className="h-4 w-4" aria-hidden="true" />
          </Button>
          <Button
            variant={activeTab === 'settings' ? 'secondary' : 'ghost'}
            size="icon"
            className="shrink-0"
            onClick={() => setActiveTab('settings')}
            aria-current={activeTab === 'settings' ? 'page' : undefined}
            aria-label="Settings"
            title="Settings"
          >
            <Settings2 className="h-4 w-4" aria-hidden="true" />
          </Button>
        </nav>

        <div className="min-w-0">
          {activeTab === 'latency' ? (
            <div className="space-y-6">
              <section className="flex justify-end">
                <AddMonitorForm />
              </section>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-muted-foreground">Scale:</span>
                {LATENCY_BANDS.map((b) => (
                  <span key={b.band} className="inline-flex items-center gap-1">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-sm"
                      style={{ backgroundColor: b.color }}
                    />
                    {b.label}
                  </span>
                ))}
              </div>

              <div className="grid gap-6 lg:grid-cols-3">
                <div className="space-y-2 lg:col-span-2">
                  <AnimatePresence mode="popLayout">
                    {ordered.length === 0 ? (
                      <div className="flex h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border text-center">
                        <p className="text-muted-foreground">No monitors yet</p>
                        <p className="mt-1 text-sm text-muted-foreground">
                          Add a domain above to start measuring latency
                        </p>
                      </div>
                    ) : (
                      rankedMonitors.items.map(({ monitor: m }) => (
                        <MonitorCard
                          key={m.config.id}
                          monitor={m}
                          qualityScore={rankedMonitors.scores.get(m.config.id) ?? null}
                          expanded={expandedIds.has(m.config.id)}
                          onExpandedChange={(expanded) => {
                            setExpandedIds((current) => {
                              const next = new Set(current);
                              if (expanded) next.add(m.config.id);
                              else next.delete(m.config.id);
                              return next;
                            });
                          }}
                          chartTimeRange={chartTimeRange}
                        />
                      ))
                    )}
                  </AnimatePresence>
                </div>
                <aside className="space-y-4">
                  <ConnectionInfo />
                  <GlobalControls
                    chartTimeRange={chartTimeRange}
                    onChartTimeRangeChange={setChartTimeRange}
                    allExpanded={allExpanded}
                    onToggleExpandAll={() => setExpandedIds(allExpanded
                      ? new Set()
                      : new Set(ordered.map((monitor) => monitor.config.id)))}
                    sortOptions={sortOptions}
                    onSortChange={setSortOptions}
                  />
                </aside>
              </div>
            </div>
          ) : null}
          <div hidden={activeTab !== 'dns'}>
            <DnsTester
              chartTimeRange={chartTimeRange}
              onChartTimeRangeChange={setChartTimeRange}
              sortOptions={sortOptions}
              onSortChange={setSortOptions}
            />
          </div>
          <div hidden={activeTab !== 'speedtest'}>
            <SpeedtestTester onOpenSettings={() => setActiveTab('settings')} />
          </div>
          <div hidden={activeTab !== 'mlab'}>
            <MlabTester />
          </div>
          {activeTab === 'settings' && <SettingsPanel />}
        </div>
      </main>
    </div>
  );
}
