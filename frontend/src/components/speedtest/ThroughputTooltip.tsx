export interface ThroughputPoint {
  seconds: number;
  downloadMbps?: number;
  uploadMbps?: number;
}

interface ThroughputTooltipProps {
  active?: boolean;
  label?: string | number;
  points: ThroughputPoint[];
}

function valueAt(points: ThroughputPoint[], key: 'downloadMbps' | 'uploadMbps', seconds: number): number | null {
  const samples = points
    .filter((point): point is ThroughputPoint & Record<typeof key, number> => typeof point[key] === 'number')
    .map((point) => ({ seconds: point.seconds, value: point[key] }))
    .sort((left, right) => left.seconds - right.seconds);

  if (!samples.length) return null;
  if (seconds <= samples[0].seconds) return samples[0].value;
  const last = samples[samples.length - 1];
  if (seconds >= last.seconds) return last.value;

  for (let index = 1; index < samples.length; index += 1) {
    const right = samples[index];
    if (right.seconds >= seconds) {
      const left = samples[index - 1];
      const fraction = (seconds - left.seconds) / (right.seconds - left.seconds);
      return left.value + (right.value - left.value) * fraction;
    }
  }
  return last.value;
}

export function ThroughputTooltip({ active, label, points }: ThroughputTooltipProps) {
  if (!active || label == null) return null;
  const seconds = Number(label);
  if (!Number.isFinite(seconds)) return null;

  const download = valueAt(points, 'downloadMbps', seconds);
  const upload = valueAt(points, 'uploadMbps', seconds);
  const format = (value: number | null) => value == null ? '—' : `${value.toFixed(2)} Mbps`;

  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2 shadow-lg">
      <p className="text-xs font-medium text-foreground">Elapsed {seconds.toFixed(1)} sec</p>
      <div className="mt-1.5 space-y-1 text-xs">
        <p className="text-emerald-500">Download: {format(download)}</p>
        <p className="text-blue-500">Upload: {format(upload)}</p>
      </div>
    </div>
  );
}
