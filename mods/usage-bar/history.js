import { div } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";

// Herdr persists each provider's shared widget state on this Mac. Keep one
// observation per local date, never add percentages from different devices.
const day = sec => new Date(sec * 1000).toDateString();
const valid = n => Number.isFinite(n) && n >= 0 && n <= 100;

export function withHistory(previous, usage, now = Date.now() / 1000) {
  const since = new Date(now * 1000);
  since.setHours(0, 0, 0, 0);
  since.setDate(since.getDate() - 29);
  const history = (previous?.history ?? []).filter(row => row.at >= since.getTime() / 1000);
  const last = history[0];
  const at = usage.fetched;
  const result = { ...usage, history };
  if (usage.stale || usage.error || !Number.isFinite(at) || at > now + 60 ||
      now - at > 300 || (last && at <= last.at)) return result;

  const row = { at };
  for (const [key, kind] of [["s", "session"], ["w", "weekly_all"]]) {
    const limit = usage.limits?.find(l => l.kind === kind);
    const used = limit?.pct ?? usage[key], reset = limit?.reset ?? usage[key + "r"];
    if (!valid(used) || (reset && reset <= at)) continue;
    row[key] = used;
    if (Number.isFinite(reset)) row[key + "r"] = reset;
  }
  if (row.s == null && row.w == null) return result;
  if (last && day(last.at) === day(at)) {
    history.shift();
    if (last.early) row.early = last.early;
  }
  // Require a drop observed before the old deadline. A different date
  // after an offline gap or small changes in server timestamps prove little.
  if (last && row.w < last.w && at + 60 < last.wr && row.wr > last.wr + 300)
    row.early = { at, old: last.wr, next: row.wr, before: last.w, after: row.w };
  history.unshift(row);
  return result;
}

export function localDate(sec) {
  const d = new Date(sec * 1000);
  return ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"][d.getMonth()] + " " + d.getDate();
}

export function historyPanel(t, key, rows, view, clock, pct) {
  const left = used => valid(used) ? pct(100 - used) : "—";
  const stamp = sec => localDate(sec) + " " + clock(sec, false);
  const notice = e => div().text_color(t.ansi3)
    .child(`Possible early weekly reset · ${stamp(e.at)}\n${left(e.before)} → ${left(e.after)} left · due ${stamp(e.old)} → ${stamp(e.next)}`);
  return v_flex().flex_none().gap(5).px(6).text_size(11).text_color(t.dim)
    .child(Button.new(key + "-history").tab_stop(true).focus(s => s.bg(t.selected))
      .flex().py(4).rounded(4).cursor_pointer().hover(s => s.bg(t.hover))
      .accessibility_label(view.showHistory ? "Hide usage history" : "Show usage history")
      .on_click((_e, cx) => { view.showHistory = !view.showHistory; cx.notify(); })
      .child(div().font_semibold().text_color(t.foreground)
        .child((view.showHistory ? "▾" : "▸") + "  History on this Mac · 30 days")))
    .when(!view.showHistory && Boolean(rows[0]?.early), el => el.child(notice(rows[0].early)))
    .when(view.showHistory, el => el
      .child(div().child("Account limits left at the last check each day, including use on other devices."))
      .children(rows.map(row => v_flex().flex_none().gap(3)
        .child(h_flex().justify_between().flex_wrap().gap(4)
          .child(div().child(stamp(row.at)))
          .child(div().text_color(t.foreground).child(`5h ${left(row.s)}   7d ${left(row.w)}`)))
        .when(Boolean(row.early), item => item.child(notice(row.early))))));
}
