// Keep-awake controls: a status-bar segment, and (opened as an overlay) a small card.
// All state and actions go through ~/.local/bin/awake (caffeinate pid + pmset disablesleep).
// Lid mode needs admin: from the app the helper shows a macOS password dialog, which the
// person may cancel, so every action ends by re-reading the status instead of assuming success.
import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, theme, props, shared, setShared, openOverlay, closeOverlay, window, checking, nextCommand, notify } from "herdr";

const KEY = "keep-awake";
const ICON = (name) => `mods/${KEY}/${name}.svg`;
const POPUP = { width: 300, height: 300 };
const CHIPS = [["30m", 30], ["1h", 60], ["2h", 120], ["4h", 240], ["∞", null]];
const AWAKE = '"$HOME/.local/bin/awake"';

const state = () => shared(KEY) ?? null;
const pending = () => shared(`${KEY}.pending`) ?? null;

function readStatus(cx) {
  cx.spawn(async (cx) => {
    try { setShared(KEY, JSON.parse((await exec("/bin/sh", ["-c", `${AWAKE} status`], { timeout: 10000 })).stdout.trim())); }
    catch { setShared(KEY, { error: "status unavailable" }); }
    cx.notify();
  });
}

// what: "caf" | "lid"; args: the helper's arguments after its name.
function act(cx, what, args) {
  if (pending()) return;
  setShared(`${KEY}.pending`, what);
  cx.spawn(async (cx) => {
    // Lid mode waits on a password dialog: give the person time to type it.
    let failed = false;
    try {
      const r = await exec("/bin/sh", ["-c", `${AWAKE} "$@"`, "awake", ...args], { timeout: what === "lid" ? 180000 : 15000 });
      failed = r.code !== 0;
    } catch { failed = true; }
    setShared(`${KEY}.pending`, null);
    if (failed && what === "lid") notify({ title: "Lid-closed mode unchanged", body: "The password dialog was cancelled or failed.", level: "warning" });
    readStatus(cx);
  });
}

const left = (sec) => {
  const m = Math.max(0, Math.ceil((sec - Date.now() / 1000) / 60));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};

