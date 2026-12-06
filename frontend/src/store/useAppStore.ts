import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type {
  AppSettings,
  DashboardLayout,
  DnsResult,
  HistoryLimit,
  IcmpResult,
  IntervalOption,
  MonitorConfig,
  MonitorState,
  ThemeMode,
  TimeoutOption,
} from '@/types';
import { generateId } from '@/lib/utils';
import { normalizeTarget } from '@/lib/url';
import { isRetiredDefaultDnsList } from '@/lib/dnsServer';
import { computeStatistics } from '@/lib/statistics';
import { healthFromStats } from '@/lib/latency';
import { runProbe } from '@/lib/probe';
import { pingWindowsTarget, resolveWindowsTarget } from '@/lib/desktop';

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  dnsQueryName: 'example.com',
  dnsStackedCharts: true,
  speedtestServersUrl: 'http://export.iperf3serverlist.net/listed_iperf3_servers.json',
  defaultLatencySamples: [
    'uztelecom.uz', 'emehmon.uz', 'booking.com', 'google.com',
    'wikipedia.org', 'chatgpt.com', 'instagram.com', 'apple.com',
  ].join('\n'),
  dnsServers: '',
  alertThresholds: {
    warningLatency: 100,
    criticalLatency: 250,
    packetLossWarning: 5,
    packetLossCritical: 15,
  },
  notificationsEnabled: true,
  wakeLockEnabled: false,
  defaultInterval: 1000,
  defaultTimeout: 2000,
  defaultHistoryLimit: 1000,
  showSparklines: true,
  graphAnimation: true,
  reducedMotion: false,
};

function mergeSettings(
  current: AppSettings,
  saved?: Partial<AppSettings> & { defaultDnsSamples?: string },
): AppSettings {
  const { defaultDnsSamples: previousDnsSamples, ...savedSettings } = saved ?? {};
  const merged = { ...current, ...savedSettings };
  if (isRetiredDefaultDnsList(merged.dnsServers)) merged.dnsServers = '';
  if (saved?.dnsServers === undefined && previousDnsSamples?.trim() && !isRetiredDefaultDnsList(previousDnsSamples)) {
    merged.dnsServers = previousDnsSamples;
  }
  return merged;
}

const emptyStats = computeStatistics([], null);

function createMonitor(target: string, settings: AppSettings): MonitorState {
  const normalizedUrl = normalizeTarget(target);
  const config: MonitorConfig = {
    id: generateId(),
    target,
    normalizedUrl,
    interval: settings.defaultInterval,
    timeout: settings.defaultTimeout,
    historyLimit: settings.defaultHistoryLimit,
    warningThreshold: settings.alertThresholds.warningLatency,
    criticalThreshold: settings.alertThresholds.criticalLatency,
    pauseWhenHidden: false,
    enabled: true,
    createdAt: Date.now(),
  };
  return {
    config,
    results: [],
    historyStartIndex: 0,
    isRunning: false,
    isPaused: false,
    startedAt: null,
    lastProbeAt: null,
    stats: emptyStats,
    health: 'unknown',
  };
}

interface AppState {
  monitors: Record<string, MonitorState>;
  activeMonitorId: string | null;
  settings: AppSettings;
  layout: DashboardLayout;
  // actions
  addMonitor: (target: string) => string;
  removeMonitor: (id: string) => void;
  setActiveMonitor: (id: string | null) => void;
  updateMonitorConfig: (id: string, patch: Partial<MonitorConfig>) => void;
  startMonitor: (id: string) => void;
  stopMonitor: (id: string) => void;
  pauseMonitor: (id: string) => void;
  resumeMonitor: (id: string) => void;
  resetMonitor: (id: string) => void;
  clearHistory: (id: string) => void;
  appendResult: (id: string, result: import('@/types').ProbeResult) => void;
  attachIcmp: (id: string, sampleId: string, icmp: IcmpResult) => void;
  attachDns: (id: string, sampleId: string, dns: DnsResult) => void;
  setSettings: (patch: Partial<AppSettings>) => void;
  setTheme: (theme: ThemeMode) => void;
  setLayout: (layout: Partial<DashboardLayout>) => void;
  reorderMonitors: (order: string[]) => void;
}

