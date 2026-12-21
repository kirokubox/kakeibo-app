// グラフ（SVGで手描き。ライブラリは使わない）。円グラフ・折れ線・棒（まとめて／積み上げ）＋線
import { selectedBar } from "./chartSelection";
import type { LocalPick } from "./chartSelection";
import { useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { formatYen } from "./money";

/** 軸の目盛り用：12,345 → 1.2万、1,234 → 1,234 */
export function formatCompact(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? "−" : "";
  if (abs >= 100_000_000) return `${sign}${trim(abs / 100_000_000)}億`;
  if (abs >= 10_000) return `${sign}${trim(abs / 10_000)}万`;
  return `${sign}${abs.toLocaleString("ja-JP")}`;
}

function trim(n: number): string {
  return n >= 100 ? String(Math.round(n)) : String(Math.round(n * 10) / 10);
}

export interface LegendItem {
  label: string;
  color: string;
}

export function Legend({ items }: { items: readonly LegendItem[] }) {
  return (
    <ul className="legend">
      {items.map((i) => (
        <li key={i.label}>
          <span className="legend-dot" style={{ background: i.color }} />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

// ---- 円グラフ（ドーナツ） ----

export interface PieSlice {
  key: string;
  label: string;
  value: number;
  color: string;
}

interface PieProps {
  slices: readonly PieSlice[];
  /** 中央に出す文字（合計など） */
  center?: { top: string; bottom: string };
  onSelect?: (key: string) => void;
}

export function PieChart({ slices, center, onSelect }: PieProps) {
  const size = 200;
  const stroke = 38;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const total = slices.reduce((s, x) => s + x.value, 0);
  let offset = 0;
  return (
    <svg className="chart pie" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`円グラフ。${slices.map((s) => `${s.label} ${formatYen(s.value)}`).join("、")}`}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--kb-surface-2)" strokeWidth={stroke} />
      {total > 0 &&
        slices.map((s) => {
          const len = (s.value / total) * c;
          const el = (
            <circle
              key={s.key}
              cx={size / 2}
              cy={size / 2}
              r={r}
              fill="none"
              stroke={s.color}
              strokeWidth={stroke}
              strokeDasharray={`${Math.max(len - (slices.length > 1 ? 1.5 : 0), 0)} ${c - len + (slices.length > 1 ? 1.5 : 0)}`}
              strokeDashoffset={-offset}
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
              className={onSelect ? "pie-slice clickable" : "pie-slice"}
              onClick={onSelect ? () => onSelect(s.key) : undefined}
            >
              <title>{`${s.label} ${formatYen(s.value)}`}</title>
            </circle>
          );
          offset += len;
          return el;
        })}
      {center && (
        <>
          <text x={size / 2} y={size / 2 - 4} textAnchor="middle" className="chart-center-top">
            {center.top}
          </text>
          <text x={size / 2} y={size / 2 + 16} textAnchor="middle" className="chart-center-bottom">
            {center.bottom}
          </text>
        </>
      )}
    </svg>
  );
}

// ---- 軸 ----

const W = 340;
const PAD = { left: 40, right: 8, top: 10, bottom: 22 };

interface Scale {
  min: number;
  max: number;
  y: (v: number) => number;
  ticks: number[];
}

function makeScale(values: readonly number[], height: number): Scale {
  let min = Math.min(0, ...values);
  let max = Math.max(0, ...values);
  if (max === min) max = min + 1;
  // 目盛りを切りのよい数に（最大を 1・2・5 の倍数に切り上げる）
  const span = max - min;
  const mag = Math.pow(10, Math.floor(Math.log10(span / 3)));
  const stepBase = span / 3 / mag;
  const step = (stepBase <= 1 ? 1 : stepBase <= 2 ? 2 : stepBase <= 5 ? 5 : 10) * mag;
  max = Math.ceil(max / step) * step;
  min = Math.floor(min / step) * step;
  const ticks: number[] = [];
  for (let v = min; v <= max + step / 2; v += step) ticks.push(v);
  const plotH = height - PAD.top - PAD.bottom;
  return { min, max, y: (v) => PAD.top + plotH - ((v - min) / (max - min)) * plotH, ticks };
}

function Axes({ scale, height, labels, every, current }: { current?: number; scale: Scale; height: number; labels: readonly string[]; every: number }) {
  const plotW = W - PAD.left - PAD.right;
  const slot = plotW / labels.length;
  return (
    <>
      {scale.ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.left} x2={W - PAD.right} y1={scale.y(t)} y2={scale.y(t)} className={t === 0 ? "axis-zero" : "axis-grid"} />
          <text x={PAD.left - 4} y={scale.y(t) + 3} textAnchor="end" className="axis-label">
            {formatCompact(t)}
          </text>
        </g>
      ))}
      {labels.map((l, i) =>
        (i % every === 0 && i <= labels.length - 1 - every) || i === labels.length - 1 ? (
          <text key={i} x={PAD.left + slot * (i + 0.5)} y={height - 6} textAnchor="middle" className="axis-label">
            {l}
          </text>
        ) : null,
      )}
      {current !== undefined && current >= 0 && <circle cx={PAD.left + slot * (current + 0.5)} cy={height - PAD.bottom + 4} r={2.5} className="axis-current" />}
    </>
  );
}

// ---- 折れ線 ----

export interface LineSeries {
  key: string;
  label: string;
  color: string;
  values: ReadonlyArray<number | null>;
}

interface LineProps {
  selected?: number;
  /** 今日を含む期間の棒（選択とは別の印） */
  current?: number;
  onSelect?: (index: number) => void;
  labels: readonly string[];
  series: readonly LineSeries[];
  height?: number;
  ariaLabel: string;
}

interface ChartColumnProps {
  labels: readonly string[];
  series: readonly LineSeries[];
  ariaLabel: string;
  height: number;
  selected?: number;
  current?: number;
  onSelect?: (index: number) => void;
  children: ReactNode;
}

function ChartColumns({ labels, series, ariaLabel, height, selected, current, onSelect, children }: ChartColumnProps) {
  return (
    <div className="chart-columns" role="group" aria-label={ariaLabel}>
      <svg className="chart" viewBox={`0 0 ${W} ${height}`} aria-hidden="true">
        {children}
      </svg>
      {onSelect && <div className="chart-column-buttons" style={{ left: `${100 * PAD.left / W}%`, right: `${100 * PAD.right / W}%` }}>
        {labels.map((label, i) => {
          const amounts = series.flatMap((item) => item.values[i] == null ? [] : [`${item.label} ${formatYen(item.values[i]!)}`]);
          return <button type="button" key={i} aria-pressed={selected === i}
            aria-label={[i === current ? `${label}（今日を含む）` : label, ...amounts].join("、")} onClick={() => onSelect(i)} />;
        })}
      </div>}
    </div>
  );
}

function ChartMarks({ selected, count, height, children }: { selected?: number; count: number; height: number; children: ReactNode }) {
  const clip = useId();
  if (selected === undefined) return <>{children}</>;
  const slot = (W - PAD.left - PAD.right) / count;
  return <>
    <defs><clipPath id={clip}><rect x={PAD.left + slot * selected} y={0} width={slot} height={height} /></clipPath></defs>
    <g opacity={0.3}>{children}</g>
    <g clipPath={`url(#${clip})`}>{children}</g>
  </>;
}

function Lines({ series, labels, scale }: { series: readonly LineSeries[]; labels: readonly string[]; scale: Scale }) {
  const slot = (W - PAD.left - PAD.right) / labels.length;
  const x = (i: number) => PAD.left + slot * (i + 0.5);
  return <>{series.map((s) => {
    let d = "";
    let pen = false;
    s.values.forEach((v, i) => {
      if (v === null) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${scale.y(v).toFixed(1)}`;
      pen = true;
    });
    return (
      <g key={s.key}>
        <path d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {s.values.map((v, i) => v === null ? null : (
          <circle key={i} cx={x(i)} cy={scale.y(v)} r={2.5} fill={s.color}>
            <title>{`${s.label} ${labels[i]} ${formatYen(v)}`}</title>
          </circle>
        ))}
      </g>
    );
  })}</>;
}

export function LineChart({ labels, series, height = 170, ariaLabel, selected, current, onSelect }: LineProps) {
  const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const scale = makeScale(all, height);
  return (
    <ChartColumns {...{ labels, series, height, ariaLabel, selected, current, onSelect }}>
      <Axes scale={scale} height={height} labels={labels} every={2} current={current} />
      <ChartMarks selected={selected} count={labels.length} height={height}>
        <Lines {...{ labels, series, scale }} />
      </ChartMarks>
    </ChartColumns>
  );
}

// ---- 棒（まとめて／積み上げ）＋線 ----

export interface BarSeries {
  key: string;
  label: string;
  color: string;
  values: readonly number[];
}

interface BarProps {
  selected?: number;
  /** 今日を含む期間の棒（選択とは別の印） */
  current?: number;
  labels: readonly string[];
  series: readonly BarSeries[];
  stacked?: boolean;
  /** 棒に重ねる線（予算・差額など。null＝その月は無し） */
  line?: LineSeries;
  height?: number;
  ariaLabel: string;
  onSelect?: (index: number) => void;
}

export function BarChart({ labels, series, stacked = false, line, height = 170, ariaLabel, selected, current, onSelect }: BarProps) {
  const n = labels.length;
  const values: number[] = [];
  if (stacked) {
    for (let i = 0; i < n; i++) values.push(series.reduce((s, x) => s + (x.values[i] ?? 0), 0));
  } else {
    for (const s of series) values.push(...s.values);
  }
  if (line) values.push(...line.values.filter((v): v is number => v !== null));
  const scale = makeScale(values, height);
  const plotW = W - PAD.left - PAD.right;
  const slot = plotW / n;
  const inner = slot * 0.7;
  const barW = stacked ? inner : inner / series.length;
  const x0 = (i: number) => PAD.left + slot * i + (slot - inner) / 2;
  return (
    <ChartColumns labels={labels} series={line ? [...series, line] : series} {...{ height, ariaLabel, selected, current, onSelect }}>
      <Axes scale={scale} height={height} labels={labels} every={2} current={current} />
      <ChartMarks selected={selected} count={n} height={height}>
        {labels.map((label, i) => {
          if (stacked) {
            let acc = 0;
            return (
              <g key={i}>
                {series.map((s) => {
                  const v = s.values[i] ?? 0;
                  const y1 = scale.y(acc + v);
                  const y0 = scale.y(acc);
                  acc += v;
                  if (v <= 0) return null;
                  return (
                    <rect key={s.key} x={x0(i)} y={y1} width={barW} height={Math.max(y0 - y1, 0)} fill={s.color}>
                      <title>{`${label} ${s.label} ${formatYen(v)}`}</title>
                    </rect>
                  );
                })}
              </g>
            );
          }
          return (
            <g key={i}>
              {series.map((s, k) => {
                const v = s.values[i] ?? 0;
                const yv = scale.y(v);
                const yz = scale.y(0);
                return (
                  <rect key={s.key} x={x0(i) + barW * k} y={Math.min(yv, yz)} width={Math.max(barW - 1, 1)} height={Math.abs(yz - yv)} fill={s.color} rx={1}>
                    <title>{`${label} ${s.label} ${formatYen(v)}`}</title>
                  </rect>
                );
              })}
            </g>
          );
        })}
        {line && <Lines labels={labels} series={[line]} scale={scale} />}
      </ChartMarks>
    </ChartColumns>
  );
}

type ChartDetailRow = { key: string; label: string; value: number | null; text?: string };

/** 画面全体の期間と連動させる指定（v4.8.0） */
export interface ChartLink {
  /** 選んだ期間と両端が同じ棒（無ければ -1） */
  selected: number;
  /** 選んだ期間。変わったら、グラフの中だけの選択は捨てる */
  scope: string;
  /** 今日を含む期間の棒（無ければ -1） */
  current: number;
  /** 棒を押した。画面全体の期間を動かしたら true。false なら、このグラフの中だけで選ぶ */
  onSelect: (index: number, chart: HTMLElement | null) => boolean;
}

/** 棒を押して選べるグラフ。link があれば画面全体の期間と連動し、無ければグラフの中だけで選ぶ（期間の中の内訳など） */
export function SelectableChart({ labels, rows, children, link, detail = true, unmatched }: {
  labels: readonly string[];
  rows: (index: number) => readonly ChartDetailRow[];
  children: (selection: { selected?: number; current?: number; onSelect: (index: number) => void }) => ReactNode;
  link?: ChartLink;
  /** 選んだ棒の数字を下に出すか（画面の上の合計と同じ数字になるときは出さない） */
  detail?: boolean;
  /** 選んだ期間と同じ棒が無いときに、数字の代わりに出す言葉 */
  unmatched?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [local, setLocal] = useState<LocalPick | null>(null);
  const [expanded, setExpanded] = useState(false);
  if (!labels.length) return null;
  const selected = selectedBar(labels.length, link, local);
  const entries = selected < 0 ? [] : rows(selected);
  const ordered = entries.length > 6 ? [...entries].sort((a, b) => (b.value ?? 0) - (a.value ?? 0)) : entries;
  const rest = ordered.length > 6 ? ordered.slice(5) : [];
  return <div ref={box}>
    {children({ selected: selected < 0 ? undefined : selected, current: link?.current, onSelect: (next) => {
      if (next === selected) return;
      setLocal(link?.onSelect(next, box.current) ? null : { index: next, scope: link?.scope ?? "" });
      if (!link) setExpanded(false);
    } })}
    {detail && selected < 0 && unmatched && <div className="chart-detail"><p className="field-hint">{unmatched}</p></div>}
    {detail && selected >= 0 && <div className="chart-detail">
      <h3>{labels[selected]}</h3>
      <dl className="rows">
        {(rest.length && !expanded ? ordered.slice(0, 5) : ordered).map((row) => (
          <div key={row.key} className="row"><dt>{row.label}</dt><dd>{row.text ?? (row.value === null ? "—" : formatYen(row.value))}</dd></div>
        ))}
      </dl>
      {rest.length > 0 && <button type="button" className="text-btn chart-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? "たたむ" : `ほか${rest.length}件 合計${formatYen(rest.reduce((sum, row) => sum + (row.value ?? 0), 0))}`}
      </button>}
    </div>}
  </div>;
}
