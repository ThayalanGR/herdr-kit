import { View } from "gpui-kit";
import { h_flex } from "gpui-base";
import { settings, theme } from "herdr";
import ClaudeLimits from "./claude-limits.js";
import CodexLimits from "./codex-limits.js";

export default class UsageBar extends View {
  init(props, cx) {
    this.providers = [new ClaudeLimits(), new CodexLimits()];
    for (const provider of this.providers) provider.init(props, cx);
  }

  render() {
    const t = theme();
    const width = Math.max(0, Math.floor((this.width ?? 0) / (settings().zoom || 1)));
    const gap = width >= 54 ? 6 : 0;
    const room = width - gap;
    const half = Math.floor(room / 2);
    const [claude, codex] = this.providers;
    const split = Math.min(claude.fullWidth ?? half, half) + Math.max(0, room - half - (codex.fullWidth ?? room - half));
    return h_flex().id("usage-bar").size_full().min_w(0).items_center().gap(gap).overflow_hidden()
      .on_size_change(({ width }, cx) => {
        if (width === this.width) return;
        this.width = width;
        cx.notify();
      })
      .child(claude.segment(t, split))
      .child(codex.segment(t, room - split));
  }
}
