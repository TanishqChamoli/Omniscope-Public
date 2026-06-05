import { useId } from 'react';

/** A single point in sparkline-local SVG coordinate space. */
export interface SparklinePoint {
  x: number;
  y: number;
}

/** Geometry inputs for {@link scaleSparkline}. */
export interface SparklineScaleOptions {
  /** Total viewBox width in user units. */
  width: number;
  /** Total viewBox height in user units. */
  height: number;
  /** Vertical inset (px) kept clear top & bottom so strokes aren't clipped. */
  padding?: number;
}

/**
 * Map a numeric series to SVG coordinates inside a `width × height` viewBox.
 *
 * - **x**: evenly distributed left→right across the full width (first sample at
 *   `x=0`, last at `x=width`).
 * - **y**: inverted for SVG's top-left origin so the series *maximum* sits near
 *   the top and the *minimum* near the bottom, inset by `padding`.
 * - A **flat series** (all values equal) is centred vertically; a **single**
 *   sample is placed dead-centre.
 *
 * Pure and deterministic. The unit of `values` is irrelevant — the series is
 * auto-scaled to its own min/max, which is exactly what a sparkline wants.
 *
 * @param values - The data series, oldest→newest.
 * @param options - viewBox geometry.
 * @returns One {@link SparklinePoint} per input value (same order); empty input
 *   yields an empty array.
 */
export function scaleSparkline(
  values: number[],
  options: SparklineScaleOptions,
): SparklinePoint[] {
  const { width, height, padding = 1 } = options;
  const n = values.length;
  if (n === 0) return [];
  if (n === 1) return [{ x: width / 2, y: height / 2 }];

  const usableHeight = Math.max(0, height - padding * 2);

  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const range = max - min;

  return values.map((v, i) => {
    const x = (i / (n - 1)) * width;
    // Flat series → centre line; otherwise normalise [0,1] then invert for SVG.
    const norm = range === 0 ? 0.5 : (v - min) / range;
    const y = padding + (1 - norm) * usableHeight;
    return { x, y };
  });
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Build an SVG path `d` string ("M … L …") through the given points.
 *
 * @returns A polyline path, or `""` for fewer than two points (a single point
 *   has no line to draw).
 */
export function buildSparklinePath(points: SparklinePoint[]): string {
  if (points.length < 2) return '';
  const [first, ...rest] = points;
  if (!first) return '';
  const head = `M ${round(first.x)} ${round(first.y)}`;
  const tail = rest.map((p) => `L ${round(p.x)} ${round(p.y)}`).join(' ');
  return `${head} ${tail}`;
}

/**
 * Build a *closed* SVG path that fills the area between the line and the bottom
 * of the viewBox — used for the subtle gradient under the sparkline.
 *
 * @param points - Scaled points (from {@link scaleSparkline}).
 * @param height - viewBox height; the area closes down to `y = height`.
 * @returns A closed path, or `""` for fewer than two points.
 */
export function buildSparklineAreaPath(points: SparklinePoint[], height: number): string {
  if (points.length < 2) return '';
  const first = points[0];
  const last = points[points.length - 1];
  if (!first || !last) return '';
  const line = buildSparklinePath(points);
  return `${line} L ${round(last.x)} ${round(height)} L ${round(first.x)} ${round(height)} Z`;
}

/** Props for the {@link Sparkline} inline chart. */
export interface SparklineProps {
  /** Data series, oldest→newest. Non-finite values should be filtered out by the caller. */
  values: number[];
  /** viewBox width (display width is controlled via `className`). */
  width?: number;
  /** viewBox + display height. */
  height?: number;
  /** Stroke/marker colour (any CSS colour). */
  color?: string;
  /** Draw the gradient area fill under the line. */
  fill?: boolean;
  /** Accessible description of what the chart shows. */
  ariaLabel?: string;
  className?: string;
}

/**
 * A tiny, dependency-free inline SVG sparkline.
 *
 * Auto-scales its `values` to fill the viewBox, draws a smooth-cornered line,
 * an optional gradient area fill, and a marker dot on the latest sample. Renders
 * responsively (stretches to the container width via `preserveAspectRatio`).
 */
export function Sparkline({
  values,
  width = 280,
  height = 36,
  color = 'var(--accent-cyan)',
  fill = true,
  ariaLabel,
  className,
}: SparklineProps) {
  const gradientId = useId();
  const points = scaleSparkline(values, { width, height, padding: 3 });
  const linePath = buildSparklinePath(points);
  const areaPath = fill ? buildSparklineAreaPath(points, height) : '';
  const last = points.length > 0 ? points[points.length - 1] : undefined;

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      height={height}
      preserveAspectRatio="none"
      role="img"
      aria-label={ariaLabel}
      className={className}
    >
      {fill && areaPath && (
        <>
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.35} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <path d={areaPath} fill={`url(#${gradientId})`} stroke="none" />
        </>
      )}
      {linePath && (
        <path
          d={linePath}
          fill="none"
          stroke={color}
          strokeWidth={1.5}
          strokeLinejoin="round"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      )}
      {last && <circle cx={last.x} cy={last.y} r={2.5} fill={color} />}
    </svg>
  );
}