// Keep probe controllers/schedulers outside the store to avoid serialization.
// Multiple in-flight probes per monitor are allowed so the interval is forced
// even if a previous request has not finished yet.
const probeControllers = new Map<string, Set<AbortController>>();

interface SchedulerHandle {
  worker: Worker | null;
  mainTimer: number | null;
}

const probeSchedulers = new Map<string, SchedulerHandle>();
let getStateRef: (() => AppState) | null = null;
let visibilityHooked = false;

function getControllerSet(id: string): Set<AbortController> {
  let set = probeControllers.get(id);
  if (!set) {
    set = new Set();
    probeControllers.set(id, set);
  }
  return set;
}

function isActive(monitor: MonitorState): boolean {
  return monitor.isRunning && !monitor.isPaused;
}

/** Fire one probe immediately; does NOT schedule the next tick. */
async function fireProbe(id: string, get: () => AppState): Promise<void> {
  const state = get();
  const monitor = state.monitors[id];
  if (!monitor || !isActive(monitor) || (monitor.config.pauseWhenHidden && document.hidden)) return;

  const controller = new AbortController();
  const set = getControllerSet(id);
  set.add(controller);
  let pendingIcmp: { sampleId: string; probe: Promise<IcmpResult> } | undefined;
  let pendingDns: { sampleId: string; probe: Promise<DnsResult> } | undefined;

  try {
    const httpProbe = runProbe({
      url: monitor.config.normalizedUrl,
      timeoutMs: monitor.config.timeout,
      signal: controller.signal,
    });
    let icmp: IcmpResult | undefined;
    const icmpProbe = pingWindowsTarget(monitor.config.normalizedUrl, monitor.config.timeout)
      ?.then((reply) => { icmp = reply; return reply; });
    let dns: DnsResult | undefined;
    const dnsProbe = resolveWindowsTarget(monitor.config.normalizedUrl)
      ?.then((reply) => { dns = reply; return reply; });
    const { result } = await httpProbe;
    if (controller.signal.aborted || result.status === 'aborted') return;
    const current = get().monitors[id];
    if (current) {
      const completedIcmp = icmp;
      const completedDns = dns;
      get().appendResult(id, {
        ...result,
        ...(completedIcmp ? { icmp: completedIcmp } : {}),
        ...(completedDns ? { dns: completedDns } : {}),
      });
      if (icmpProbe && !completedIcmp) {
        pendingIcmp = { sampleId: result.id, probe: icmpProbe };
      }
      if (dnsProbe && !completedDns) {
        pendingDns = { sampleId: result.id, probe: dnsProbe };
      }

      const settings = get().settings;
      if (
        settings.notificationsEnabled &&
        'Notification' in window &&
        Notification.permission === 'granted'
      ) {
        const m = get().monitors[id];
        if (m) {
          if (
            result.status === 'success' &&
            m.stats.consecutiveFailures === 0 &&
            result.latency !== null &&
            result.latency >= settings.alertThresholds.criticalLatency
          ) {
            new Notification('NetProbe Critical', {
              body: `${m.config.target}: ${Math.round(result.latency)} ms`,
            });
          }
          if (m.stats.consecutiveFailures === 3) {
            new Notification('NetProbe Unreachable', {
              body: `${m.config.target} is not responding`,
            });
          }
        }
      }
    }
  } catch {
    // aborted or unexpected
  } finally {
    const pendingAttachments: Promise<void>[] = [];
    if (pendingIcmp) {
      pendingAttachments.push(
        pendingIcmp.probe.then((reply) => {
          if (!controller.signal.aborted) get().attachIcmp(id, pendingIcmp!.sampleId, reply);
        }).catch(() => {
          // The monitor may have been removed or its storage filled.
        })
      );
    }
    if (pendingDns) {
      pendingAttachments.push(
        pendingDns.probe.then((reply) => {
          if (!controller.signal.aborted) get().attachDns(id, pendingDns!.sampleId, reply);
        }).catch(() => {
          // The monitor may have been removed or its storage filled.
        })
      );
    }
    await Promise.all(pendingAttachments);
    set.delete(controller);
  }
}

