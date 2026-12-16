// Modified for Herdr Kit from Herdr 0.1.20.
// Notifications at the TOP-RIGHT. A clone of the shipped `toast` (same look, click runs the
// action, `hc machine login` copy button). Herdr places its toast overlay itself (bottom-right),
// so the copy Herdr opens is only a relay: it reopens the toast as a frameless `window` overlay
// at the top-right and closes itself. Windows don't dim the app or take the keyboard; this one
// dismisses itself after `timeout` (paused while hovered) or on click.
// Stacking: each toast takes the first free slot (shared "toast-top.slots"); no reflow when an
// upper one closes, the next toast fills the gap.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, openOverlay, run, theme, shared, setShared, settings, readTextFile, appHome, checking } from "herdr";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };
const W = 360, H = 64, GAP = 8, MARGIN = 12, TOP = 54; // TOP: just under the 46px tab bar
const DEFAULT_TIMEOUT = 6000;
const SLOTS = "toast-top.slots";

const slots = () => shared(SLOTS) ?? {};

export default class Toast extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (p.slot != null || checking()) {
      this.hovered = false;
      if (p.slot != null) this.arm(cx, p.timeout ?? DEFAULT_TIMEOUT);
      return;
    }
    // Relay: pick a slot, open the real toast at the top-right, close Herdr's copy.
    cx.spawn(async (cx) => {
      let width = 0;
      try { width = JSON.parse(await readTextFile(`${appHome()}/window.json`)).bounds?.[2] ?? 0; } catch {}
      const taken = slots();
      let slot = 0;
      while (taken[slot]) slot++;
      const id = `${Date.now()}-${slot}`;
      setShared(SLOTS, { ...taken, [slot]: id });
      const zoom = Number(settings().zoom) || 1;
      const { overlay, ...rest } = p;
      openOverlay({
        mod: "toast-top", kind: "window", frame: "none", width: W, height: H,
        // window.json's width when known; otherwise far right, which the host clamps to the edge.
        at: { x: width ? width - (W + MARGIN) * zoom : 1e5, y: (TOP + slot * (H + GAP)) * zoom },
        props: { ...rest, slot, id },
      });
      closeOverlay(overlay);
    });
  }

  arm(cx, ms) {
    cx.timer.after(ms, (cx) => {
      if (this.hovered) return this.arm(cx, 1500);
      this.dismiss();
    });
  }

  dismiss() {
    const p = props() ?? {};
    const s = { ...slots() };
    if (s[p.slot] === p.id) { delete s[p.slot]; setShared(SLOTS, s); }
    closeOverlay(p.overlay);
  }

  async close() {
    // Closed from outside (layout switch): free the slot too.
    const p = props() ?? {};
    const s = slots();
    if (p.slot != null && s[p.slot] === p.id) { const n = { ...s }; delete n[p.slot]; setShared(SLOTS, n); }
  }

  render(cx) {
    const t = theme();
    const p = props() ?? {};
    if (p.slot == null && !checking()) return div();
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const text = (value) => div().truncate().child(typeof value === "string" ? value.split("\n", 1)[0] : value);
    return h_flex()
      .id("toast")
      .size_full()
      .px(16)
      .gap(12)
      .items_center()
      .rounded(10)
      .border(1)
      .border_color(t.border)
      .shadow_lg()
      .bg(t.popover)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_hover((h) => { this.hovered = h; })
      // A window drags on any press it doesn't stop: stop it so a click never moves the toast.
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        this.dismiss();
      })
      .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]))
      .child(
        v_flex()
          .flex_1()
          .overflow_hidden()
          .child(text(login ? `${login[1]} needs a login: run` : p.title ?? "").font_semibold().text_size(13).text_color(t.foreground))
          .when(!login && Boolean(p.body), (el) => el.child(text(p.body).text_size(12).text_color(t.muted)))
          .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
            .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised)
              .text_size(12).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover))
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
              .child(this.copied ? "Copied" : "Copy")))),
      )
      .child(div().id("toast-close").flex_none().px(4).text_size(12).text_color(t.dim).hover((s) => s.text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.dismiss(); }).child("✕"));
  }
}
