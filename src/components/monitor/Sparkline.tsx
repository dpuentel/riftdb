export interface SparklineProps {
  values: number[];
  color?: string;
  height?: number;
  width?: number;
  ariaLabel?: string;
}

export function Sparkline({
  values,
  color = "var(--accent)",
  height = 28,
  width = 120,
  ariaLabel = "Metric trend",
}: SparklineProps) {
  if (values.length === 0) {
    return (
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        aria-label={ariaLabel}
        className="w-full overflow-visible opacity-40"
      >
        <line
          x1={0}
          y1={height / 2}
          x2={width}
          y2={height / 2}
          stroke={color}
          strokeWidth={1.25}
          strokeDasharray="2 3"
        />
      </svg>
    );
  }

  const pts = values.length === 1 ? [values[0]!, values[0]!] : values;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = max - min;
  const padY = 3;
  const usableH = Math.max(4, height - padY * 2);

  const coords = pts.map((v, idx) => {
    const x = pts.length > 1 ? (idx / (pts.length - 1)) * width : width;
    const norm = span > 0 ? (v - min) / span : 0.5;
    const y = padY + (1 - norm) * usableH;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const linePoints = coords.join(" ");
  const areaPoints = `0,${height} ${linePoints} ${width},${height}`;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-label={ariaLabel}
      className="w-full overflow-visible"
    >
      <polygon points={areaPoints} fill={color} fillOpacity={0.12} />
      <polyline
        fill="none"
        stroke={color}
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        points={linePoints}
      />
    </svg>
  );
}
