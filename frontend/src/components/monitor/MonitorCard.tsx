import { useState, useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Settings2, Activity, ChevronDown, ChevronUp } from 'lucide-react';
import type { ChartTimeRange, MonitorState } from '@/types';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { HeatTimeline } from '@/components/charts/HeatTimeline';
import { DnsStatsPanel, IcmpStatsPanel, StatsPanel } from '@/components/monitor/StatsPanel';
import { isDesktop } from '@/lib/desktop';
import { ProbeControls } from '@/components/monitor/ProbeControls';
import { DNS_COLOR, HTTP_COLOR, ICMP_COLOR, LatencyChart } from '@/components/charts/LatencyChart';
import { TroubleshootPanel } from '@/components/monitor/TroubleshootPanel';
import { displayTarget } from '@/lib/url';
import { formatLatency } from '@/lib/utils';
import { useAppStore } from '@/store/useAppStore';
import { getLatencyColor } from '@/lib/latency';

interface MonitorCardProps {
  monitor: MonitorState;
  qualityScore: number | null;
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  chartTimeRange: ChartTimeRange;
}

function NumberField({
  label,
  value,
  min,
  max,
  onCommit,
  suffix,
  hint,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit: (n: number) => void;
  suffix?: string;
  hint?: string;
}) {
  const [text, setText] = useState(String(value));
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setText(String(value));
  }, [value]);

  const commit = () => {
    const cleaned = text.replace(/[^\d.]/g, '');
    let n = Number(cleaned);
    if (!Number.isFinite(n)) {
      setText(String(value));
      return;
    }
    n = Math.round(n);
    n = Math.min(max, Math.max(min, n));
    setText(String(n));
    if (n !== value) onCommit(n);
  };

  return (
    <label className="flex flex-col gap-1 text-xs">
      <span className="text-muted-foreground">
        {label}
        {suffix ? ` (${suffix})` : ''}
      </span>
      <Input
        type="text"
        inputMode="numeric"
        pattern="[0-9]*"
        className="h-8 font-mono"
        value={text}
        onFocus={() => {
          focused.current = true;
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          focused.current = false;
          commit();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        aria-label={label}
      />
      {hint && <span className="text-[10px] text-muted-foreground">{hint}</span>}
    </label>
  );
}

export function MonitorCard({ monitor, qualityScore, expanded, onExpandedChange, chartTimeRange }: MonitorCardProps) {
  const { removeMonitor, updateMonitorConfig } = useAppStore();
  const [showSettings, setShowSettings] = useState(false);
  const last = monitor.results[monitor.results.length - 1];
  const color = last
    ? getLatencyColor(last.latency, last.status)
    : 'hsl(var(--muted-foreground))';
  const id = monitor.config.id;
  const showIcmp = isDesktop || monitor.results.some((result) => result.icmp != null);
  const showDns = isDesktop || monitor.results.some((result) => result.dns != null);

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.98 }}
      transition={{ duration: 0.15 }}
    >
      <Card className="glass overflow-hidden">
        {/* Collapsed row — layout unchanged; whole row toggles expand except action buttons */}
        <div
          role="button"
          tabIndex={0}
          aria-expanded={expanded}
          className="flex cursor-pointer items-center gap-2 px-3 py-2 sm:gap-3"
          onClick={() => onExpandedChange(!expanded)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onExpandedChange(!expanded);
            }
          }}
        >
          <div className="flex w-28 shrink-0 items-center gap-1 text-left sm:w-40">
            <Activity className="h-3.5 w-3.5 shrink-0 text-primary" />
            <span className="truncate text-sm font-semibold">
              {displayTarget(monitor.config.normalizedUrl)}
            </span>
            {monitor.isRunning && (
              <Badge
                variant={monitor.isPaused ? 'secondary' : 'success'}
                className="hidden shrink-0 px-1 py-0 text-[10px] md:inline-flex"
              >
                {monitor.isPaused ? 'Paused' : 'Live'}
              </Badge>
            )}
            {expanded ? (
              <ChevronUp className="ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            )}
          </div>

          {/* Single heat grid */}
          <div className="min-w-0 flex-[1.1]">
            <HeatTimeline
              results={monitor.results}
              cubeSize={5}
              gap={1}
              maxRows={3}
              startIndex={monitor.historyStartIndex ?? 0}
            />
          </div>

          {/* Single graph (desktop); height fixed so row stays short */}
          <div className="hidden min-h-0 min-w-0 flex-1 sm:block" style={{ height: 52 }}>
            <LatencyChart
              results={monitor.results}
              maxPoints={80}
              compact
              showIcmp={showIcmp}
              showDns={showDns}
              emptyLabel={monitor.results.length === 0 && !monitor.isRunning ? 'Not started' : 'Collecting…'}
            />
          </div>

          <div className="grid w-14 shrink-0 justify-items-end gap-1 text-right font-mono tabular-nums leading-none sm:w-18">
            <span className="text-base font-semibold sm:text-lg" style={{ color }} aria-live="polite">
              {formatLatency(monitor.stats.current)}
            </span>
            <span className="whitespace-nowrap text-[9px] font-medium text-muted-foreground" aria-label={qualityScore == null ? 'Quality score unavailable' : `Quality score ${Math.round(qualityScore)} out of 100`}>
              {qualityScore == null ? 'Score —' : `Score ${Math.round(qualityScore)}/100`}
            </span>
          </div>

          <div
            className="flex shrink-0 items-center gap-0.5"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7"
              onClick={() => {
                onExpandedChange(true);
                setShowSettings((v) => !v);
              }}
              aria-label="Settings"
            >
              <Settings2 className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7"
              onClick={() => removeMonitor(id)}
              aria-label="Remove monitor"
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {/* Expanded panel */}
        <AnimatePresence initial={false}>
          {expanded && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.18 }}
              className="overflow-hidden border-t border-border/40"
            >
              <CardContent className="space-y-3 py-3">
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {monitor.config.normalizedUrl}
                </p>

                {/* Larger graph with more history, below heat context */}
                <div>
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                    Latency history
                    <div className="flex items-center gap-3">
                      <span className="flex items-center gap-1">
                        <span className="h-0.5 w-3" style={{ backgroundColor: HTTP_COLOR }} /> HTTP
                      </span>
                      {showIcmp && (
                        <span className="flex items-center gap-1">
                          <span className="h-0.5 w-3" style={{ backgroundColor: ICMP_COLOR }} /> ICMP
                        </span>
                      )}
                      {showDns && (
                        <span className="flex items-center gap-1">
                          <span className="h-0.5 w-3" style={{ backgroundColor: DNS_COLOR }} /> DNS
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="h-56 w-full sm:h-64">
                    <LatencyChart
                      results={monitor.results}
                      maxPoints={Math.min(monitor.results.length, 2000)}
                      heightClass="h-full w-full"
                      showIcmp={showIcmp}
                      showDns={showDns}
                      timeRange={chartTimeRange}
                    />
                  </div>
                </div>

                {showSettings && (
                  <div className="grid gap-3 rounded-lg border border-border/50 bg-background/40 p-3 sm:grid-cols-3">
                    <NumberField
                      label="Interval"
                      suffix="ms"
                      value={monitor.config.interval}
                      min={10}
                      max={600000}
                      onCommit={(n) => updateMonitorConfig(id, { interval: n })}
                      hint="Min 10 ms · type any value"
                    />
                    <NumberField
                      label="Timeout"
                      suffix="ms"
                      value={monitor.config.timeout}
                      min={50}
                      max={300000}
                      onCommit={(n) => updateMonitorConfig(id, { timeout: n })}
                      hint="Min 50 ms · type any value"
                    />
                    <NumberField
                      label="History"
                      suffix="samples"
                      value={monitor.config.historyLimit}
                      min={10}
                      max={100000}
                      onCommit={(n) => updateMonitorConfig(id, { historyLimit: n })}
                      hint="Min 10 · type any value"
                    />
                    <label className="flex items-center gap-2 text-xs sm:col-span-3">
                      <input
                        type="checkbox"
                        checked={monitor.config.pauseWhenHidden}
                        onChange={(e) =>
                          updateMonitorConfig(id, {
                            pauseWhenHidden: e.target.checked,
                          })
                        }
                      />
                      <span className="text-muted-foreground">Pause when tab hidden</span>
                    </label>
                  </div>
                )}

                <ProbeControls monitor={monitor} />

                <StatsPanel protocol="HTTP" stats={monitor.stats} health={monitor.health}>
                  {last && (
                    <p className="font-mono text-xs text-muted-foreground">
                      {last.status === 'success'
                        ? last.httpStatus ? `HTTP ${last.httpStatus}` : 'HTTP reply received'
                        : last.error ?? last.status}
                    </p>
                  )}
                </StatsPanel>

                {showIcmp && (
                  <IcmpStatsPanel results={monitor.results} startedAt={monitor.startedAt} />
                )}

                {showDns && (
                  <DnsStatsPanel results={monitor.results} startedAt={monitor.startedAt} />
                )}

                <TroubleshootPanel stats={monitor.stats} health={monitor.health} />
              </CardContent>
            </motion.div>
          )}
        </AnimatePresence>
      </Card>
    </motion.div>
  );
}
