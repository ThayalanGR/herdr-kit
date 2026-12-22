import { div } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";

// Keep redemption entirely on the provider's site. Never use links from usage data.
const destinations = {
  "claude-limits": ["Claude", "https://claude.ai/settings/usage"],
  "codex-limits": ["Codex", "https://chatgpt.com/codex/settings/usage"],
};

export function resetPanel(t, key, usage, clock) {
  const [provider, url] = destinations[key];
  const claude = key === "claude-limits";
  const now = Date.now() / 1000;
  const age = now - usage.fetched;
  const { count, expires } = usage.resets ?? {};
  const known = !claude && !usage.error && !usage.stale && age >= 0 && age < 300 &&
    Number.isSafeInteger(count) && count >= 0 && (expires == null || expires > now);
  const status = !known ? "Check availability" : count ? `${count} banked` : "None banked";
  let hint = "See Usage for eligibility and confirmation.";
  if (claude) {
    hint = "Claude grants resets occasionally. Any you hold appear under Limit resets with their expiry. A Fable reset restores Fable weekly usage and refills the 5-hour limit.";
  } else if (known && count && expires) {
    hint = `${count === 1 ? "Expires" : "Next expiry"} ${clock(expires, true)}`;
  } else if (known && count) {
    hint = expires === null ? "No expiry listed. Codex confirms eligibility."
      : "Refresh for expiry details. Codex confirms eligibility.";
  }
  return v_flex().flex_none().gap(5).px(6).py(5).rounded(6).bg(t.hover)
    .child(h_flex().flex_wrap().gap(4).items_center().justify_between()
      .child(div().text_size(10).font_semibold().text_color(t.dim).child("LIMIT RESETS"))
      .child(div().text_size(11).font_medium().text_color(known && count ? t.foreground : t.dim).child(status)))
    .child(div().text_size(11).text_color(t.dim).child(hint))
    .child(Button.new(key + "-reset-link").tab_stop(true).flex().items_center()
      .px(7).py(4).rounded(5).text_size(11).font_medium().text_color(t.foreground)
      .bg(t.popover).focus(s => s.bg(t.selected)).hover(s => s.bg(t.selected)).cursor_pointer()
      .accessibility_label(`Open ${provider} usage settings in browser`).tooltip(url)
      .on_click((_event, cx) => cx.open_url(url))
      .child(`Open ${provider} usage ↗`));
}
