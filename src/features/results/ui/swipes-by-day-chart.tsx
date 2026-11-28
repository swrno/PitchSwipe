"use client";

import * as React from "react";

import { axisIndexes, labelIndexes, yScale, type DayPoint, type SwipesByDay } from "@/features/results/daily";
import { cn } from "@/shared/lib/utils";

import { Panel } from "./segment-parts";

type SeriesKey = "swipes" | "saidYes" | "joined";

interface Series {
  key: SeriesKey;
  label: string;
  /** Tailwind stroke/fill/bg token classes only. */
  line: string;
  dot: string;
  swatch: string;
  dash?: string;
  /** Label sits above (-1) or below (+1) its point. */
  side: -1 | 1;
}

const SERIES: Series[] = [
  { key: "swipes", label: "Swipes", line: "stroke-foreground", dot: "fill-foreground", swatch: "bg-foreground", side: -1 },
  { key: "saidYes", label: "Said yes", line: "stroke-accent", dot: "fill-accent", swatch: "bg-accent", side: 1 },
  { key: "joined", label: "Joined", line: "stroke-muted-foreground", dot: "fill-muted-foreground", swatch: "bg-muted-foreground", dash: "4 4", side: 1 },
];

const H = 240;
const PAD = { top: 22, right: 16, bottom: 30, left: 34 };
const LABEL_W = 26; // room one value label needs along the x axis

/** Width of the element, so the SVG is drawn at real pixels and the text stays readable on a phone. */
function useWidth(initial: number) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [w, setW] = React.useState(initial);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const sync = () => setW(Math.max(240, Math.floor(el.getBoundingClientRect().width)));
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, w };
}

/** Share of the day's swipes, for the tooltip: "58%". Code-computed, never shown for 0 swipes. */
const shareOf = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "");

