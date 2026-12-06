import { Button } from '@/components/ui/button';
import { CHART_TIME_RANGES, type ChartTimeRange } from '@/types';
import {
  CHART_RANGE_SLIDER_MAX,
  chartRangeFromSliderPosition,
  chartRangeSliderPosition,
  formatChartRange,
} from '@/lib/chartRange';

const PRESET_RANGES = CHART_TIME_RANGES.filter((range) => range.value !== 'all');

interface ChartRangeControlProps {
  value: ChartTimeRange;
  onChange: (range: ChartTimeRange) => void;
  disabled?: boolean;
  ariaLabel: string;
}

export function ChartRangeControl({ value, onChange, disabled, ariaLabel }: ChartRangeControlProps) {
  return (
    <div className="flex flex-col gap-1 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="text-muted-foreground">Details graph range</span>
        <span className="flex items-center gap-2">
          <span className="font-medium text-foreground">{formatChartRange(value)}</span>
          <Button
            type="button"
            size="sm"
            variant={value === 'all' ? 'secondary' : 'outline'}
            className="h-6 px-2 text-[10px]"
            disabled={disabled}
            onClick={() => onChange('all')}
            aria-label="Show all graph history"
            aria-pressed={value === 'all'}
          >
            All
          </Button>
        </span>
      </div>
      <input
        type="range"
        min={0}
        max={CHART_RANGE_SLIDER_MAX}
        step={1}
        value={chartRangeSliderPosition(value)}
        disabled={disabled}
        onChange={(event) => onChange(chartRangeFromSliderPosition(Number(event.target.value)))}
        className="h-4 w-full cursor-pointer accent-primary"
        aria-label={ariaLabel}
        aria-valuetext={formatChartRange(value)}
      />
      <div className="relative h-4 text-[10px] text-muted-foreground" aria-label="Preset graph ranges">
        {PRESET_RANGES.map((range, index) => {
          const isFirst = index === 0;
          const isLast = index === PRESET_RANGES.length - 1;
          const left = `${(chartRangeSliderPosition(range.value) / CHART_RANGE_SLIDER_MAX) * 100}%`;
          return (
            <button
              key={range.value}
              type="button"
              className={`absolute top-0 whitespace-nowrap hover:text-foreground ${
                value === range.value ? 'font-semibold text-foreground' : ''
              }`}
              style={{ left, transform: isFirst ? 'none' : isLast ? 'translateX(-100%)' : 'translateX(-50%)' }}
              disabled={disabled}
              onClick={() => onChange(range.value)}
              aria-label={`Set graph range to ${range.label}`}
              aria-pressed={value === range.value}
            >
              {range.shortLabel}
            </button>
          );
        })}
      </div>
    </div>
  );
}