/**
 * Use one fixed-rate scheduler per monitor, falling back to a window timer if
 * the worker is unavailable. Requests can overlap when RTT exceeds the interval.
 */
function startIntervalScheduler(id: string, get: () => AppState): void {
  stopIntervalScheduler(id);
  getStateRef = get;
  ensureVisibilityHook();

  const monitor = get().monitors[id];
  if (!monitor || !isActive(monitor)) return;
  const intervalMs = Math.max(10, monitor.config.interval);

  const handle: SchedulerHandle = {
    worker: null,
    mainTimer: null,
  };
  probeSchedulers.set(id, handle);

  const tick = () => {
    if (probeSchedulers.get(id) === handle) void fireProbe(id, get);
  };
  const startMainTimer = () => {
    if (probeSchedulers.get(id) !== handle || handle.mainTimer !== null) return;
    handle.worker?.terminate();
    handle.worker = null;
    handle.mainTimer = window.setInterval(tick, intervalMs);
  };

  try {
    const worker = new Worker(
      new URL('../workers/probeScheduler.worker.ts', import.meta.url),
      { type: 'module' }
    );
    handle.worker = worker;
    worker.onmessage = tick;
    worker.onerror = (event) => {
      event.preventDefault();
      startMainTimer();
    };
    worker.postMessage(intervalMs);
  } catch {
    startMainTimer();
  }
  tick();
}

function stopIntervalScheduler(id: string): void {
  const handle = probeSchedulers.get(id);
  if (!handle) return;
  handle.worker?.terminate();
  if (handle.mainTimer !== null) {
    window.clearInterval(handle.mainTimer);
  }
  probeSchedulers.delete(id);
}

function abortAllProbes(id: string): void {
  const set = probeControllers.get(id);
  if (set) {
    for (const c of set) c.abort();
    set.clear();
  }
}