export default class KeepAwake extends View {
  init(_props, cx) {
    this.popup = Boolean(props()?.overlay);
    if (checking()) return;
    readStatus(cx);
    // Cheap local poll; it also ticks the countdown (minute resolution is enough).
    cx.timer.every(30000, (cx) => { if (window()?.visible !== false) readStatus(cx); });
    if (!this.popup) cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "lid-toggle") act(cx, "lid", ["lid", state()?.lid?.on ? "off" : "on"]);
        cx.notify();
      }
    });
  }

  render() {
    return this.popup ? this.card(theme()) : this.segment(theme());
  }

  segment(t) {
    const s = state(), p = pending();
    const caf = s?.caffeinate, lid = s?.lid;
    const tip = !s ? "Keep awake" : s.error ? `Keep awake: ${s.error}` : [
      `Keep awake: ${caf?.on ? (caf.until ? `on, ${left(caf.until)} left` : "on until turned off") : "off"}`,
      `Lid-closed mode: ${lid?.on ? "ON (keeps running with the lid closed)" : "off"}`,
      "Click to change",
    ].join("\n");
    const pill = h_flex().id("keep-awake").h(22).px(6).gap(10).items_center().rounded(6).text_size(11.5)
      .cursor_pointer().on_click(() => openOverlay({ mod: KEY, kind: "popup", ...POPUP })).tooltip(tip);
    const parts = [];
    if (lid?.on) parts.push(h_flex().flex_none().gap(5).px(6).h(18).items_center().rounded(4).bg(t.ansi3).text_color(t.background).font_semibold()
      .child(svg(ICON("laptop")).size(12)).child("Lid-closed ON"));
    if (caf?.on) parts.push(h_flex().flex_none().gap(5).items_center().text_color(t.foreground).font_medium()
      .child(svg(ICON("coffee")).size(13).text_color(t.accent)).child(`Awake ${caf.until ? left(caf.until) : "∞"}`));
    if (!parts.length) parts.push(h_flex().flex_none().gap(5).items_center().text_color(t.dim).child(svg(ICON("moon")).size(13)).child(s?.error ? "Awake ?" : "Sleep normal"));
    if (p) parts.push(svg("mods/workspace-chrome/spinner.svg").size(11).text_color(t.dim).spin(900));
    return h_flex().size_full().min_w(0).justify_end().items_center()
      .child(pill.hover((x) => x.bg(t.hover)).text_color(t.muted).children(parts));
  }

  toggle(t, id, on, busy, onClick) {
    return h_flex().id(id).w(30).h(17).flex_none().p(2).rounded(9).cursor_pointer()
      .bg(on ? t.accent : t.border).when(on, (el) => el.justify_end()).when(busy, (el) => el.opacity(0.5))
      .on_click(onClick).child(div().size(13).rounded(7).bg(on ? t.accent_foreground : t.muted));
  }

  card(t) {
    const s = state() ?? {}, p = pending();
    const caf = s.caffeinate ?? {}, lid = s.lid ?? {};
    const chip = ([label, mins]) => {
      // The helper doesn't say which duration was picked; remember the last chip clicked.
      const sel = caf.on && (mins == null ? !caf.until : Boolean(caf.until) && shared(`${KEY}.chip`) === label);
      return div().id(`ka-chip-${label}`).px(7).py(1).rounded(5).text_size(11).cursor_pointer()
        .bg(sel ? t.accent : t.hover).text_color(sel ? t.accent_foreground : t.foreground).hover((x) => x.bg(sel ? t.accent : t.selected))
        .on_click((_e, cx) => { setShared(`${KEY}.chip`, label); act(cx, "caf", mins == null ? ["caffeinate", "on"] : ["caffeinate", "on", String(mins)]); }).child(label);
    };
    const section = (title) => div().text_size(10).font_semibold().text_color(t.dim).child(title.toUpperCase());
    return v_flex().size_full().px(9).pt(9).pb(10).gap(8).text_size(12).bg(t.popover)
      .child(h_flex().justify_between().items_center().px(2)
        .child(h_flex().gap(6).items_center().child(svg(ICON("coffee")).size(14).text_color(t.muted))
          .child(div().font_semibold().text_size(13).text_color(t.foreground).child("Keep awake")))
        .child(div().id("ka-close").size(20).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.dim).cursor_pointer()
          .hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click(() => closeOverlay(props().overlay))
          .child(svg("mods/workspace-chrome/x.svg").size(13))))
      .when(Boolean(s.error), (el) => el.child(div().px(2).text_color(t.blocked).child(s.error)))
      // Caffeinate
      .child(v_flex().gap(5).px(8).py(6).rounded(6).when(Boolean(caf.on), (el) => el.bg(t.hover))
        .child(h_flex().justify_between().items_center()
          .child(v_flex()
            .child(div().font_medium().text_color(t.foreground).child("Stay awake (lid open)"))
            .child(div().text_size(11).text_color(caf.on ? t.accent : t.dim)
              .child(p === "caf" ? "Updating…" : caf.on ? (caf.until ? `On · ${left(caf.until)} left` : "On · until turned off") : "Off")))
          .child(this.toggle(t, "ka-caf", Boolean(caf.on), p === "caf",
            (_e, cx) => act(cx, "caf", caf.on ? ["caffeinate", "off"] : ["caffeinate", "on"]))))
        .child(h_flex().gap(4).children(CHIPS.map(chip))))
      .child(div().h(1).mx(2).bg(t.border))
      // Lid closed
      .child(v_flex().gap(4).px(8).py(6).rounded(6).when(Boolean(lid.on), (el) => el.border(1).border_color(t.ansi3))
        .child(h_flex().justify_between().items_center()
          .child(v_flex()
            .child(div().font_medium().text_color(t.foreground).child("Lid closed"))
            .child(div().text_size(11).text_color(lid.on ? t.ansi3 : t.dim).when(Boolean(lid.on), (el) => el.font_semibold())
              .child(p === "lid" ? "Waiting for password…" : lid.on ? "ON · keeps running with the lid closed" : "Off")))
          .child(this.toggle(t, "ka-lid", Boolean(lid.on), p === "lid",
            (_e, cx) => act(cx, "lid", ["lid", lid.on ? "off" : "on"]))))
        .child(div().text_size(11).text_color(t.dim).child("Can run hot in a bag — turn off when done; asks for your password.")))
      .child(h_flex().flex_none().justify_end().items_center().px(2).pt(6).border_t(1).border_color(t.border)
        .child(h_flex().id("ka-refresh").flex_none().gap(5).px(8).py(3).items_center().rounded(5).bg(t.hover).text_size(11.5)
          .text_color(t.foreground).cursor_pointer().hover((x) => x.bg(t.selected)).on_click((_e, cx) => readStatus(cx))
          .child(svg(`mods/keep-awake/refresh.svg`).size(11)).child("Refresh status")));
  }
}
