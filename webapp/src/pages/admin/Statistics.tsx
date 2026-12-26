import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { ApiError, statisticsApi } from "../../api/client";
import type { Statistics } from "../../api/types";
import { Tr, locale, tr } from "../../i18n";

const CLIENT_COLORS: Record<string, string> = {
  web: "bg-indigo-500",
  app: "bg-emerald-500",
  mcp: "bg-amber-500",
  api: "bg-slate-400",
};
const CLIENT_LABELS: Record<string, string> = { web: tr("Web"), app: tr("Android app"), mcp: tr("MCP (assistants)"), api: tr("API & scripts") };

export const n = (v: number) => v.toLocaleString(locale());
export const bytes = (v: number | null | undefined): string => {
  if (v == null) return "—";
  if (v < 0) return `−${bytes(-v)}`;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let x = v, i = 0;
  while (x >= 1024 && i < units.length - 1) { x /= 1024; i++; }
  return `${x >= 100 || i === 0 ? Math.round(x) : x.toFixed(1)} ${units[i]}`;
};
/** Growth a day in words: shrinking is said so, not as a negative number of bytes. */
export const growth = (v: number | null | undefined) =>
  v == null ? "—" : Math.abs(v) < 1024 ? tr("steady") : v < 0 ? tr("shrinking, {n}/day", { n: bytes(-v) }) : tr("{n}/day", { n: bytes(v) });
