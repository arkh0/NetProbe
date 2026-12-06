import { ArrowDown, ArrowUp } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { TargetSortField, TargetSortOptions } from '@/lib/targetRanking';

interface TargetSortControlProps {
  value: TargetSortOptions;
  onChange: (value: TargetSortOptions) => void;
  disabled?: boolean;
  label: string;
}

const sortFields: { value: TargetSortField; label: string }[] = [
  { value: 'name', label: 'Name' },
  { value: 'latency', label: 'Average latency' },
  { value: 'packetLoss', label: 'Packet loss' },
  { value: 'score', label: 'Quality score' },
];

export function TargetSortControl({ value, onChange, disabled, label }: TargetSortControlProps) {
  const isName = value.field === 'name';
  const directionLabel = isName
    ? value.direction === 'asc' ? 'A–Z' : 'Z–A'
    : value.direction === 'asc' ? 'Low to high' : 'High to low';

  return (
    <div className="flex flex-col gap-1 text-xs">
      <span className="text-muted-foreground">Sort monitors</span>
      <div className="flex gap-2">
        <label className="sr-only" htmlFor={`${label}-sort-field`}>Sort monitors by</label>
        <select
          id={`${label}-sort-field`}
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          value={value.field}
          disabled={disabled}
          onChange={(event) => {
            const field = event.target.value as TargetSortField;
            onChange({ field, direction: field === 'score' ? 'desc' : 'asc' });
          }}
          aria-label={`${label} sort field`}
        >
          {sortFields.map((field) => (
            <option key={field.value} value={field.value}>{field.label}</option>
          ))}
        </select>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-8 shrink-0 gap-1.5 px-2"
          disabled={disabled}
          onClick={() => onChange({ ...value, direction: value.direction === 'asc' ? 'desc' : 'asc' })}
          aria-label={`${label} sort ${value.direction === 'asc' ? 'ascending' : 'descending'}`}
          title={value.direction === 'asc' ? 'Ascending' : 'Descending'}
        >
          {value.direction === 'asc'
            ? <ArrowUp className="h-3.5 w-3.5" />
            : <ArrowDown className="h-3.5 w-3.5" />}
          {directionLabel}
        </Button>
      </div>
    </div>
  );
}
