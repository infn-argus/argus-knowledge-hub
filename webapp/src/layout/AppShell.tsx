import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation } from "react-router-dom";
import { ledgerApi, proposalsApi, workspacesApi } from "../api/client";
import { signOut } from "../api/signOut";
import { CommandPalette, useCommandPaletteShortcut } from "../components/hub/CommandPalette";
import { DemoStrip } from "../components/demo/DemoTour";
import { WorkspaceSwitcher } from "../components/WorkspaceSwitcher";
import { NotificationBell } from "../components/hub/WorkflowPanels";
import { setShowKeys, useShowKeys } from "../api/displayPrefs";
import { has, useCapabilities } from "../api/useCapabilities";
import type { WorkspaceCapabilities } from "../api/client";
import { useBrowseViewLinks } from "../components/browse/useBrowseViewLinks";
import { preferredAreaHref } from "../lib/browseViews";
import { useAccountLanguage } from "../components/LanguageChoice";
import { LANGUAGES, language, tr } from "../i18n";


/**
 * One application, one stable sidebar: the assistant first, then what people do every day, then the ways of looking
 * at all of it at once (Explore), then what is needed now and then (help, settings). What belongs to one area (its
 * types, its tools) is on that area's pages; everything one sets up is on the Settings page (layout/settings.tsx). On
 * a narrow screen the sidebar is a drawer opened from the header.
 */
interface Area {
  to: string;
  label: string;
  icon: string;
  /** Other addresses that belong to this area, so it stays marked as current there. */
  also?: (path: string, search: string) => boolean;
  needs?: keyof WorkspaceCapabilities["features"];
  badge?: number;
  /** Nothing is in it now: not shown, unless its page is open. */
  empty?: boolean;
  end?: boolean;
  /** Which part of the sidebar it is in: every day, looking around, now and then. */
  part: "day" | "explore" | "rest";
}

/** `reviewCount`: what waits for a decision and is counted beside the entry; `anything`: something is there at all, also
 *  what is not urgent (a fact to confirm, a conflict that blocks nothing). */
export function areas(features: WorkspaceCapabilities["features"] | null, reviewCount: number, anything = reviewCount > 0): Area[] {
  const equipment = has(features, "equipment");
  const all: Area[] = [
    { to: "/ask", label: tr("Ask ARGUS"), icon: "✦", part: "day" },
    { to: "/", label: tr("Home"), icon: "⌂", end: true, part: "day" },
    {
      to: "/assets/search", label: equipment ? tr("Assets") : tr("Records"), icon: "▣", part: "day",
      also: (p, s) => /^\/(assets|labels|bulk-changes|migration\/catalogue|control-bindings|catalogue|racks)/.test(p) ||
        (p.startsWith("/search/advanced") && s.includes("entity=assets")) ||
        (p.startsWith("/schemas") && !/applies_to=(tickets|documents)/.test(s)),
    },
    {
      to: "/tickets", label: tr("Tickets"), icon: "◆", part: "day",
      also: (p, s) => p.startsWith("/tickets") || (p.startsWith("/search/advanced") && s.includes("entity=tickets")) ||
        (p.startsWith("/schemas") && s.includes("applies_to=tickets")),
    },
    { to: "/activities", label: tr("Activities"), icon: "↻", part: "day" },
    {
      to: "/documents", label: tr("Documents"), icon: "▤", part: "day",
      also: (p, s) => p.startsWith("/documents") || (p.startsWith("/search/advanced") && s.includes("entity=documents")) ||
        (p.startsWith("/schemas") && s.includes("applies_to=documents")),
    },
    { to: "/map", label: tr("Map and plans"), icon: "⌖", needs: "map", part: "explore", also: (p) => /^\/(plans|floor-plan)(\/|$)/.test(p) },
    { to: "/graph", label: tr("Connections"), icon: "⌗", part: "explore" },
    { to: "/beam-model", label: tr("Beam model"), icon: "◎", needs: "beam_model", part: "explore", also: (p) => /^\/(beam-model|tunnel)/.test(p) },
    { to: "/review", label: tr("To check"), icon: "✓", badge: reviewCount, empty: !anything, part: "rest" },
    {
      // The help centre opens full screen, outside this shell.
      to: "/support", label: tr("Help centre"), icon: "☏", part: "rest",
    },
    { to: "/settings", label: tr("Settings"), icon: "⚙", part: "rest" },
  ];
  return all.filter((a) => !a.needs || has(features, a.needs));
}

