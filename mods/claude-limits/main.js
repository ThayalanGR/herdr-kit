// Claude plan usage: a status-bar segment, and (opened as an overlay) a details card.
// Numbers come from ~/.local/bin/claude-usage (5-min cache + 429 backoff); the bar polls it every
// 5 min, Refresh runs it once more. Both copies share the last result via shared().
import { View, div, svg } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import { exec, theme, props, shared, setShared, closeOverlay, window as appWindow, checking, settings } from "herdr";
import { resetPanel } from "./resets.js";
import { openFooterPopup } from "./popup.js";
import { withHistory, historyPanel, localDate } from "./history.js";

const KEY = "claude-limits";
const ICON = (name) => `mods/${KEY}/${name}.svg`;
const BRAND = "icons/claude.svg";
const ACCENT = "#d97757";
const POPUP = { width: 330, height: 550 };
const SPAN = { session: 5 * 3600, weekly: 7 * 86400 };

function fetchUsage(cx, self) {
  const key = KEY + ".loading";
  if (Number(sessionStorage.getItem(key)) > Date.now()) return;
  const deadline = String(Date.now() + 21000);
  sessionStorage.setItem(key, deadline);
  self.loading = true;
  cx.notify();
  cx.spawn(async (cx) => {
    let u;
    try { u = JSON.parse((await exec("/bin/sh", ["-c", '"$HOME/.local/bin/claude-usage"'], { timeout: 20000 })).stdout.trim()); }
    catch { u = { error: "usage unavailable" }; }
    self.loading = false;
    if (sessionStorage.getItem(key) !== deadline) return;
    sessionStorage.removeItem(key);
    const previous = shared(KEY);
    u = withHistory(previous, u);
    if (JSON.stringify(previous) !== JSON.stringify(u)) setShared(KEY, u);
    cx.notify();
  });
}

const now = () => Date.now() / 1000;
const left = (sec) => {
  const m = Math.max(0, Math.round((sec - now()) / 60));
  return m >= 1440 ? `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h` : m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};
// The runtime ignores toLocaleString options, so format by hand.
const clock = (sec, withDay) => {
  const d = new Date(sec * 1000), hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  return withDay ? `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()]} ${localDate(sec)} ${hm}` : hm;
};
const pct = (n) => `${n < 10 && n % 1 ? n.toFixed(1) : Math.round(n)}%`;
const money = (n, cur) => `${cur === "USD" || !cur ? "$" : cur + " "}${n % 1 ? n.toFixed(2) : n}`;

// Limits as the card shows them; older cached results only have s/sr/w/wr.
function limitsOf(u) {
  const list = u.limits?.length ? u.limits.map((l) => ({ ...l })) : [
    { kind: "session", group: "session", label: "5-hour session", pct: u.s, reset: u.sr },
    { kind: "weekly_all", group: "weekly", label: "Weekly · all models", pct: u.w, reset: u.wr },
  ].filter((l) => l.pct != null);
  for (const [i, l] of list.entries()) {
    l.over = Boolean(l.reset) && l.reset <= now();
    l.share = (u.shares ?? []).find((s) => s.limit_index === i);
    const span = SPAN[l.group];
    l.pace = span && l.reset && !l.over ? Math.min(100, Math.max(0, 100 * (1 - (l.reset - now()) / span))) : null;
  }
  return list;
}
// The binding limit: the API's active one, else the fullest still-running one.
function bindingOf(list) {
  const live = list.filter((l) => !l.over);
  const pool = live.length ? live : list;
  return list.find((l) => l.active && !l.over) ?? (pool.length ? pool.reduce((a, b) => ((b.pct ?? 0) > (a.pct ?? 0) ? b : a)) : null);
}

// amber ≥70% used, red ≥90%; an API severity other than "normal" wins.
function tone(t, used, severity, stale) {
  if (stale) return t.dim;
  if (severity && severity !== "normal") return /warn/i.test(severity) ? t.ansi3 : t.blocked;
  return used >= 90 ? t.blocked : used >= 70 ? t.ansi3 : null;
}
function meter(t, color, used, w, h, pace) {
  const fill = Math.min(100, Math.max(0, used));
  return div().relative().w(w).h(h).flex_none().rounded(h / 2).bg(t.border)
    .when(fill > 0, (el) => el.child(div().h_full().w(`${fill}%`).min_w(h).rounded(h / 2).bg(color)))
    .when(pace != null, (el) => el.child(div().absolute().top(-2).left(`${pace}%`).ml(-1).w(2).h(h + 4).rounded(1).bg(t.muted)));
}
function credState(c, binding) {
  if (!c?.enabled) return null;
  const s = c.reached ? "Cap reached" : c.used > 0 ? "In use" : "Unused";
  const hot = c.reached || c.used > 0 || (binding && binding.pct >= 100);
  return { s, hot };
}

