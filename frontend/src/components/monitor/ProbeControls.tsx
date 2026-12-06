import {
  Play,
  Square,
  Pause,
  RotateCcw,
  Trash2,
  Download,
  Copy,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { MonitorState } from '@/types';
import { exportCsv, exportJson, resultsToClipboardText } from '@/lib/export';
import { copyToClipboard } from '@/lib/utils';
import { useAppStore } from '@/store/useAppStore';

interface ProbeControlsProps {
  monitor: MonitorState;
}

export function ProbeControls({ monitor }: ProbeControlsProps) {
  const { startMonitor, stopMonitor, pauseMonitor, resumeMonitor, resetMonitor, clearHistory } =
    useAppStore();
  const id = monitor.config.id;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {!monitor.isRunning ? (
        <Button size="sm" onClick={() => startMonitor(id)} aria-label="Start monitoring">
          <Play className="h-4 w-4" />
          Start
        </Button>
      ) : monitor.isPaused ? (
        <Button size="sm" onClick={() => resumeMonitor(id)} aria-label="Resume">
          <Play className="h-4 w-4" />
          Resume
        </Button>
      ) : (
        <Button size="sm" variant="secondary" onClick={() => pauseMonitor(id)} aria-label="Pause">
          <Pause className="h-4 w-4" />
          Pause
        </Button>
      )}
      {monitor.isRunning && (
        <Button size="sm" variant="outline" onClick={() => stopMonitor(id)} aria-label="Stop">
          <Square className="h-4 w-4" />
          Stop
        </Button>
      )}
      <Button size="sm" variant="ghost" onClick={() => resetMonitor(id)} aria-label="Reset">
        <RotateCcw className="h-4 w-4" />
        Reset
      </Button>
      <Button size="sm" variant="ghost" onClick={() => clearHistory(id)} aria-label="Clear history">
        <Trash2 className="h-4 w-4" />
        Clear
      </Button>
      <div className="ml-auto flex gap-1">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => exportCsv(monitor)}
          aria-label="Export CSV"
          title="Export CSV"
        >
          <Download className="h-4 w-4" />
          CSV
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => exportJson(monitor)}
          aria-label="Export JSON"
          title="Export JSON"
        >
          <Download className="h-4 w-4" />
          JSON
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => copyToClipboard(resultsToClipboardText(monitor.results))}
          aria-label="Copy to clipboard"
          title="Copy"
        >
          <Copy className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
