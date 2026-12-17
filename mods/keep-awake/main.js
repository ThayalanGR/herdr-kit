// Keep-awake controls: a status-bar segment, and (opened as an overlay) a small card.
// All state and actions go through ~/.local/bin/awake (caffeinate pid + pmset disablesleep).
// Lid mode needs admin: from the app the helper shows a macOS password dialog, which the
// person may cancel, so every action ends by re-reading the status instead of assuming success.
import { View, div, svg } from "gpui-kit";
import { Button, Switch, h_flex, v_flex } from "gpui-base";
import { exec, theme, props, shared, setShared, closeOverlay, window as appWindow, settings, checking, nextCommand, notify } from "herdr";
import { openFooterPopup } from "./popup.js";

const KEY = "keep-awake";
const ICON = (name) => `mods/${KEY}/${name}.svg`;
const POPUP = { width: 300, height: 300 };
const CHIPS = [["30m", 30], ["1h", 60], ["2h", 120], ["4h", 240], ["∞", null]];
const AWAKE = '"$HOME/.local/bin/awake"';

const state = () => shared(KEY) ?? null;
const pending = () => shared(`${KEY}.pending`) ?? null;

async function status() {
  try { return JSON.parse((await exec("/bin/sh", ["-c", `${AWAKE} status`], { timeout: 10000 })).stdout.trim()); }
  catch { return { error: "status unavailable" }; }
}

function publishStatus(next) {
  if (JSON.stringify(state()) !== JSON.stringify(next)) setShared(KEY, next);
}

function readStatus(cx) {
  const key = KEY + ".reading";
  if (pending() || Number(sessionStorage.getItem(key)) > Date.now()) return;
  const deadline = String(Date.now() + 11000);
  sessionStorage.setItem(key, deadline);
  cx.spawn(async () => {
    const next = await status();
    if (sessionStorage.getItem(key) !== deadline) return;
    sessionStorage.removeItem(key);
    if (!pending()) publishStatus(next);
  });
}