/** When the tab is focused again, force a probe on every running monitor. */
function ensureVisibilityHook(): void {
  if (visibilityHooked || typeof document === 'undefined') return;
  visibilityHooked = true;
  document.addEventListener('visibilitychange', () => {
    if (!getStateRef) return;
    const get = getStateRef;
    for (const [id, monitor] of Object.entries(get().monitors)) {
      if (!isActive(monitor)) continue;
      if (document.hidden) {
        if (monitor.config.pauseWhenHidden) abortAllProbes(id);
      } else {
        // Resume immediately and re-arm timers after browser suspension.
        startIntervalScheduler(id, get);
      }
    }
  });
  // Also resume after bfcache / freeze
  window.addEventListener('focus', () => {
    if (!getStateRef) return;
    const get = getStateRef;
    const state = get();
    for (const [id, m] of Object.entries(state.monitors)) {
      if (m.isRunning && !m.isPaused && !probeSchedulers.has(id)) {
        startIntervalScheduler(id, get);
      }
    }
  });
}

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
      monitors: {},
      activeMonitorId: null,
      settings: DEFAULT_SETTINGS,
      layout: { monitorOrder: [], collapsedIds: [] },

      addMonitor: (target: string) => {
        const normalizedUrl = normalizeTarget(target);
        const existing = Object.values(get().monitors).find(
          (monitor) => monitor.config.normalizedUrl === normalizedUrl
        );
        if (existing) return existing.config.id;
        const monitor = createMonitor(target, get().settings);
        set((s) => ({
          monitors: { ...s.monitors, [monitor.config.id]: monitor },
          activeMonitorId: monitor.config.id,
          layout: {
            ...s.layout,
            monitorOrder: [...s.layout.monitorOrder, monitor.config.id],
          },
        }));
        return monitor.config.id;
      },

      removeMonitor: (id: string) => {
        stopIntervalScheduler(id);
        abortAllProbes(id);
        probeControllers.delete(id);
        set((s) => {
          const { [id]: _, ...rest } = s.monitors;
          const order = s.layout.monitorOrder.filter((x) => x !== id);
          return {
            monitors: rest,
            activeMonitorId: s.activeMonitorId === id ? order[0] ?? null : s.activeMonitorId,
            layout: { ...s.layout, monitorOrder: order },
          };
        });
      },

      setActiveMonitor: (id) => set({ activeMonitorId: id }),

      updateMonitorConfig: (id, patch) => {
        const wasRunning = get().monitors[id]?.isRunning && !get().monitors[id]?.isPaused;
        set((s) => {
          const m = s.monitors[id];
          if (!m) return s;
          let normalizedUrl = m.config.normalizedUrl;
          if (patch.target) {
            try {
              normalizedUrl = normalizeTarget(patch.target);
            } catch {
              /* keep previous */
            }
          }
          return {
            monitors: {
              ...s.monitors,
              [id]: {
                ...m,
                config: { ...m.config, ...patch, normalizedUrl },
              },
            },
          };
        });
        // Restart scheduler if interval changed while running so cadence updates immediately
        if (wasRunning && patch.interval !== undefined) {
          startIntervalScheduler(id, get);
        }
      },

      startMonitor: (id) => {
        set((s) => {
          const m = s.monitors[id];
          if (!m) return s;
          return {
            monitors: {
              ...s.monitors,
              [id]: {
                ...m,
                isRunning: true,
                isPaused: false,
                startedAt: m.startedAt ?? Date.now(),
              },
            },
          };
        });
        startIntervalScheduler(id, get);
      },

      stopMonitor: (id) => {
        stopIntervalScheduler(id);
        abortAllProbes(id);
        set((s) => {
          const m = s.monitors[id];
          if (!m) return s;
          return {
            monitors: {
              ...s.monitors,
              [id]: { ...m, isRunning: false, isPaused: false },
            },
          };
        });
      },

      pauseMonitor: (id) => {
        stopIntervalScheduler(id);
        abortAllProbes(id);
        set((s) => {
          const m = s.monitors[id];
          if (!m) return s;
          return {
            monitors: {
              ...s.monitors,
              [id]: { ...m, isPaused: true },
            },
          };
        });
      },

      resumeMonitor: (id) => {
        set((s) => {
          const m = s.monitors[id];
          if (!m) return s;
          return {
            monitors: {
              ...s.monitors,
              [id]: { ...m, isPaused: false, isRunning: true },
            },
          };
        });
        startIntervalScheduler(id, get);
      },

      resetMonitor: (id) => {
        get().stopMonitor(id);
        set((s) => {
          const m = s.monitors[id];
          if (!m) return s;
          return {
            monitors: {
              ...s.monitors,
              [id]: {
                ...m,
                results: [],
                historyStartIndex: 0,
                startedAt: null,
                lastProbeAt: null,
                stats: emptyStats,
                health: 'unknown',
                isRunning: false,
                isPaused: false,
              },
            },
          };
        });
      },


      clearHistory: (id) => {
        abortAllProbes(id);
        set((s) => {
          const m = s.monitors[id];
          if (!m) return s;
          return {
            monitors: {
              ...s.monitors,
              [id]: {
                ...m,
                results: [],
                historyStartIndex: 0,
                lastProbeAt: null,
                stats: computeStatistics([], m.startedAt),
                health: 'unknown',
              },
            },
          };
        });
      },

      attachIcmp: (id, sampleId, icmp) => {
        set((s) => {
          const monitor = s.monitors[id];
          if (!monitor) return s;
          const index = monitor.results.findIndex((result) => result.id === sampleId);
          if (index === -1) return s;
          const results = monitor.results.slice();
          results[index] = { ...results[index], icmp };
          return { monitors: { ...s.monitors, [id]: { ...monitor, results } } };
        });
      },

      attachDns: (id, sampleId, dns) => {
        set((s) => {
          const monitor = s.monitors[id];
          if (!monitor) return s;
          const index = monitor.results.findIndex((result) => result.id === sampleId);
          if (index === -1) return s;
          const results = monitor.results.slice();
          results[index] = { ...results[index], dns };
          return { monitors: { ...s.monitors, [id]: { ...monitor, results } } };
        });
      },

      appendResult: (id, result) => {
        set((s) => {
          const m = s.monitors[id];
          if (!m) return s;
          const limit = m.config.historyLimit;
          // Insert by probe start timestamp so overlapping probes (interval < RTT)
          // stay chronologically ordered for charts/heat. Stats that need "latest
          // completion" use lastProbeAt + recompute over the ordered series.
          const next = m.results.slice();
          let insertAt = next.length;
          while (insertAt > 0 && next[insertAt - 1].timestamp > result.timestamp) {
            insertAt--;
          }
          next.splice(insertAt, 0, result);
          const results = next.length > limit ? next.slice(next.length - limit) : next;
          const retainedIds = new Set(results.map((sample) => sample.id));
          const removedHistorySamples = m.results.filter((sample) => !retainedIds.has(sample.id)).length;
          const stats = computeStatistics(results, m.startedAt);
          const health = healthFromStats(
            stats.average,
            stats.packetLoss,
            stats.jitter,
            stats.consecutiveFailures
          );
          return {
            monitors: {
              ...s.monitors,
              [id]: {
                ...m,
                results,
                historyStartIndex: (m.historyStartIndex ?? 0) + removedHistorySamples,
                lastProbeAt: Date.now(),
                stats,
                health,
              },
            },
          };
        });
      },


      setSettings: (patch) =>
        set((s) => ({ settings: { ...s.settings, ...patch } })),

      setTheme: (theme) =>
        set((s) => ({ settings: { ...s.settings, theme } })),

      setLayout: (layout) =>
        set((s) => ({ layout: { ...s.layout, ...layout } })),

      reorderMonitors: (order) =>
        set((s) => ({ layout: { ...s.layout, monitorOrder: order } })),
    }),
    {
      name: 'netprobe-storage',
      merge: (persisted, current) => {
        const saved = persisted as Partial<Pick<AppState, 'monitors' | 'activeMonitorId' | 'settings' | 'layout'>> | undefined;
        if (!saved?.monitors) {
          return {
            ...current,
            ...saved,
            settings: mergeSettings(current.settings, saved?.settings),
          };
        }

        const seenTargets = new Set<string>();
        const monitors = Object.fromEntries(
          Object.entries(saved.monitors).flatMap(([id, monitor]) => {
            let targetKey = monitor.config.normalizedUrl;
            try {
              targetKey = normalizeTarget(targetKey);
            } catch {
              targetKey = targetKey.trim().toLowerCase();
            }
            if (seenTargets.has(targetKey)) return [];
            seenTargets.add(targetKey);
            const results = monitor.results.filter((result) => result.status !== 'aborted');
            const stats = computeStatistics(results, monitor.startedAt, undefined, monitor.lastProbeAt ?? monitor.startedAt ?? Date.now());
            const health = healthFromStats(stats.average, stats.packetLoss, stats.jitter, stats.consecutiveFailures);
            return [[id, {
              ...monitor,
              results,
              historyStartIndex: 0,
              stats,
              health,
              isRunning: false,
              isPaused: false,
            }]];
          })
        );
        return {
          ...current,
          ...saved,
          settings: mergeSettings(current.settings, saved.settings),
          monitors,
        };
      },
      partialize: (s) => ({
        monitors: Object.fromEntries(
          Object.entries(s.monitors).map(([id, m]) => [
            id,
            {
              ...m,
              isRunning: false,
              isPaused: false,
              // Start a fresh grid sequence from the persisted sample window.
              historyStartIndex: 0,
              // keep last N results for persistence
              results: m.results.slice(-500),
            },
          ])
        ),
        activeMonitorId: s.activeMonitorId,
        settings: s.settings,
        layout: s.layout,
      }),
    }
  )
);

export type { IntervalOption, TimeoutOption, HistoryLimit };