function Chart({ view, width }: { view: SwipesByDay; width: number }) {
  const [hover, setHover] = React.useState<number | null>(null);
  const series = SERIES.filter((s) => s.key !== "joined" || view.hasJoined);
  const days = view.days;
  const n = days.length;
  const plotW = width - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const dataMax = Math.max(...days.map((d) => d.swipes), 1);
  const { max, ticks } = yScale(dataMax);
  const X = (i: number) => PAD.left + (n === 1 ? plotW / 2 : (plotW * i) / (n - 1));
  const Y = (v: number) => PAD.top + plotH * (1 - v / max);
  const maxLabels = Math.max(2, Math.floor(plotW / LABEL_W));
  const xTicks = axisIndexes(n, Math.max(2, Math.floor(plotW / 64)));
  const showDots = n <= 31;
  const valueOf = (d: DayPoint, k: SeriesKey) => d[k];

  // Nearest day to a pointer x, in SVG pixels (the SVG is drawn 1:1 with its box).
  const indexAt = (x: number) => (n === 1 ? 0 : Math.min(n - 1, Math.max(0, Math.round(((x - PAD.left) / plotW) * (n - 1)))));
  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const box = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
    if (box) setHover(indexAt(e.clientX - box.left));
  };
  const onKey = (e: React.KeyboardEvent<SVGSVGElement>) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      setHover((h) => Math.min(n - 1, Math.max(0, (h ?? (e.key === "ArrowRight" ? -1 : n)) + (e.key === "ArrowRight" ? 1 : -1))));
    } else if (e.key === "Escape") setHover(null);
  };
  const day = hover === null ? null : days[hover];
  const tipLeft = hover === null ? 0 : X(hover);
  const tipFlip = tipLeft > width - 170;

  return (
    <div className="relative">
    <svg
      width={width}
      height={H}
      viewBox={`0 0 ${width} ${H}`}
      role="img"
      aria-label={`Swipes by day. ${view.summary}. Use the left and right arrow keys to read each day.`}
      tabIndex={0}
      onKeyDown={onKey}
      onBlur={() => setHover(null)}
      className="block max-w-full rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.left} x2={width - PAD.right} y1={Y(t)} y2={Y(t)} className="stroke-border" strokeWidth={1} />
          <text x={PAD.left - 6} y={Y(t) + 4} textAnchor="end" className="fill-muted-foreground text-[11px]">
            {t}
          </text>
        </g>
      ))}
      {xTicks.map((i) => (
        <text
          key={days[i].date}
          x={X(i)}
          y={H - 8}
          textAnchor={i === 0 && n > 1 ? "start" : i === n - 1 && n > 1 ? "end" : "middle"}
          className="fill-muted-foreground text-[11px]"
        >
          {days[i].label}
        </text>
      ))}
      {[...series].reverse().map((s) => (
        <g key={s.key}>
          {n > 1 && (
            <polyline
              points={days.map((d, i) => `${X(i).toFixed(1)},${Y(valueOf(d, s.key)).toFixed(1)}`).join(" ")}
              fill="none"
              className={s.line}
              strokeWidth={s.key === "swipes" ? 2.25 : 2}
              strokeDasharray={s.dash}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          )}
          {days.map((d, i) =>
            showDots || i === n - 1 ? <circle key={d.date} cx={X(i)} cy={Y(valueOf(d, s.key))} r={s.key === "swipes" ? 3.5 : 3} className={s.dot} /> : null,
          )}
        </g>
      ))}
      {series.filter((s) => s.key !== "joined").map((s) => {
        const values = days.map((d) => valueOf(d, s.key));
        const picked = labelIndexes(values, maxLabels);
        return [...picked].map((i) => {
          const v = values[i];
          // The same number twice at one point (e.g. swipes = said yes) is printed once, on the first series.
          const dup = series.some((o) => o.key !== s.key && series.indexOf(o) < series.indexOf(s) && valueOf(days[i], o.key) === v);
          if (dup || i === hover) return null;
          const x = Math.min(width - PAD.right, Math.max(PAD.left, X(i)));
          return (
            <text
              key={`${s.key}-${i}`}
              x={x}
              y={Y(v) + (s.side === -1 || Y(v) + 17 > PAD.top + plotH + 4 ? -9 : 17)}
              textAnchor="middle"
              className="fill-foreground text-[11px] font-bold"
              stroke="var(--card)"
              strokeWidth={3}
              paintOrder="stroke"
            >
              {v}
            </text>
          );
        });
      })}
      {hover !== null && (
        <g pointerEvents="none">
          <line x1={X(hover)} x2={X(hover)} y1={PAD.top} y2={PAD.top + plotH} className="stroke-muted-foreground" strokeWidth={1} strokeDasharray="3 3" />
          {series.map((s) => (
            <circle key={s.key} cx={X(hover)} cy={Y(valueOf(days[hover], s.key))} r={5} className={s.dot} stroke="var(--card)" strokeWidth={2} />
          ))}
        </g>
      )}
      {/* One hit area over the plot: the nearest day follows the pointer. */}
      <rect
        x={PAD.left - 8}
        y={PAD.top}
        width={plotW + 16}
        height={plotH}
        fill="transparent"
        onPointerMove={onMove}
        onPointerDown={onMove}
        onPointerLeave={() => setHover(null)}
      />
    </svg>
    {day && (
      <div
        role="status"
        className="pointer-events-none absolute z-10 min-w-36 rounded-lg border border-border bg-card px-3 py-2 text-sm shadow-lg ring-1 ring-foreground/5"
        style={{ top: PAD.top, left: tipFlip ? undefined : tipLeft + 12, right: tipFlip ? width - tipLeft + 12 : undefined }}
      >
        <p className="mb-1 font-semibold text-foreground">{day.label}</p>
        <ul className="space-y-0.5">
          {series.map((s) => (
            <li key={s.key} className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-2 text-muted-foreground">
                <span aria-hidden className={cn("size-2 rounded-full", s.swatch)} />
                {s.label}
              </span>
              <span className="font-semibold tabular-nums text-foreground">
                {valueOf(day, s.key)}
                {s.key !== "swipes" && day.swipes > 0 ? <span className="ml-1 font-normal text-muted-foreground">{shareOf(valueOf(day, s.key), day.swipes)}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      </div>
    )}
    </div>
  );
}

function Legend({ view }: { view: SwipesByDay }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
      {SERIES.filter((s) => s.key !== "joined" || view.hasJoined).map((s) => (
        <li key={s.key} className="flex items-center gap-2">
          <span
            aria-hidden
            className={cn("h-0.5 w-5 rounded-full", s.swatch)}
            style={s.dash ? { backgroundImage: "linear-gradient(90deg, var(--muted-foreground) 50%, transparent 50%)", backgroundSize: "8px 100%", backgroundColor: "transparent" } : undefined}
          />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

/** "Swipes by day" card: two or three hand-drawn SVG lines with value labels. All numbers are filled by code. */
export function SwipesByDayPanel({ view }: { view: SwipesByDay }) {
  const { ref, w } = useWidth(640);
  const empty = view.totals.swipes === 0;
  const first = view.days[0];
  const last = view.days[view.days.length - 1];
  return (
    <Panel icon="daily" title="Swipes by day" subtitle={empty ? view.timeZone.replace(/_/g, " ") : `${view.days.length} days · ${view.timeZone.replace(/_/g, " ")}`}>
      {empty ? (
        <p className="rounded-xl bg-muted p-4 text-sm text-muted-foreground">No counted swipes yet, so there is no day-by-day line to draw.</p>
      ) : (
        <>
          <p className="text-base font-extrabold text-foreground">{view.summary}</p>
          <Legend view={view} />
          <div ref={ref} className="w-full min-w-0 overflow-hidden">
            <Chart view={view} width={w} />
          </div>
          <p className="text-sm text-muted-foreground">
            {view.totals.swipes} swipes · {view.totals.saidYes} said yes · {view.totals.joined} joined, {first.label} to {last.label}.
            {view.capped ? " Only the last 60 days are drawn." : ""} Hover or tap a day to see its numbers. Days with no swipes show 0. Joined counts the swipe day of people who left an email.
          </p>
        </>
      )}
    </Panel>
  );
}
