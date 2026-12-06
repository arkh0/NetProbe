import { useRef, useEffect, useCallback, useState, memo } from 'react';
import { createPortal } from 'react-dom';
import type { ProbeResult } from '@/types';
import { getLatencyColor } from '@/lib/latency';
import { formatLatency, formatTimestamp } from '@/lib/utils';
import { cn } from '@/lib/utils';

interface HeatTimelineProps {
  results: ProbeResult[];
  cubeSize?: number;
  gap?: number;
  className?: string;
  maxRows?: number;
  startIndex?: number;
}

interface VisibleSlice {
  results: ProbeResult[];
  startIndex: number;
  startRow: number;
}

function visibleSlice(
  results: ProbeResult[],
  cols: number,
  maxRows: number,
  startIndex: number
): VisibleSlice {
  if (cols <= 0 || results.length === 0) {
    return { results, startIndex, startRow: Math.floor(startIndex / Math.max(1, cols)) };
  }
  const nextIndex = startIndex + results.length;
  const lastRow = Math.floor((nextIndex - 1) / cols);
  const firstRow = Math.max(Math.floor(startIndex / cols), lastRow - maxRows + 1);
  const firstVisibleIndex = Math.max(0, firstRow * cols - startIndex);
  const afterLastVisibleIndex = Math.min(results.length, (lastRow + 1) * cols - startIndex);
  return {
    results: results.slice(firstVisibleIndex, afterLastVisibleIndex),
    startIndex: startIndex + firstVisibleIndex,
    startRow: firstRow,
  };
}

function HeatTimelineInner({
  results,
  cubeSize = 5,
  gap = 1,
  className,
  maxRows = 3,
  startIndex = 0,
}: HeatTimelineProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [tooltip, setTooltip] = useState<{
    clientX: number;
    clientY: number;
    result: ProbeResult;
  } | null>(null);
  const layoutRef = useRef({
    cols: 1,
    rows: maxRows,
    cell: cubeSize + gap,
    startIndex,
    startRow: Math.floor(startIndex),
  });
  const pointerRef = useRef<{ clientX: number; clientY: number } | null>(null);

  const updateTooltip = useCallback((point: { clientX: number; clientY: number }) => {
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const { cols, rows, cell, startIndex: visibleStart, startRow } = layoutRef.current;
    const col = Math.floor((point.clientX - rect.left) / cell);
    const row = Math.floor((point.clientY - rect.top) / cell);
    if (col < 0 || row < 0 || col >= cols || row >= rows) {
      setTooltip(null);
      return;
    }
    const slice = visibleSlice(results, cols, rows, startIndex);
    const index = (startRow + row) * cols + col - visibleStart;
    const result = slice.results[index];
    setTooltip(result ? { ...point, result } : null);
  }, [results, startIndex]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, container.clientWidth);
    const cell = cubeSize + gap;
    const cols = Math.max(1, Math.floor(width / cell));
    const height = maxRows * cell;

    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const slice = visibleSlice(results, cols, maxRows, startIndex);

    for (let i = 0; i < slice.results.length; i++) {
      const r = slice.results[i];
      const sampleIndex = slice.startIndex + i;
      const col = sampleIndex % cols;
      const row = Math.floor(sampleIndex / cols) - slice.startRow;
      if (row < 0 || row >= maxRows) continue;
      const x = col * cell;
      const y = row * cell;
      ctx.fillStyle = getLatencyColor(r.latency, r.status);
      ctx.globalAlpha = r.status === 'timeout' ? 0.5 : 0.95;
      const s = cubeSize;
      const radius = 1;
      ctx.beginPath();
      ctx.moveTo(x + radius, y);
      ctx.arcTo(x + s, y, x + s, y + s, radius);
      ctx.arcTo(x + s, y + s, x, y + s, radius);
      ctx.arcTo(x, y + s, x, y, radius);
      ctx.arcTo(x, y, x + s, y, radius);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    layoutRef.current = { cols, rows: maxRows, cell, startIndex: slice.startIndex, startRow: slice.startRow };
    if (pointerRef.current) updateTooltip(pointerRef.current);
  }, [results, cubeSize, gap, maxRows, startIndex, updateTooltip]);

  useEffect(() => {
    draw();
  }, [draw]);

  useEffect(() => {
    const onResize = () => draw();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [draw]);

  const handlePointerMove = (e: React.PointerEvent) => {
    const point = { clientX: e.clientX, clientY: e.clientY };
    pointerRef.current = point;
    updateTooltip(point);
  };

  const height = maxRows * (cubeSize + gap);

  // Position portal tooltip near cursor without clipping parent overflow
  const tooltipNode =
    tooltip &&
    createPortal(
      <div
        className="pointer-events-none fixed z-[9999] rounded-md border border-border bg-popover px-2 py-1 text-xs shadow-lg"
        style={{
          left: Math.min(tooltip.clientX + 12, window.innerWidth - 140),
          top: Math.max(8, tooltip.clientY - 56),
        }}
      >
        <div className="font-mono">{formatLatency(tooltip.result.latency)}</div>
        <div className="text-muted-foreground">{formatTimestamp(tooltip.result.timestamp)}</div>
        <div className="capitalize text-muted-foreground">{tooltip.result.status}</div>
      </div>,
      document.body
    );

  return (
    <div
      ref={containerRef}
      className={cn('relative w-full select-none overflow-hidden rounded bg-black/25', className)}
      style={{ height }}
      onPointerMove={handlePointerMove}
      onPointerLeave={() => {
        pointerRef.current = null;
        setTooltip(null);
      }}
    >
      <canvas
        ref={canvasRef}
        className="cursor-crosshair touch-none"
        role="img"
        aria-label="Latency heat grid"
      />
      {tooltipNode}
    </div>
  );
}

export const HeatTimeline = memo(HeatTimelineInner);
