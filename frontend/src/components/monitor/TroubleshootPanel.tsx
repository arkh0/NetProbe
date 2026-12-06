import { memo } from 'react';
import type { ProbeStatistics, HealthStatus } from '@/types';
import { analyzeIssues } from '@/lib/troubleshooting';
import { AlertTriangle, Info, XCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

interface TroubleshootPanelProps {
  stats: ProbeStatistics;
  health: HealthStatus;
}

const iconMap = {
  info: Info,
  warning: AlertTriangle,
  critical: XCircle,
};

const colorMap = {
  info: 'text-sky-400 border-sky-500/30 bg-sky-500/10',
  warning: 'text-amber-400 border-amber-500/30 bg-amber-500/10',
  critical: 'text-red-400 border-red-500/30 bg-red-500/10',
};

function TroubleshootPanelInner({ stats, health }: TroubleshootPanelProps) {
  const items = analyzeIssues(stats, health);
  if (items.length === 0) return null;

  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium">Troubleshooting</h4>
      <div className="space-y-2">
        {items.map((item, i) => {
          const Icon = iconMap[item.severity];
          return (
            <div
              key={i}
              className={cn('rounded-lg border p-3 text-sm', colorMap[item.severity])}
            >
              <div className="flex items-start gap-2">
                <Icon className="mt-0.5 h-4 w-4 shrink-0" />
                <div>
                  <div className="font-medium">{item.title}</div>
                  <p className="mt-0.5 text-xs opacity-90">{item.description}</p>
                  <p className="mt-1 text-xs opacity-75">{item.suggestion}</p>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const TroubleshootPanel = memo(TroubleshootPanelInner);
