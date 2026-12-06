import { useState, useRef, useEffect } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  Download,
  Trash2,
  LayoutTemplate,
  ChevronsUpDown,
  ChevronsDownUp,
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ChartRangeControl } from '@/components/layout/ChartRangeControl';
import { TargetSortControl } from '@/components/layout/TargetSortControl';
import { useAppStore } from '@/store/useAppStore';
import { exportCsv, exportJson } from '@/lib/export';
import { normalizeTarget } from '@/lib/url';
import type { ChartTimeRange } from '@/types';
import type { TargetSortOptions } from '@/lib/targetRanking';

interface GlobalControlsProps {
  chartTimeRange: ChartTimeRange;
  onChartTimeRangeChange: (range: ChartTimeRange) => void;
  allExpanded: boolean;
  onToggleExpandAll: () => void;
  sortOptions: TargetSortOptions;
  onSortChange: (value: TargetSortOptions) => void;
}

export function GlobalControls({
  chartTimeRange,
  onChartTimeRangeChange,
  allExpanded,
  onToggleExpandAll,
  sortOptions,
  onSortChange,
}: GlobalControlsProps) {
  const monitors = useAppStore((s) => s.monitors);
  const startMonitor = useAppStore((s) => s.startMonitor);
  const pauseMonitor = useAppStore((s) => s.pauseMonitor);
  const resumeMonitor = useAppStore((s) => s.resumeMonitor);
  const resetMonitor = useAppStore((s) => s.resetMonitor);
  const removeMonitor = useAppStore((s) => s.removeMonitor);
  const addMonitor = useAppStore((s) => s.addMonitor);
  const updateMonitorConfig = useAppStore((s) => s.updateMonitorConfig);
  const defaultInterval = useAppStore((s) => s.settings.defaultInterval);
  const defaultLatencySamples = useAppStore((s) => s.settings.defaultLatencySamples ?? '');
  const setSettings = useAppStore((s) => s.setSettings);

  const list = Object.values(monitors);
  const hasMonitors = list.length > 0;
  const anyRunning = list.some((m) => m.isRunning && !m.isPaused);
  const anyPaused = list.some((m) => m.isRunning && m.isPaused);
  const anyStopped = list.some((m) => !m.isRunning);

  const sharedInterval = list[0]?.config.interval ?? defaultInterval;
  const sampleTargets = (() => {
    const seen = new Set<string>();
    return defaultLatencySamples.split(/\r?\n/).flatMap((target) => {
      const trimmed = target.trim();
      if (!trimmed) return [];
      try {
        const normalized = normalizeTarget(trimmed);
        if (seen.has(normalized)) return [];
        seen.add(normalized);
        return [{ target: trimmed, normalized }];
      } catch {
        return [];
      }
    });
  })();
  const [intervalText, setIntervalText] = useState(String(sharedInterval));
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) {
      setIntervalText(String(sharedInterval));
    }
  }, [sharedInterval]);

  const applyIntervalToAll = () => {
    const cleaned = intervalText.replace(/[^\d.]/g, '');
    let n = Number(cleaned);
    if (!Number.isFinite(n)) {
      setIntervalText(String(sharedInterval));
      return;
    }
    n = Math.round(n);
    n = Math.min(600000, Math.max(10, n));
    setIntervalText(String(n));
    setSettings({ defaultInterval: n });
    for (const m of list) {
      updateMonitorConfig(m.config.id, { interval: n });
    }
  };

  const startAll = () => {
    for (const m of list) {
      if (!m.isRunning) startMonitor(m.config.id);
      else if (m.isPaused) resumeMonitor(m.config.id);
    }
  };

  const pauseAll = () => {
    for (const m of list) {
      if (m.isRunning && !m.isPaused) pauseMonitor(m.config.id);
    }
  };

  const resetAll = () => {
    for (const m of list) {
      resetMonitor(m.config.id);
    }
  };

  const downloadAll = () => {
    for (const m of list) {
      if (m.results.length === 0) continue;
      exportCsv(m);
      exportJson(m);
    }
  };

  const deleteAll = () => {
    for (const m of list) {
      removeMonitor(m.config.id);
    }
  };

  const deploySamples = () => {
    const existing = new Set(list.map((m) => m.config.normalizedUrl));
    for (const { target, normalized } of sampleTargets) {
      if (existing.has(normalized)) continue;
      try {
        const id = addMonitor(target);
        existing.add(normalized);
        startMonitor(id);
      } catch {
        /* skip invalid */
      }
    }
  };

  return (
    <Card className="glass">
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">All monitors</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <div className="grid grid-cols-2 gap-2">
          <Button
            size="sm"
            variant="outline"
            className="col-span-2"
            disabled={!hasMonitors}
            onClick={onToggleExpandAll}
            aria-label={allExpanded ? 'Collapse all monitors' : 'Expand all monitors'}
          >
            {allExpanded
              ? <ChevronsDownUp className="h-3.5 w-3.5" />
              : <ChevronsUpDown className="h-3.5 w-3.5" />}
            {allExpanded ? 'Collapse all' : 'Expand all'}
          </Button>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <Button
            size="sm"
            variant="default"
            disabled={!hasMonitors || (!anyStopped && !anyPaused)}
            onClick={startAll}
            aria-label="Start all monitors"
          >
            <Play className="h-3.5 w-3.5" />
            Start
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={!hasMonitors || !anyRunning}
            onClick={pauseAll}
            aria-label="Pause all monitors"
          >
            <Pause className="h-3.5 w-3.5" />
            Pause
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!hasMonitors}
            onClick={resetAll}
            aria-label="Reset all monitors"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!hasMonitors || list.every((m) => m.results.length === 0)}
            onClick={downloadAll}
            aria-label="Download all monitors"
          >
            <Download className="h-3.5 w-3.5" />
            Download
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={sampleTargets.length === 0}
            onClick={deploySamples}
            aria-label="Load default monitor targets"
          >
            <LayoutTemplate className="h-3.5 w-3.5" />
            Load defaults
          </Button>
          <Button
            size="sm"
            variant="destructive"
            disabled={!hasMonitors}
            onClick={deleteAll}
            aria-label="Delete all monitors"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Delete all
          </Button>
        </div>

        <label className="flex flex-col gap-1 text-xs">
          <span className="text-muted-foreground">Interval for all (ms)</span>
          <div className="flex gap-2">
            <Input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              className="h-8 font-mono"
              value={intervalText}
              disabled={!hasMonitors}
              onFocus={() => {
                focused.current = true;
              }}
              onChange={(e) => setIntervalText(e.target.value)}
              onBlur={() => {
                focused.current = false;
                applyIntervalToAll();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                }
              }}
              aria-label="Set interval for all monitors in milliseconds"
            />
            <Button
              size="sm"
              variant="secondary"
              className="h-8 shrink-0"
              disabled={!hasMonitors}
              onClick={applyIntervalToAll}
            >
              Apply
            </Button>
          </div>
          <span className="text-[10px] text-muted-foreground">
            Min 10 ms · applies to every monitor (running ones update cadence live)
          </span>
        </label>

        <TargetSortControl
          label="Latency monitor"
          value={sortOptions}
          onChange={onSortChange}
          disabled={!hasMonitors}
        />
        <p className="text-[10px] text-muted-foreground">
          Quality score averages relative results for closest route, response speed, packet loss, DNS reply rate, and DNS P95.
        </p>

        <ChartRangeControl
          value={chartTimeRange}
          onChange={onChartTimeRangeChange}
          disabled={!hasMonitors}
          ariaLabel="Latency monitor details graph time range"
        />
      </CardContent>
    </Card>
  );
}