export default class ClaudeLimits extends View {
  init(_props, cx) {
    this.popup = Boolean(props()?.overlay);
    this.loading = false;
    if (checking()) return;
    if (this.popup) {
      this.handle = cx.focus_handle();
      this.handle.focus();
      if (!shared(KEY)) fetchUsage(cx, this);
    } else {
      cx.timer.every(300000, (cx) => { if (appWindow()?.visible !== false) fetchUsage(cx, this); });
      if (appWindow()?.visible !== false) fetchUsage(cx, this);
    }
    cx.timer.every(60000, (cx) => {
      if (appWindow()?.visible !== false && limitsOf(shared(KEY) ?? {}).some(l => l.reset)) cx.notify();
    });
  }

  render() {
    return this.popup ? this.card(theme()) : this.segment(theme());
  }

  refreshButton(t, size) {
    return Button.new("claude-limits-refresh").tab_stop(!this.loading).disabled(this.loading).flex().focus(s => s.bg(t.selected)).size(size + 8).flex_none().items_center().justify_center().rounded(6)
      .accessibility_label("Refresh Claude usage")
      .text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Refresh usage")
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => fetchUsage(cx, this))
      .child(svg(this.loading ? "mods/workspace-chrome/spinner.svg" : ICON("refresh")).size(size).when(this.loading, (s) => s.spin(900)));
  }

  segment(t, available) {
    const u = shared(KEY);
    const zoom = settings().zoom || 1;
    const width = available ?? (this.footerWidth ?? 0) / zoom;
    const controls = 25;
    const refresh = width >= 64;
    const room = width - (refresh ? controls : 0);
    const wrap = (pill) => h_flex().id(KEY + "-footer").min_w(0).items_center().gap(5)
      .when(available != null, el => el.flex_none().max_w(width).h_full().overflow_hidden())
      .when(available == null, el => el.size_full()
        .on_size_change(({ width }, cx) => {
          if (width === this.footerWidth) return;
          this.footerWidth = width;
          cx.notify();
        }))
      .when(width >= 14, (el) => el.child(h_flex().flex_initial().min_w(0).overflow_hidden().child(pill)))
      .when(refresh, (el) => el.child(this.refreshButton(t, 12)));
    const open = () => openFooterPopup(KEY, POPUP);
    const pill = Button.new("claude-limits").tab_stop(true).flex().focus(s => s.bg(t.selected)).h(24).flex_none().whitespace_nowrap().px(width < 24 ? 0 : 5).gap(7).items_center().rounded(6)
      .text_size(11.5).text_color(t.muted).accessibility_label("Claude plan usage")
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_click(open)
      .child(svg(BRAND).size(14).flex_none().text_color(ACCENT));
    if (!u || (u.error && !u.limits)) {
      this.fullWidth = undefined;
      const message = u?.error ?? "Loading…";
      return wrap(pill.accessibility_label(message).tooltip(`Claude usage: ${message}`)
        .when(room >= 140, (el) => el.child(div().min_w(0).truncate().text_color(t.dim).child(message))));
    }

    const list = limitsOf(u), b = bindingOf(list);
    const c = u.credits, cs = credState(c, b);
    const tip = [
      ...list.map((l) => `${l.label}: ${pct(l.pct)} used, ${pct(Math.max(0, 100 - l.pct))} left · ${l.over ? "has reset, refreshing" : l.reset ? `resets ${clock(l.reset, l.group !== "session")} (in ${left(l.reset)})` : "reset unavailable"}`),
      ...(cs ? [`Reserve credits: ${money(c.used, c.currency)} of ${money(c.limit, c.currency)} · ${cs.s.toLowerCase()}`] : []),
      ...(u.stale ? [`Showing cached numbers: ${u.stale}`] : []),
      "Open for details",
    ].join("\n");

    const windows = [
      ["5h", list.find((l) => l.group === "session")],
      ["7d", list.find((l) => l.kind === "weekly_all") ?? list.find((l) => l.group === "weekly")],
    ].filter(([, l]) => l);
    const creditText = cs ? `${money(c.used, c.currency)} / ${money(c.limit, c.currency)}` : "";
    const primary = windows.find(([, l]) => l === b) ?? windows[0];
    // Measure the natural pill width independently of the reserved Refresh button.
    const signature = [zoom, u.stale, creditText, ...windows.map(([, l]) => l.over ? "reset" : [l.kind, pct(100 - l.pct), l.reset ? left(l.reset) : ""])].join("|");
    if (this.signature !== signature) {
      this.signature = signature;
      this.required = {};
    }
    // Equal-width variants never trigger another size callback.
    const modes = ["full"];
    if (cs) modes.push("timers");
    if (windows.some(([, l]) => !l.over && l.reset != null)) modes.push("meters");
    modes.push("compact", "percent", "primary", "icon");
    const mode = room < 28 ? "icon" : modes.find((name) => name === "icon" || (this.required[name] ?? 0) <= room);
    const shown = mode === "icon" ? [] : mode === "primary" ? [primary].filter(Boolean) : windows;
    const showLabel = mode === "full" || mode === "timers" || mode === "meters";
    const showMeter = showLabel || mode === "compact";
    const showReset = mode === "full" || mode === "timers";
    const measurements = this.required;
    pill.id(KEY + "-" + mode + "-" + signature).on_size_change(({ width }, cx) => {
      if (this.required !== measurements) return;
      const needed = Math.ceil(width / zoom);
      if (measurements[mode] === needed) return;
      measurements[mode] = needed;
      if (available != null && mode === "full" && this.fullWidth !== needed + controls) {
        this.fullWidth = needed + controls;
        cx.notify();
      }
      else if (mode !== "icon" && needed > room) cx.notify();
    });
    const group = ([name, l]) => {
      const col = l.over ? t.dim : tone(t, l.pct, l.severity, u.stale);
      const remaining = l.over ? "Reset" : `${pct(Math.max(0, 100 - l.pct))}${showLabel ? " left" : ""}`;
      return h_flex().flex_none().gap(5).items_center().whitespace_nowrap()
        .when(mode !== "primary", (el) => el.child(div().text_color(t.dim).font_medium().child(name)))
        .when(showMeter, (el) => el.child(meter(t, col ?? ACCENT, l.over ? 0 : l.pct, 24, 4)))
        .child(div().text_color(col ?? t.foreground).font_medium().child(remaining))
        .when(showReset && !l.over && l.reset != null, (el) => el.child(div().text_color(t.dim).child(left(l.reset))));
    };
    const ctone = !cs ? null : c.reached ? t.blocked : cs.hot ? t.ansi3 : null;
    const seg = pill.accessibility_label(tip).tooltip(tip)
      .children(shown.map(group))
      .when(Boolean(u.stale) && mode !== "icon", (el) => el.child(div().text_color(t.ansi3).child("stale")))
      .when(Boolean(cs) && mode === "full", (el) => el.child(h_flex().flex_none().gap(5).items_center().text_color(ctone ?? t.dim)
        .child(div().w(1).h(12).flex_none().bg(t.border))
        .child(svg(ICON("wallet")).size(12).flex_none())
        .child(creditText)));
    return wrap(seg);
  }

  section(t, title, right) {
    return h_flex().justify_between().items_center().text_size(10).font_semibold().text_color(t.dim)
      .child(title.toUpperCase()).when(Boolean(right), (el) => el.child(right));
  }

  limitRow(t, u, l, binding) {
    const col = tone(t, l.pct, l.severity, u.stale);
    const isB = l === binding;
    const reserve = l.pace == null ? null : l.pace - l.pct;
    return v_flex().gap(4).px(8).py(6).rounded(6).when(isB, (el) => el.bg(t.hover))
      .child(h_flex().gap(8).justify_between().items_center()
        .child(h_flex().gap(5).items_center().min_w(0)
          .child(div().min_w(0).text_color(t.foreground).font_medium().truncate().tooltip(l.label).child(l.label))
          .when(isB, (el) => el.child(div().flex_none().px(4).rounded(3).text_size(9.5).font_medium().bg(t.accent).text_color(t.accent_foreground).child("binding"))))
        .child(div().flex_none().text_color(col ?? t.foreground).font_semibold().child(`${pct(Math.max(0, 100 - l.pct))} left`)))
      .child(meter(t, col ?? ACCENT, l.pct, "100%", 4, l.pace))
      .child(h_flex().gap(8).flex_wrap().justify_between().text_size(11).text_color(t.dim)
        .child(div().child(`${pct(l.pct)} used` + (reserve == null ? "" : reserve >= 0 ? ` · ${pct(reserve)} reserve` : ` · ${pct(-reserve)} over pace`)))
        .child(div().child(!l.reset ? "" : l.over ? `reset ${clock(l.reset, false)}` : `↻ ${clock(l.reset, l.group !== "session")} · ${left(l.reset)}`)))
      .when(Boolean(l.share), (el) => el.child(div().text_size(11).text_color(t.dim)
        .child(`Up to ${l.share.allowance_percent_of_weekly}% of weekly · ${pct(l.share.used_percent_of_weekly)} of weekly used`)));
  }

  credits(t, u, binding) {
    const c = u.credits, cs = credState(c, binding);
    if (!cs) return null;
    const ctone = c.reached ? t.blocked : cs.hot ? t.ansi3 : null;
    const used = c.pct ?? (c.limit ? (100 * c.used) / c.limit : 0);
    const m = /^(.*?)\s*\[([^\]]+)\]\(([^)]+)\)\s*$/.exec(c.note ?? "");
    return v_flex().flex_none().gap(4)
      .child(div().px(2).child(this.section(t, "Reserve credits", div().px(5).rounded(3).text_size(9.5).font_medium().bg(t.hover).text_color(ctone ?? t.muted).child(cs.s))))
      .child(v_flex().gap(4).px(8)
        .child(h_flex().gap(4).flex_wrap().justify_between().items_baseline()
          .child(h_flex().gap(4).items_baseline()
            .child(div().text_size(13).font_semibold().text_color(ctone ?? t.foreground).child(money(c.used, c.currency)))
            .child(div().text_size(11).text_color(t.dim).child(`of ${money(c.limit, c.currency)}`)))
          .child(div().text_size(11).text_color(t.muted).child(`${money(Math.max(0, c.limit - c.used), c.currency)} left`)))
        .child(meter(t, ctone ?? t.accent, used, "100%", 4))
        .when(Boolean(c.note), (el) => el.child(h_flex().flex_wrap().gap_x(4).text_size(11).text_color(t.dim)
          .child(div().child(m ? m[1] : c.note))
          .when(Boolean(m), (x) => x.child(Button.new("claude-limits-learn").tab_stop(true).focus(s => s.bg(t.selected)).text_color(t.accent).cursor_pointer()
            .on_click((_e, cx) => cx.open_url(m[3])).child(m[2]))))));
  }

  card(t) {
    const u = shared(KEY) ?? {};
    const list = u.error && !u.limits ? [] : limitsOf(u), b = list.length ? bindingOf(list) : null;
    return v_flex().id(KEY + "-card").role("dialog").accessibility_label("Claude plan usage")
      .when(Boolean(this.handle), el => el.track_focus(this.handle))
      .size_full().min_h(0).p(10).gap(8).text_size(12).bg(t.popover)
      .child(h_flex().flex_none().justify_between().items_center().px(2)
        .child(h_flex().gap(6).items_center().child(svg(BRAND).size(14).text_color(ACCENT))
          .child(div().font_semibold().text_size(13).text_color(t.foreground).child("Claude plan usage")))
        .child(Button.new("claude-limits-close").tab_stop(true).tooltip("Close").accessibility_label("Close Claude usage").focus(s => s.bg(t.selected)).size(20).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.dim).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => closeOverlay(props().overlay))
          .child(svg("mods/workspace-chrome/x.svg").size(13))))
      .child(v_flex().id(KEY + "-body").flex_1().min_h(0).gap(8).pr(4).overflow_y_scrollbar()
        .when(Boolean(u.error), (el) => el.child(div().px(4).text_color(t.blocked).child(u.error)))
        .when(!u.error && !u.fetched && !list.length, (el) => el.child(div().px(4).text_color(t.dim).child("Loading…")))
        .when(list.length > 0, (el) => el.child(v_flex().flex_none().gap(2)
          .child(div().px(2).pb(2).child(this.section(t, "Plan limits")))
          .children(list.map((l) => this.limitRow(t, u, l, b)))))
        .child(resetPanel(t, KEY, u, clock))
        .when(Boolean(u.credits?.enabled), (el) => el.child(div().h(1).mx(2).bg(t.border)).child(this.credits(t, u, b)))
        .when(Boolean(u.history?.length), el => el.child(historyPanel(t, KEY, u.history, this, clock, pct))))
      .child(h_flex().flex_none().gap(8).justify_between().items_center().px(2).pt(6).pb(2).border_t(1).border_color(t.border).text_size(11)
        .child(div().flex_1().min_w(0).truncate().text_color(u.stale ? t.ansi3 : t.dim)
          .child((u.fetched ? `Updated ${clock(u.fetched, false)}` : "Not updated yet") + (u.stale ? ` · cached (${u.stale})` : "")))
        .child(Button.new("claude-limits-refresh-btn").tab_stop(!this.loading).disabled(this.loading).flex().focus(s => s.bg(t.selected)).flex_none().gap(5).px(8).py(3).items_center().rounded(5).bg(t.solid).text_color(t.solid_foreground)
          .cursor_pointer().hover((s) => s.opacity(0.85)).on_click((_e, cx) => fetchUsage(cx, this))
          .child(svg(ICON("refresh")).size(11).when(this.loading, (s) => s.spin(900)))
          .child(this.loading ? "Refreshing…" : "Refresh")));
  }
}