export const AREA_LABELS: Record<string, string> = { attachments: tr("Attachment files"), database: tr("Database"), portability: tr("Portability archives") };
const tokens = (v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)} M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)} k` : String(v));

/** A bar per day, stacked by series. */
export function DayBars({ rows, series, height = 120 }: {
  rows: { day: string; [k: string]: number | string | null }[];
  series: { key: string; color: string; label: string }[];
  height?: number;
}) {
  const max = Math.max(1, ...rows.map((r) => series.reduce((s, x) => s + Number(r[x.key] ?? 0), 0)));
  return (
    <div>
      <div className="flex items-end gap-px" style={{ height }}>
        {rows.map((r) => {
          const total = series.reduce((s, x) => s + Number(r[x.key] ?? 0), 0);
          return (
            <div key={r.day} className="flex flex-1 flex-col-reverse" style={{ height: "100%" }}
                 title={`${r.day}: ${series.map((x) => `${x.label} ${n(Number(r[x.key] ?? 0))}`).join(", ")}`}>
              {series.map((x) => (
                <div key={x.key} className={x.color} style={{ height: `${(Number(r[x.key] ?? 0) / max) * 100}%` }} />
              ))}
              {total === 0 && <div className="h-px bg-slate-200" />}
            </div>
          );
        })}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-slate-400">
        <span>{rows[0]?.day}</span>
        <span>{tr("max {max}", { max: n(max) })}</span>
        <span>{rows[rows.length - 1]?.day}</span>
      </div>
      <div className="mt-1 flex flex-wrap gap-3 text-xs text-slate-600">
        {series.map((x) => (
          <span key={x.key} className="flex items-center gap-1">
            <span className={`inline-block h-2.5 w-2.5 rounded-sm ${x.color}`} /> {x.label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function Card({ title, children, hint }: { title: string; children: React.ReactNode; hint?: string }) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4">
      <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
      {hint && <p className="mb-2 text-xs text-slate-500">{hint}</p>}
      <div className={hint ? "" : "mt-2"}>{children}</div>
    </section>
  );
}

/** Up or down against the period before, in per cent. */
function Delta({ now, before }: { now: number; before: number }) {
  if (!before && !now) return null;
  if (!before) return <span className="ml-2 text-xs font-medium text-emerald-700" title={tr("nothing in the period before")}>{tr("new")}</span>;
  const pct = Math.round(((now - before) / before) * 100);
  const tone = pct > 0 ? "text-emerald-700" : pct < 0 ? "text-rose-700" : "text-slate-500";
  return <span className={`ml-2 text-xs font-medium ${tone}`} title={tr("{before} in the period before", { before: n(before) })}>
    {pct > 0 ? "▲" : pct < 0 ? "▼" : "="} {Math.abs(pct)}%</span>;
}

function Figure({ label, value, sub, before }: { label: string; value: string | number; sub?: string;
                                                 before?: { now: number; before: number } }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-4 py-3">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="text-2xl font-semibold tabular-nums text-slate-900">{typeof value === "number" ? n(value) : value}
        {before && <Delta now={before.now} before={before.before} />}</div>
      {sub && <div className="text-[11px] text-slate-400">{sub}</div>}
    </div>
  );
}

export function Table({ head, rows }: { head: string[]; rows: (string | number | React.ReactNode)[][] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-slate-500">
          <tr>{head.map((h, i) => <th key={i} className={`py-1 pr-3 font-normal ${i ? "text-right" : ""}`}>{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r, i) => (
            <tr key={i}>{r.map((c, j) => (
              <td key={j} className={`py-1 pr-3 ${j ? "text-right tabular-nums text-slate-600" : "font-mono text-xs text-slate-800"}`}>
                {typeof c === "number" ? n(c) : c}
              </td>
            ))}</tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={head.length} className="py-2 text-xs text-slate-400">{tr("Nothing yet.")}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

/** A 7-day moving average (fewer at the start). */
function smooth(values: number[], window = 7): number[] {
  return values.map((_, i) => {
    const part = values.slice(Math.max(0, i - window + 1), i + 1);
    return part.reduce((a, b) => a + b, 0) / part.length;
  });
}

/** Lines over the days: each series faint day by day, bold as its 7-day average. */
function TrendLines({ days, series, height = 160 }: {
  days: string[]; series: { label: string; color: string; values: number[] }[]; height?: number;
}) {
  const width = 600;
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  const x = (i: number) => (days.length <= 1 ? width / 2 : (i / (days.length - 1)) * width);
  const y = (v: number) => height - 4 - (v / max) * (height - 12);
  const path = (vs: number[]) => vs.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  return (
    <div>
      <svg viewBox={`0 0 ${width} ${height}`} className="h-40 w-full" preserveAspectRatio="none" role="img">
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={0} x2={width} y1={y(max * f)} y2={y(max * f)} stroke="#e2e8f0" strokeWidth={1} />
        ))}
        {series.map((s) => (
          <g key={s.label}>
            <path d={path(s.values)} fill="none" stroke={s.color} strokeOpacity={0.3} strokeWidth={1}
                  vectorEffect="non-scaling-stroke" />
            <path d={path(smooth(s.values))} fill="none" stroke={s.color} strokeWidth={2.5}
                  vectorEffect="non-scaling-stroke" />
          </g>
        ))}
      </svg>
      <div className="mt-1 flex justify-between text-[10px] text-slate-400">
        <span>{days[0]}</span><span>{tr("max {max} a day", { max: n(max) })}{" · "}{tr("bold: 7-day average")}</span><span>{days[days.length - 1]}</span>
      </div>
    </div>
  );
}

function Sparkline({ values }: { values: number[] }) {
  const max = Math.max(1, ...values);
  const w = 120, h = 24;
  const pts = smooth(values).map((v, i) => `${values.length <= 1 ? 0 : (i / (values.length - 1)) * w},${h - 2 - (v / max) * (h - 4)}`);
  const half = Math.floor(values.length / 2);
  const first = values.slice(0, half).reduce((a, b) => a + b, 0), second = values.slice(half).reduce((a, b) => a + b, 0);
  const color = second > first * 1.1 ? "#059669" : second < first * 0.9 ? "#e11d48" : "#64748b";
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="inline-block h-6 w-28" role="img"
         aria-label={second > first ? tr("growing") : second < first ? tr("slowing") : tr("steady")}>
      <polyline points={pts.join(" ")} fill="none" stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const TREND_SERIES: { id: string; label: string; color: string; of: (s: Statistics) => number[] }[] = [
  { id: "requests", label: tr("Requests"), color: "#6366f1", of: (s) => s.requests_per_day.map((d) => d.web + d.app + d.mcp + d.api) },
  { id: "people", label: tr("People"), color: "#e11d48", of: (s) => s.people_per_day.map((d) => d.all) },
  { id: "objects_new", label: tr("New objects"), color: "#059669", of: (s) => s.records_per_day.map((d) => d.objects_new) },
  { id: "objects_changed", label: tr("Changed objects"), color: "#6ee7b7", of: (s) => s.records_per_day.map((d) => d.objects_changed) },
  { id: "tickets_new", label: tr("New tickets"), color: "#d97706", of: (s) => s.records_per_day.map((d) => d.tickets_new) },
  { id: "tickets_changed", label: tr("Changed tickets"), color: "#fcd34d", of: (s) => s.records_per_day.map((d) => d.tickets_changed) },
  { id: "documents_new", label: tr("New documents"), color: "#4338ca", of: (s) => s.records_per_day.map((d) => d.documents_new) },
  { id: "documents_changed", label: tr("Changed documents"), color: "#a5b4fc", of: (s) => s.records_per_day.map((d) => d.documents_changed) },
  { id: "questions", label: tr("Ask questions"), color: "#0891b2", of: (s) => s.ask.questions_per_day.map((d) => d.questions) },
];

/** Activity over time: pick what to compare. */
function TrendsCard({ s }: { s: Statistics }) {
  const [picked, setPicked] = useState<Set<string>>(new Set(["tickets_new", "tickets_changed", "documents_changed"]));
  const days = s.records_per_day.map((d) => d.day);
  const toggle = (id: string) => setPicked((p) => { const q = new Set(p); if (q.has(id)) q.delete(id); else q.add(id); return q; });
  return (
    <Card title={tr("Trends")} hint={tr("Day by day (faint) and as a 7-day average (bold). Pick what to compare; each line is scaled with the others.")}>
      <div className="mb-2 flex flex-wrap gap-1.5">
        {TREND_SERIES.map((t) => (
          <button key={t.id} type="button" onClick={() => toggle(t.id)}
                  className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${picked.has(t.id)
                    ? "border-slate-400 bg-slate-100 text-slate-900" : "border-slate-200 text-slate-500"}`}>
            <span className="inline-block h-2 w-2 rounded-full" style={{ background: t.color }} /> {t.label}
          </button>
        ))}
      </div>
      {picked.size === 0 ? <p className="text-xs text-slate-400">{tr("Pick something to draw.")}</p> : (
        <TrendLines days={days} series={TREND_SERIES.filter((t) => picked.has(t.id))
          .map((t) => ({ label: t.label, color: t.color, values: t.of(s) }))} />
      )}
    </Card>
  );
}