/** Where an entry goes: the view last used in its area, unless that is the page already open — on the map, Assets
 *  pointed at the map itself and pressing it did nothing; it then opens the area's own page (the list). */
export function entryHref(own: string, preferred: string, pathname: string): string {
  return preferred !== own && pathname === preferred ? own : preferred;
}

export function SideNav({ items, onNavigate }: { items: Area[]; onNavigate?: () => void }) {
  const location = useLocation();
  const views = useBrowseViewLinks();
  const mapAvailable = items.some((area) => area.to === "/map");
  const entry = (a: Area) => {
    const own = a.end ? location.pathname === a.to : location.pathname.startsWith(a.to);
    const current = own || !!a.also?.(location.pathname, location.search);
    if (a.empty && !current) return null;
    return (
      <li key={a.to}>
        <Link
          to={entryHref(a.to, preferredAreaHref(a.to, views, mapAvailable), location.pathname)}
          onClick={onNavigate}
          aria-current={current ? "page" : undefined}
          className={`flex items-center gap-2 rounded-md px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${
            current ? "bg-slate-900 font-medium text-white" : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
          }`}
        >
          <span aria-hidden className={`w-4 text-center ${current ? "text-on-dark" : a.to === "/ask" ? "text-violet-600" : "text-slate-500"}`}>{a.icon}</span>
          <span className="min-w-0 flex-1 leading-tight">{a.label}</span>
          {!!a.badge && a.badge > 0 && (
            <span className="rounded-full bg-red-100 px-1.5 text-xs font-medium tabular-nums text-red-800"
                  aria-label={tr("{badge} waiting", { badge: a.badge })}>
              {a.badge}
            </span>
          )}
        </Link>
      </li>
    );
  };
  const part = (p: Area["part"]) => items.filter((a) => a.part === p).map(entry);
  return (
    <nav aria-label={tr("Main")} className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
      <ul className="space-y-0.5">{part("day")}</ul>
      <p id="menu-explore" className="px-3 pb-1 pt-4 text-xs font-semibold uppercase tracking-wide text-slate-500">{tr("Explore")}</p>
      <ul aria-labelledby="menu-explore" className="space-y-0.5">{part("explore")}</ul>
      <ul className="mt-3 space-y-0.5 border-t border-slate-200 pt-3">{part("rest")}</ul>
    </nav>
  );
}

