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

function Chart({ view, width }: { view: SwipesByDay; width: number }) {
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

  return (
    <svg width={width} height={H} viewBox={`0 0 ${width} ${H}`} role="img" aria-label={`Swipes by day. ${view.summary}`} className="block max-w-full">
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
      {series.map((s) => {
        const values = days.map((d) => valueOf(d, s.key));
        const picked = labelIndexes(values, maxLabels);
        return [...picked].map((i) => {
          const v = values[i];
          // The same number twice at one point (e.g. swipes = said yes) is printed once, on the first series.
          const dup = series.some((o) => o.key !== s.key && series.indexOf(o) < series.indexOf(s) && valueOf(days[i], o.key) === v);
          if (dup) return null;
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
    </svg>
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
            {view.capped ? " Only the last 60 days are drawn." : ""} Days with no swipes show 0. Joined counts the swipe day of people who left an email.
          </p>
        </>
      )}
    </Panel>
  );
}