function act(cx, what, args, chip) {
  if (pending()) return;
  sessionStorage.removeItem(KEY + ".reading");
  setShared(`${KEY}.pending`, what);
  cx.spawn(async () => {
    let failed;
    try {
      const r = await exec("/bin/sh", ["-c", `${AWAKE} "$@"`, "awake", ...args], { timeout: what === "lid" ? 180000 : 15000 });
      failed = r.code !== 0;
    } catch { failed = true; }
    if (!failed && chip) setShared(`${KEY}.chip`, chip);
    publishStatus(await status());
    setShared(`${KEY}.pending`, null);
    if (failed && what === "lid") notify({ title: "Lid-closed mode unchanged", body: "The password dialog was cancelled or failed.", level: "warning" });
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
    if (this.popup) {
      this.handle = cx.focus_handle();
      this.handle.focus();
    } else {
      cx.timer.every(30000, cx => { if (appWindow()?.visible !== false) readStatus(cx); });
      cx.spawn(async (cx) => {
        for (;;) {
          if (await nextCommand() === "lid-toggle") act(cx, "lid", ["lid", state()?.lid?.on ? "off" : "on"]);
        }
      });
    }
    if (!this.popup || !state()) readStatus(cx);
    cx.timer.every(60000, cx => {
      if (state()?.caffeinate?.until && appWindow()?.visible !== false) cx.notify();
    });
  }

  render() {
    return this.popup ? this.card(theme()) : this.segment(theme());
  }

  segment(t) {
    const s = state(), p = pending();
    const caf = s?.caffeinate, lid = s?.lid, zoom = settings().zoom || 1;
    const width = (this.footerWidth ?? 0) / zoom;
    const cafText = caf?.on ? `Awake ${caf.until ? left(caf.until) : "∞"}` : s?.error ? "Awake ?" : "Sleep normal";
    const tip = !s ? "Keep awake" : s.error ? `Keep awake: ${s.error}` : [
      `Keep awake: ${caf?.on ? (caf.until ? `on, ${left(caf.until)} left` : "on until turned off") : "off"}`,
      `Lid-closed mode: ${lid?.on ? "ON (keeps running with the lid closed)" : "off"}`,
    ].join("\n");
    const open = () => openFooterPopup(KEY, POPUP);
    const pill = Button.new(KEY).tab_stop(width >= 14).flex().min_w(0).max_w(width).overflow_hidden()
      .h(22).px(width < 25 ? 0 : 6).gap(5).items_center().rounded(6).text_size(11.5)
      .focus(s => s.bg(t.selected)).hover(s => s.bg(t.hover)).accessibility_label(tip)
      .cursor_pointer().on_click(open).tooltip(tip)
      .when(Boolean(lid?.on), el => el.child(h_flex().flex_none().gap(5).px(width >= 25 ? 3 : 0).h(18)
        .items_center().rounded(4).bg(t.ansi3).text_color(t.background).font_semibold()
        .child(svg(ICON("laptop")).size(12).flex_none())
        .when(width >= (caf?.on ? 158 : 130), el => el.child("Lid-closed ON"))))
      .when(!lid?.on || (caf?.on && width >= 44), el => el
        .child(svg(ICON(caf?.on ? "coffee" : "moon")).size(13).flex_none().text_color(caf?.on ? t.accent : t.dim))
        .when(width >= (lid?.on ? 220 : 110), el => el.child(div().min_w(0).truncate().text_color(t.foreground).child(cafText))))
      .when(Boolean(p) && width >= 64, el => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.dim).spin(900)));

    return h_flex().size_full().min_w(0).justify_end().items_center().overflow_hidden()
      .on_size_change(({ width }, cx) => {
        if (width === this.footerWidth) return;
        this.footerWidth = width;
        cx.notify();
      })
      .when(width >= 14, el => el.child(pill));
  }

  toggle(t, id, label, on, busy, action) {
    return Switch.new(id).checked(on).disabled(busy).tab_stop(!busy).accessibility_label(label)
      .focus(s => s.border_color(t.foreground)).border(1).border_color(on ? t.accent : t.border).flex().w(30).h(17).flex_none().p(2).rounded(9).cursor_pointer()
      .bg(on ? t.accent : t.border).when(on, (el) => el.justify_end()).when(busy, (el) => el.opacity(0.5))
      .on_change((_checked, cx) => action(cx)).child(div().size(11).rounded(7).bg(on ? t.accent_foreground : t.muted));
  }

  card(t) {
    const s = state() ?? {}, p = pending();
    const caf = s.caffeinate ?? {}, lid = s.lid ?? {};
    const chip = ([label, mins]) => {
      // The helper doesn't say which duration was picked; remember the last chip clicked.
      const sel = caf.on && (mins == null ? !caf.until : Boolean(caf.until) && shared(`${KEY}.chip`) === label);
      return Button.new(`ka-chip-${label}`).selected(sel).disabled(Boolean(p)).tab_stop(!p)
        .focus(s => s.bg(t.selected)).accessibility_label(mins == null ? "Stay awake until turned off" : `Stay awake for ${label}`).px(7).py(1).rounded(5).text_size(11).cursor_pointer()
        .bg(sel ? t.accent : t.hover).text_color(sel ? t.accent_foreground : t.foreground).hover((x) => x.bg(sel ? t.accent : t.selected))
        .on_click((_e, cx) => act(cx, "caf", mins == null ? ["caffeinate", "on"] : ["caffeinate", "on", String(mins)], label)).child(label);
    };
    return v_flex().id(KEY + "-card").role("dialog").accessibility_label("Keep awake")
      .when(Boolean(this.handle), el => el.track_focus(this.handle))
      .size_full().min_h(0).p(10).gap(8).text_size(12).bg(t.popover)
      .child(h_flex().flex_none().justify_between().items_center().px(2)
        .child(h_flex().gap(6).items_center().child(svg(ICON("coffee")).size(14).text_color(t.muted))
          .child(div().font_semibold().text_size(13).text_color(t.foreground).child("Keep awake")))
        .child(Button.new("ka-close").tab_stop(true).tooltip("Close").accessibility_label("Close Keep awake").focus(s => s.bg(t.selected)).size(20).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.dim).cursor_pointer()
          .hover((x) => x.bg(t.hover).text_color(t.foreground)).on_click(() => closeOverlay(props().overlay))
          .child(svg("mods/workspace-chrome/x.svg").size(13))))
      .child(v_flex().id(KEY + "-body").flex_1().min_h(0).gap(8).pr(4).overflow_y_scrollbar()
        .when(Boolean(s.error), (el) => el.child(div().px(2).text_color(t.blocked).child(s.error)))
      // Caffeinate
      .child(v_flex().flex_none().gap(5).px(8).py(6).rounded(6).when(Boolean(caf.on), (el) => el.bg(t.hover))
        .child(h_flex().gap(8).justify_between().items_center()
          .child(v_flex().min_w(0)
            .child(div().font_medium().text_color(t.foreground).child("Stay awake (lid open)"))
            .child(div().text_size(11).text_color(caf.on ? t.accent : t.dim)
              .child(p === "caf" ? "Updating…" : caf.on ? (caf.until ? `On · ${left(caf.until)} left` : "On · until turned off") : "Off")))
          .child(this.toggle(t, "ka-caf", "Stay awake with lid open", Boolean(caf.on), Boolean(p),
            (cx) => act(cx, "caf", caf.on ? ["caffeinate", "off"] : ["caffeinate", "on"]))))
        .child(h_flex().flex_wrap().gap(4).children(CHIPS.map(chip))))
      .child(div().h(1).mx(2).bg(t.border))
      // Lid closed
      .child(v_flex().flex_none().gap(4).px(8).py(6).rounded(6).when(Boolean(lid.on), (el) => el.border(1).border_color(t.ansi3))
        .child(h_flex().gap(8).justify_between().items_center()
          .child(v_flex().min_w(0)
            .child(div().font_medium().text_color(t.foreground).child("Lid closed"))
            .child(div().text_size(11).text_color(lid.on ? t.ansi3 : t.dim).when(Boolean(lid.on), (el) => el.font_semibold())
              .child(p === "lid" ? "Waiting for password…" : lid.on ? "ON · keeps running with the lid closed" : "Off")))
          .child(this.toggle(t, "ka-lid", "Stay awake with lid closed", Boolean(lid.on), Boolean(p),
            (cx) => act(cx, "lid", ["lid", lid.on ? "off" : "on"]))))
        .child(div().text_size(11).text_color(t.dim).child("Can run hot in a bag — turn off when done; asks for your password."))))
      .child(h_flex().flex_none().justify_end().items_center().px(2).pt(6).border_t(1).border_color(t.border)
        .child(Button.new("ka-refresh").disabled(Boolean(p)).tab_stop(!p).flex().focus(s => s.bg(t.selected)).flex_none().gap(5).px(8).py(3).items_center().rounded(5).bg(t.hover).text_size(11.5)
          .text_color(t.foreground).cursor_pointer().hover((x) => x.bg(t.selected)).on_click((_e, cx) => readStatus(cx))
          .child(svg(`mods/keep-awake/refresh.svg`).size(11)).child("Refresh status")));
  }
}