function NewMenu() {
  const features = useCapabilities();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc); };
  }, [open]);
  const equipment = has(features, "equipment");
  const items = [
    { to: "/tickets/new", label: tr("Ticket"), hint: tr("Report an issue or request work"), dot: "bg-amber-500" },
    equipment
      ? { to: "/assets/new", label: tr("Asset"), hint: tr("Register equipment or a position"), dot: "bg-indigo-500" }
      : { to: "/assets/new", label: tr("Record"), hint: tr("An agreement, a party, a case"), dot: "bg-indigo-500" },
    { to: "/documents/new", label: tr("Document"), hint: tr("Procedure, manual, report"), dot: "bg-emerald-500" },
    ...(has(features, "beam_model")
      ? [{ to: "/beam-model/new", label: tr("Beam model"), hint: tr("Upload machine models, or write one"), dot: "bg-violet-500" }]
      : []),
  ];
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800"
        aria-expanded={open}
      >
        {tr("+ New")}
      </button>
      {open && (
        <div
          className="absolute right-0 z-40 mt-1 w-64 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-lg"
        >
          {items.map((i) => (
            <Link
              key={i.to}
              to={i.to}
             
              onClick={() => setOpen(false)}
              className="flex items-start gap-3 px-3 py-2 hover:bg-slate-50"
            >
              <span className={`mt-1.5 h-2 w-2 rounded-full ${i.dot}`} />
              <span>
                <span className="block text-sm font-medium text-slate-900">{i.label}</span>
                <span className="block text-xs text-slate-500">{i.hint}</span>
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/** A menu in the header: a button and the links it opens. */
function HeaderMenu({
  label,
  title,
  items,
  align = "right",
}: {
  label: React.ReactNode;
  title: string;
  items: ({ to: string; label: string; hint?: string } | { action: () => void; label: string; hint?: string })[];
  align?: "left" | "right";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc); };
  }, [open]);
  if (items.length === 0) return null;
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={title}
        aria-expanded={open}
        className="flex items-center gap-1 rounded-md px-2 py-1.5 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900"
      >
        {label}
      </button>
      {open && (
        <div
          className={`absolute z-40 mt-1 w-60 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-lg ${
            align === "right" ? "right-0" : "left-0"
          }`}
        >
          {items.map((i) =>
            "to" in i ? (
              <Link
                key={i.label}
                to={i.to}
               
                onClick={() => setOpen(false)}
                className="block px-3 py-1.5 hover:bg-slate-50"
              >
                <span className="block text-sm text-slate-800">{i.label}</span>
                {i.hint && <span className="block text-xs text-slate-500">{i.hint}</span>}
              </Link>
            ) : (
              <button
                key={i.label}
                type="button"
               
                onClick={() => {
                  setOpen(false);
                  i.action();
                }}
                className="block w-full px-3 py-1.5 text-left hover:bg-slate-50"
              >
                <span className="block text-sm text-slate-800">{i.label}</span>
                {i.hint && <span className="block text-xs text-slate-500">{i.hint}</span>}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

export function AppShell() {
  const me = useQuery({ queryKey: ["me"], queryFn: workspacesApi.me });
  useAccountLanguage(me.data?.language);
  const location = useLocation();

  const review = useQuery({ queryKey: ["ledger-review"], queryFn: ledgerApi.review, refetchInterval: 60_000 });
  // Changes assistants proposed through MCP wait in the same queue.
  const proposals = useQuery({ queryKey: ["assistant-proposals"], queryFn: () => proposalsApi.list(), refetchInterval: 60_000,
                               retry: false });
  const reviewCount = (review.data
    ? review.data.counts.blocking + review.data.counts.held_revisions + review.data.counts.installation_proposals
    : 0) + (proposals.data?.length ?? 0);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  useCommandPaletteShortcut(openPalette);

  // The drawer of a narrow screen: closed by a choice, by Escape, or by moving to another page.
  const [drawer, setDrawer] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  useEffect(() => setDrawer(false), [location.pathname]);
  useEffect(() => {
    if (!drawer) return;
    drawerRef.current?.querySelector<HTMLElement>("a, button")?.focus();
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setDrawer(false); menuButton.current?.focus(); }
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [drawer]);

  const features = useCapabilities();
  // When what waits cannot be read, the entry stays: an empty menu would say that nothing does.
  const anything = reviewCount > 0 || review.isError || !!review.data && (review.data.counts.conflicts > 0 || review.data.counts.proposals > 0);
  const items = areas(features, reviewCount, anything);
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

  // A display preference, with the account's other choices: as a bare checkbox in the header it said nothing.
  const showKeys = useShowKeys();
  const accountItems = [
    { to: "/account", label: tr("My account") },
    { to: "/account#language", label: tr("Language"), hint: LANGUAGES.find((l) => l.code === language())?.name },
    { action: () => setShowKeys(!showKeys), label: showKeys ? tr("Hide keys beside names") : tr("Show keys beside names"),
      hint: tr("Record keys and document codes (LINAC-…-IP-0001, PROC-0001) in lists and on pages") },
    { to: "/about", label: tr("About ARGUS") },
    { action: () => void signOut(), label: tr("Sign out") },
  ];

  const brand = (
    <Link to="/" className="flex min-w-0 items-baseline gap-2 px-4 py-2.5" title={tr("Home")}>
      <span className="text-sm font-bold tracking-wide text-slate-900">ARGUS</span>
      <span className="truncate text-sm text-slate-600">Knowledge Hub</span>
    </Link>
  );

  return (
    <div className="flex h-screen bg-slate-50">
      <aside className="hidden w-56 shrink-0 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="border-b border-slate-200">{brand}</div>
        <WorkspaceSwitcher />
        <SideNav items={items} />
      </aside>

      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/40" aria-hidden onClick={() => setDrawer(false)} />
          <div ref={drawerRef} id="main-drawer" role="dialog" aria-modal="true" aria-label={tr("Navigation")}
               className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 pr-2">
              {brand}
              <button type="button" onClick={() => setDrawer(false)} aria-label={tr("Close navigation")}
                      className="rounded px-2 py-1 text-lg text-slate-500 hover:bg-slate-100">×</button>
            </div>
            <WorkspaceSwitcher />
            <SideNav items={items} onNavigate={() => setDrawer(false)} />
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-slate-200 bg-white px-3 sm:px-4 lg:px-6">
          <button ref={menuButton} type="button" onClick={() => setDrawer(true)} aria-label={tr("Open navigation")}
                  aria-expanded={drawer} aria-controls="main-drawer"
                  className="rounded-md px-2 py-1.5 text-lg text-slate-700 hover:bg-slate-100 lg:hidden">
            ☰
          </button>
          <button
            type="button"
            onClick={openPalette}
            className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 text-left text-sm text-slate-500 hover:border-slate-300 hover:bg-white sm:max-w-xl"
            aria-label={tr("Search everything")}
          >
            <span aria-hidden>⌕</span>
            <span className="flex-1 truncate">{tr("Search assets, tickets and documents…")}</span>
            <kbd className="hidden rounded border border-slate-200 bg-white px-1.5 text-xs text-slate-500 sm:inline">
              {isMac ? "⌘" : "Ctrl"} K
            </kbd>
          </button>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <NotificationBell />
            <Link
              to="/help"
              title={tr("Help")}
              aria-label={tr("Help")}
              className="hidden rounded-md px-2 py-1.5 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900 sm:block"
            >
              ⓘ <span className="hidden xl:inline">{tr("Help")}</span>
            </Link>
            <NewMenu />
            <HeaderMenu
              label={
                <span className="flex max-w-[10rem] items-center gap-1 text-xs" title={me.data?.email ?? undefined}>
                  <span className="hidden truncate md:inline">{me.data ? me.data.name || me.data.email : tr("Account")}</span>
                  <span className="md:hidden" aria-hidden>👤</span>
                  <span className="sr-only md:hidden">{tr("Account")}</span>
                  <span aria-hidden>▾</span>
                </span>
              }
              title={tr("Your account")}
              items={accountItems}
            />
          </div>
        </header>
        {/* The 3D view takes the whole of the page: no margins, nothing to scroll. */}
        {/^\/plans\/[^/]+\/3d$/.test(location.pathname) ? (
          <main className="flex min-h-0 flex-1 flex-col">
            <DemoStrip />
            <div className="min-h-0 flex-1"><Outlet /></div>
          </main>
        ) : (
          <main className="flex-1 overflow-auto p-3 sm:p-4 lg:p-6">
            <div className="-mx-3 -mt-3 mb-3 sm:-mx-4 sm:-mt-4 sm:mb-4 lg:-mx-6 lg:-mt-6 lg:mb-6"><DemoStrip /></div>
            <Outlet />
          </main>
        )}
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}


/** Show records with their key (SPARC-IP-01 · Ion pump) or by name and title only; kept in this browser. */