const RECORD_KINDS = [
  { key: "objects", label: tr("Objects"), colors: ["bg-emerald-600", "bg-emerald-300"] },
  { key: "tickets", label: tr("Tickets"), colors: ["bg-amber-600", "bg-amber-300"] },
  { key: "documents", label: tr("Documents"), colors: ["bg-indigo-600", "bg-indigo-300"] },
] as const;

/** Records created and changed each day, by kind. */
function RecordsCard({ rows }: { rows: Statistics["records_per_day"] }) {
  const total = (k: string, op: string) => rows.reduce((t, r) => t + Number((r as Record<string, unknown>)[`${k}_${op}`] ?? 0), 0);
  return (
    <Card title={tr("New and changed records")} hint={tr("New: created that day, imports included (from the records themselves, so the whole history shows). Changed and deleted: edits, transitions, comments, revisions, links and deletions made through ARGUS (counted since version 1.35.37).")}>
      <div className="mb-3 grid grid-cols-3 gap-3">
        {RECORD_KINDS.map((k) => (
          <div key={k.key} className="rounded border border-slate-200 px-3 py-2">
            <div className="text-xs text-slate-500">{k.label}</div>
            <div className="text-sm tabular-nums text-slate-800">
              <Tr text="<b/> new" tags={{ b: () => <b>{n(total(k.key, "new"))}</b> }} />{" · "}<Tr text="<b/> changed" tags={{ b: () => <b>{n(total(k.key, "changed"))}</b> }} />
              {total(k.key, "deleted") > 0 && <>{" · "}{tr("{value} deleted", { value: n(total(k.key, "deleted")) })}</>}
            </div>
          </div>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <div className="mb-1 text-xs font-medium text-slate-600">{tr("New")}</div>
          <DayBars height={90} rows={rows} series={RECORD_KINDS.map((k) => ({ key: `${k.key}_new`, color: k.colors[0], label: k.label }))} />
        </div>
        <div>
          <div className="mb-1 text-xs font-medium text-slate-600">{tr("Changed")}</div>
          <DayBars height={90} rows={rows} series={RECORD_KINDS.map((k) => ({ key: `${k.key}_changed`, color: k.colors[1], label: k.label }))} />
        </div>
      </div>
    </Card>
  );
}

/** How ARGUS is used, counted without saying by whom. Administrators. */
const TABS = [
  { id: "usage", label: tr("Usage") },
  { id: "ai", label: tr("AI") },
  { id: "nerds", label: tr("Nerds") },
] as const;
type Tab = (typeof TABS)[number]["id"];

/** Storage moved to Administration → Storage; an old link to its tab lands there. */
export function StatisticsPage() {
  const [params] = useSearchParams();
  return params.get("tab") === "storage" ? <Navigate to="/admin/storage" replace /> : <StatisticsBody />;
}

function StatisticsBody() {
  const [days, setDays] = useState(30);
  const [params, setParams] = useSearchParams();
  const tab: Tab = (TABS.find((t) => t.id === params.get("tab"))?.id ?? "usage") as Tab;
  const setTab = (t: Tab) => setParams((p) => { p.set("tab", t); return p; }, { replace: true });
  const q = useQuery({ queryKey: ["statistics", days], queryFn: () => statisticsApi.get(days), retry: false,
                       refetchInterval: 60_000 });
  if (q.isError) {
    const forbidden = q.error instanceof ApiError && q.error.status === 403;
    return <p className="text-sm text-red-600">{forbidden ? tr("Admins only.") : tr("Could not load the statistics.")}</p>;
  }
  const s: Statistics | undefined = q.data;
  const sum = (rows: Record<string, unknown>[], key: string) => rows.reduce((t, r) => t + Number(r[key] ?? 0), 0);

  return (
    <div className="max-w-6xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">{tr("Statistics")}</h1>
          <p className="mt-1 text-sm text-slate-500">
            {tr("How ARGUS is used, counted without saying by whom: people are counted as a keyed hash, per five minutes.")}
          </p>
        </div>
        <label className="text-sm text-slate-600">
          {tr("Period")}{" "}
          <select value={days} onChange={(e) => setDays(Number(e.target.value))}
                  className="rounded border border-slate-300 px-2 py-1 text-sm">
            {[7, 30, 90, 365].map((d) => <option key={d} value={d}>{tr("last {d} days", { d })}</option>)}
          </select>
        </label>
      </div>
      {!s && <p className="text-sm text-slate-500">{tr("Loading…")}</p>}
      {s && !s.counting && (
        <p className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {tr("Counting is switched off on this installation (ARGUS_USAGE_STATS=0): only what the records themselves say is shown.")}
        </p>
      )}
      {s && (
        <>
          <nav className="flex flex-wrap gap-1 border-b border-slate-200" aria-label={tr("Statistics")}>
            {TABS.map((t) => (
              <button key={t.id} type="button" onClick={() => setTab(t.id)}
                      className={`-mb-px rounded-t border px-3 py-1.5 text-sm ${tab === t.id
                        ? "border-slate-200 border-b-white bg-white font-medium text-slate-900"
                        : "border-transparent text-slate-500 hover:text-slate-800"}`}>
                {t.label}
              </button>
            ))}
          </nav>

          {tab === "usage" && (
            <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Figure label={tr("Active now")} value={s.now.active_5m} sub={tr("{n} in 15 min · {m} in 24 h", { n: s.now.active_15m, m: s.now.active_24h })} />
            <Figure label={tr("Peak at the same time")} value={Math.max(0, ...s.people_per_day.map((d) => d.peak_at_once))}
                    sub={tr("most people in one five-minute slot")} />
            <Figure label={tr("People in the period")} value={s.current.people}
                    before={{ now: s.current.people, before: s.previous.people }}
                    sub={tr("{total} signed up · {signed_in_7d} in 7 days · {new_in_period} new", { total: n(s.users.total), signed_in_7d: s.users.signed_in_7d, new_in_period: s.users.new_in_period })} />
            <Figure label={tr("Records new / changed")} value={`${n(s.current.records_new)} / ${n(s.current.records_changed)}`}
                    before={{ now: s.current.records_new + s.current.records_changed,
                              before: s.previous.records_new + s.previous.records_changed }}
                    sub={tr("{n} requests · web {web} · app {app}", { n: n(s.current.requests), web: n(sum(s.requests_per_day, "web")), app: n(sum(s.requests_per_day, "app")) })} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title={tr("Requests per day")} hint={tr("By client: the web, the Android app, assistants through MCP, scripts and robots.")}>
              <DayBars rows={s.requests_per_day}
                       series={Object.keys(CLIENT_COLORS).map((k) => ({ key: k, color: CLIENT_COLORS[k], label: CLIENT_LABELS[k] }))} />
            </Card>
            <Card title={tr("People per day")} hint={tr("Different people each day by client; the line under it is the peak at the same time.")}>
              <DayBars rows={s.people_per_day}
                       series={Object.keys(CLIENT_COLORS).map((k) => ({ key: k, color: CLIENT_COLORS[k], label: CLIENT_LABELS[k] }))} />
              <div className="mt-3">
                <DayBars height={50} rows={s.people_per_day} series={[{ key: "peak_at_once", color: "bg-rose-400", label: tr("peak at the same time") }]} />
              </div>
            </Card>
          </div>
          <TrendsCard s={s} />

          <RecordsCard rows={s.records_per_day} />

          <Card title={tr("Activity in the workspaces")} hint={tr("New: records created in the period (imports included). Changed: edits, transitions, comments, revisions and links made through ARGUS.")}>
            <Table head={[tr("Workspace"), tr("Trend"), tr("Requests"), tr("Objects new"), "changed", tr("Tickets new"), "changed", tr("Documents new"), "changed", tr("Ask questions")]}
                   rows={s.workspaces.map((w) => [
                     <span key={w.workspace} title={w.workspace}>{w.name}</span>,
                     <Sparkline key={`t${w.workspace}`} values={w.activity_per_day ?? []} />, w.requests,
                     w.objects_created, w.objects_changed, w.tickets_created, w.tickets_changed,
                     w.documents_created, w.documents_changed, w.ask_questions])} />
          </Card>

            </>
          )}

          {tab === "ai" && (
            <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Figure label={tr("Model tokens")} value={tokens(sum(s.llm.per_day, "prompt_tokens") + sum(s.llm.per_day, "completion_tokens"))}
                    before={{ now: s.current.tokens, before: s.previous.tokens }}
                    sub={`${n(sum(s.llm.per_day, "calls"))} calls`} />
            <Figure label={tr("Ask questions")} value={sum(s.ask.questions_per_day, "questions")}
                    before={{ now: s.current.ask_questions, before: s.previous.ask_questions }}
                    sub={s.ask.avg_seconds != null ? tr("{avg_seconds} s an answer on average", { avg_seconds: s.ask.avg_seconds }) : undefined} />
            <Figure label={tr("Rated useful")} value={sum(s.feedback.per_day, "up")} sub="👍" />
            <Figure label={tr("Rated not useful")} value={sum(s.feedback.per_day, "down")} sub="👎 each one a ticket" />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title={tr("Language model")} hint={tr("Tokens per day; calls whose provider reported none are estimated (about four characters a token).")}>
              <DayBars rows={s.llm.per_day} series={[
                { key: "prompt_tokens", color: "bg-sky-500", label: tr("prompt") },
                { key: "completion_tokens", color: "bg-violet-500", label: tr("completion") },
              ]} />
              <div className="mt-3">
                <Table head={[tr("Model"), tr("Calls"), tr("Failed"), tr("Prompt"), tr("Completion"), tr("Avg s")]}
                       rows={s.llm.by_model.map((m) => [m.model, m.calls, m.failures, tokens(m.prompt_tokens), tokens(m.completion_tokens), m.avg_seconds])} />
              </div>
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <Table head={[tr("For"), tr("Calls"), tr("Tokens")]}
                       rows={s.llm.by_purpose.map((m) => [m.purpose, m.calls, tokens(m.prompt_tokens + m.completion_tokens)])} />
                <Table head={[tr("Workspace"), tr("Calls"), tr("Tokens")]}
                       rows={s.llm.by_workspace.map((m) => [m.workspace, m.calls, tokens(m.prompt_tokens + m.completion_tokens)])} />
              </div>
            </Card>
            <Card title={tr("Ask ARGUS")} hint={s.ask.avg_seconds != null ? tr("Questions per day and how the answers were rated. An answer takes {avg_seconds} s on average.", { avg_seconds: s.ask.avg_seconds }) : tr("Questions per day and how the answers were rated.")}>
              <DayBars rows={s.ask.questions_per_day} series={[{ key: "questions", color: "bg-indigo-400", label: tr("questions") }]} />
              <div className="mt-3">
                <DayBars height={50} rows={s.feedback.per_day} series={[
                  { key: "up", color: "bg-emerald-500", label: tr("👍 useful") },
                  { key: "down", color: "bg-rose-500", label: tr("👎 not useful") },
                ]} />
              </div>
              <div className="mt-3 grid gap-3 md:grid-cols-2">
                <Table head={[tr("Answers"), tr("Count")]} rows={Object.entries(s.ask.outcomes).map(([k, v]) => [k, v])} />
                <Table head={[tr("Lookup"), tr("Used")]} rows={s.ask.tools.map((t) => [t.tool, t.count])} />
              </div>
              <div className="mt-3">
                <Table head={[tr("Model"), "👍", "👎"]} rows={s.feedback.by_model.map((m) => [m.model, m.up, m.down])} />
              </div>
            </Card>
          </div>
          <Card title={tr("Answers rated not useful")} hint={tr("Each is a ticket in the {workspace} workspace, assigned to {assignee}. Who asked is not recorded.", { workspace: s.feedback.workspace, assignee: s.feedback.assignee ?? "nobody" })}>
            <ul className="divide-y divide-slate-100 text-sm">
              {s.feedback.recent_negative.map((f, i) => (
                <li key={i} className="py-2">
                  <div className="text-slate-800">{f.question}</div>
                  {f.comment && <div className="mt-0.5 text-rose-700">“{f.comment}”</div>}
                  <div className="mt-0.5 flex flex-wrap gap-x-3 text-[11px] text-slate-400">
                    <span>{f.at ? new Date(f.at).toLocaleString(locale()) : ""}</span>
                    <span>{f.workspace}</span>
                    <span>{f.model}</span>
                    <span>{f.client}</span>
                    {f.ticket_uid && (
                      <Link to={`/tickets/${f.ticket_uid}?ws=${encodeURIComponent(s.feedback.workspace)}`} className="text-indigo-600 hover:underline">{tr("ticket")}</Link>
                    )}
                  </div>
                </li>
              ))}
              {s.feedback.recent_negative.length === 0 && <li className="py-2 text-xs text-slate-400">{tr("None in this period.")}</li>}
            </ul>
          </Card>

            </>
          )}

          {tab === "nerds" && (
            <>
          <p className="text-sm text-slate-500">{tr("For whoever looks after ARGUS: which routes are called, how long they take and which ones fail. Server errors are worth a look in the logs.")}</p>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title={tr("Most used functions")}>
              <Table head={[tr("Function"), tr("Calls"), tr("Avg ms"), "5xx"]}
                     rows={s.functions.top.map((f) => [f.function, f.count, f.avg_ms, f.errors])} />
            </Card>
            <div className="space-y-4">
              <Card title={tr("Slowest functions")} hint={tr("Average time to answer, among those called at least 20 times (the streamed chat left out).")}>
                <Table head={[tr("Function"), tr("Avg ms"), tr("Calls")]} rows={s.functions.slowest.map((f) => [f.function, f.avg_ms, f.count])} />
              </Card>
              <Card title={tr("Functions that failed")} hint={tr("Server errors (5xx): worth a look in the logs.")}>
                <Table head={[tr("Function"), "5xx", tr("Calls")]} rows={s.functions.failing.map((f) => [f.function, f.errors, f.count])} />
              </Card>
              <Card title={tr("Most used, by client")}>
                <div className="grid gap-3 md:grid-cols-2">
                  {Object.entries(s.functions.by_client).map(([client, rows]) => (
                    <div key={client}>
                      <div className="mb-1 text-xs font-medium text-slate-600">{CLIENT_LABELS[client] ?? client}</div>
                      <Table head={[tr("Function"), tr("Calls")]} rows={rows.map((f) => [f.function, f.count])} />
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

export const said = (e: unknown, fallback: string) => {
  const d = e instanceof ApiError ? e.detail as unknown : null;
  return typeof d === "string" ? d : d && typeof d === "object" && "error" in d ? String((d as { error: unknown }).error) : fallback;
};

