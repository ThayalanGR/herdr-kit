import { View, div, svg } from "gpui-kit";
import { Button, Checkbox, h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, exec, home, props, run, theme } from "herdr";

// Key, name, description and, for a setting that builds on another, its parent.
const FEATURES = [
  ["Workspace", [
    ["notes", "Notes", "Write notes beside Files and Changes."],
    ["shortcuts", "Keyboard shortcuts", "⌘⇧N shows or hides Notes. ⌘⌥N starts a new note.", "notes"],
    ["apple_suggestions", "Writing suggestions", "Suggest text as you type with Apple Intelligence, on this Mac.", "notes"],
    ["awake", "Keep awake", "Add a control to the status bar that stops your Mac sleeping."],
    ["toasts", "Top-right notifications", "Show Herdr notifications in the top-right corner."],
  ]],
  ["Coding agents", [
    ["claude_usage", "Claude usage", "Show your Claude plan limits in the status bar."],
    ["codex_usage", "Codex usage", "Show your Codex plan limits in the status bar."],
    ["relight", "Reopen agents", "After a restart, run herdr-kit relight to bring your agents back."],
    ["hybrid", "Hybrid handoffs", "Let Claude and Codex hand work to each other. Workers run with full access."],
    ["tab_titles", "Claude tab titles", "Name tabs after the Claude conversation in them."],
  ]],
  ["Advanced", [
    ["bridge", "Legacy protocol bridge", "Support older apps that use protocol 22. Most people can leave this off."],
  ]],
];
const UPDATES = ["updates", "Automatic updates", "Check every day and install new verified releases."];
const NAMES = Object.fromEntries([...FEATURES.flatMap(([, rows]) => rows), UPDATES].map(([key, name]) => [key, name]));

// These follow their tools: on means on wherever the tools are installed.
const AUTO = new Set(["codex_usage", "hybrid", "relight"]);
const REQUIREMENTS = {
  codex_usage: ["codex"],
  claude_usage: ["jq", "claude"],
  hybrid: ["hc", "jq"],
  tab_titles: ["hc", "jq"],
  relight: ["hc"],
  apple_suggestions: ["swiftc"],
  bridge: ["hc"],
};
const TOOLS = { codex: "Codex CLI", claude: "Claude Code", hc: "Herdr Core (hc)", jq: "jq", swiftc: "Xcode" };

const BUSY = {
  status: "Loading settings…",
  check: "Checking for updates…",
  update: "Installing the update…",
  rollback: "Restoring the previous version…",
  resume: "Turning updates back on…",
};
const CLEAR = "#00000000"; // Herdr has no named colors.
const ICON = name => `mods/workspace-chrome/${name}.svg`;
const list = items => items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

async function request(action, changes = {}) {
  const result = await exec(home() + "/.local/bin/herdr-kit", ["panel", action, JSON.stringify(changes)], { timeout: 120000 });
  if (result.code !== 0) throw Error(result.stderr.trim() || `Herdr Kit stopped with status ${result.code}.`);
  const status = JSON.parse(result.stdout);
  if (typeof status?.version !== "string" || !status.config || !status.enabled) {
    throw Error("Herdr Kit returned settings this panel cannot read.");
  }
  return status;
}

function explain(error) {
  const text = (error.message || String(error)).trim().replace(/^herdr-kit: /, "").replaceAll(home() + "/", "~/")
    .replace(/^Existing or locally changed files\. Review before proceeding\./, "These files were edited outside Herdr Kit:")
    .slice(0, 360);
  const needs = text.match(/^(\w+) needs ([\w, ]+)$/);
  if (!needs) return text;
  return `${NAMES[needs[1]] ?? needs[1]} needs ${list(needs[2].split(", ").map(tool => TOOLS[tool] ?? tool))}.`;
}

function button(t, id, label, action, { disabled = false, primary = false } = {}) {
  return Button.new(id).disabled(disabled).tab_stop(!disabled).accessibility_label(label)
    .flex().flex_none().h(28).px(12).items_center().justify_center().rounded(7).border(1)
    .border_color(primary ? t.accent : t.border).bg(primary ? t.accent : t.raised)
    .text_color(primary ? t.accent_foreground : t.foreground).font_medium()
    .when(disabled, el => el.opacity(0.45))
    .when(!disabled, el => el.cursor_pointer().hover(s => primary ? s.opacity(0.88) : s.bg(t.hover))
      .focus(s => s.border_color(t.foreground)))
    .on_click((_event, cx) => { action(cx); cx.notify(); }).child(label);
}

const spinner = (t, size = 13) => svg(ICON("spinner")).size(size).flex_none().text_color(t.accent).spin(900);

export default class KitSettings extends View {
  init(_props, cx) {
    this.launcher = !props()?.overlay;
    if (this.launcher) return;
    this.handle = cx.focus_handle();
    this.page = "features";
    this.status = null;
    this.tools = null;
    this.changes = {}; // Switched but not sent yet.
    this.saving = {};  // Being saved now.
    this.pending = null;
    this.confirm = false;
    this.closing = false;
    this.notice = "";
    this.error = "";
    if (checking()) return;
    this.handle.focus();
    this.run("status", cx);
  }

  run(action, cx) {
    if (this.pending) return;
    this.pending = action;
    this.confirm = false;
    this.error = this.notice = "";
    cx.spawn(async cx => {
      try {
        this.accept(await request(action), action);
        if (action !== "status") this.notice = this.status.message;
      } catch (error) {
        this.error = explain(error);
      }
      this.settle(cx);
    });
  }

  // Save each switch as it moves. Switches moved meanwhile go in the next save.
  save(cx) {
    if (this.pending || !Object.keys(this.changes).length) return;
    this.pending = "apply";
    this.saving = this.changes;
    this.changes = {};
    this.error = this.notice = "";
    cx.spawn(async cx => {
      try {
        this.accept(await request("apply", this.saving), "apply");
        const keys = Object.keys(this.saving);
        this.notice = keys.length > 1 ? `${keys.length} changes saved`
          : `${NAMES[keys[0]]} turned ${this.status.enabled[keys[0]] ? "on" : "off"}`;
      } catch (error) {
        // Waiting switches would likely fail the same way, so return them too.
        const names = Object.keys({ ...this.saving, ...this.changes }).map(key => NAMES[key]);
        this.error = `${list(names)} could not be changed. ${explain(error)}`;
        this.changes = {};
      }
      this.saving = {};
      this.settle(cx);
    });
  }

  accept(status, action) {
    // Only a check looks for releases. Keep what it found until the version changes.
    if (action !== "check" && status.version === this.status?.version) status.available ??= this.status.available;
    this.status = status;
    this.tools = Array.isArray(status.tools) ? new Set(status.tools) : null;
  }

  settle(cx) {
    this.pending = null;
    if (this.error) this.closing = false;
    else if (Object.keys(this.changes).length) this.save(cx);
    else if (this.closing) closeOverlay(props()?.overlay);
    cx.notify();
  }

  toggle(key, on, cx) {
    if (this.locked()) return;
    if (!(key in this.saving) && on === this.status.enabled[key]) delete this.changes[key];
    else this.changes[key] = on && AUTO.has(key) ? "auto" : on;
    // Nothing saves while a feature is on without its tools, so turn those off together.
    if (!on && this.missing(key).length) for (const other of Object.keys(REQUIREMENTS)) {
      if (this.status.config[other] === true && this.on(other) && this.missing(other).length) this.changes[other] = false;
    }
    this.save(cx);
    cx.notify();
  }

  // Features set differently from their defaults, and the switches a reset would move.
  defaults() {
    const { config, defaults = {} } = this.status;
    const keys = FEATURES.flatMap(([, rows]) => rows.map(([key]) => key)).filter(key => key in defaults);
    const target = key => defaults[key] !== false && !this.missing(key).length;
    return {
      changes: Object.fromEntries(keys.filter(key => config[key] !== defaults[key]).map(key => [key, defaults[key]])),
      moves: keys.filter(key => this.on(key) !== target(key)), target,
    };
  }

  reset(cx) {
    this.confirm = false;
    this.changes = this.defaults().changes;
    this.save(cx);
  }

  // What the switch shows. It moves at once and returns if saving fails.
  on(key) {
    const next = this.changes[key] ?? this.saving[key];
    return next === undefined ? Boolean(this.status.enabled[key]) : next !== false;
  }

  locked() {
    return Boolean(this.status.development || this.closing || (this.pending && this.pending !== "apply"));
  }

  missing(key) {
    return this.tools ? (REQUIREMENTS[key] ?? []).filter(tool => !this.tools.has(tool)) : [];
  }

  dismiss(cx) {
    if (this.confirm) {
      this.confirm = false;
      this.handle.focus();
    } else if (this.pending && this.pending !== "status") this.closing = true; // Finish first.
    else closeOverlay(props()?.overlay);
    cx.notify();
  }

  setting(t, [key, name, detail, parent]) {
    const missing = this.missing(key);
    // One that is on without its tools stops its parent from turning on, so it stays usable.
    const waiting = parent && !this.on(parent) && !(this.on(key) && missing.length);
    const on = !waiting && this.on(key);
    const busy = key in this.saving || key in this.changes;
    let hint = "", alert = false;
    if (waiting) hint = `Turn on ${NAMES[parent]} to use this.`;
    else if (missing.length) {
      hint = on ? `Not working: needs ${list(missing.map(tool => TOOLS[tool]))}.`
        : `Needs ${list(missing.map(tool => TOOLS[tool]))}.`;
      alert = on;
    } else if (key === "updates" && !this.status.trusted) hint = "Needs signed updates to be set up.";
    // Anything that is on can always be turned off.
    const disabled = this.locked() || waiting || (!on && Boolean(hint));
    // Herdr drops focus styles on its Switch, so the keyboard position would be invisible.
    const control = Checkbox.new(key).role("switch").checked(on).disabled(disabled).tab_stop(!disabled)
      .accessibility_label(name).flex().flex_none().items_center().gap(9).p(3).rounded(12)
      .border(1).border_color(CLEAR).focus(s => s.border_color(t.accent))
      .when(disabled, el => el.opacity(0.4)).when(!disabled, el => el.cursor_pointer())
      .on_change((next, cx) => this.toggle(key, next, cx))
      .child(busy ? spinner(t) : div().text_size(12).text_color(on ? t.foreground : t.muted).child(on ? "On" : "Off"))
      .child(div().relative().w(36).h(20).flex_none().rounded(10).border(1)
        .border_color(on ? t.accent : t.input).bg(on ? t.accent : t.raised)
        .child(div().absolute().top(2).left(on ? 18 : 2).size(14).rounded(7)
          .bg(on ? t.accent_foreground : t.muted)));
    return h_flex().gap(16).items_center().justify_between().pl(parent ? 32 : 16).pr(13).py(11).flex_none()
      .child(v_flex().flex_1().min_w(0).gap(3).when(waiting, el => el.opacity(0.6))
        .child(div().text_size(13.5).font_medium().child(name))
        .child(div().text_size(12).line_height("17px").text_color(t.muted).child(detail))
        .when(Boolean(hint), el => el.child(div().text_size(12).line_height("17px")
          .text_color(alert ? t.blocked : t.working).child(hint))))
      .child(control);
  }

  group(t, title, rows) {
    return v_flex().flex_none().gap(7)
      .child(div().px(4).text_size(12).font_semibold().text_color(t.muted).child(title))
      .child(v_flex().rounded(10).border(1).border_color(t.border).bg(t.background).overflow_hidden()
        .children(rows.map((row, index) => index ? row.border_t(1).border_color(t.border) : row)));
  }

  features(t) {
    const missing = Object.keys(REQUIREMENTS).some(key => this.missing(key).length);
    return [
      ...(missing || !this.tools ? [h_flex().flex_none().gap(12).items_center().px(4)
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).child(this.tools
          ? "Some features need a tool that is not installed." : "Installed tools could not be checked."))
        .child(button(t, "recheck", "Check again", cx => this.run("status", cx), { disabled: Boolean(this.pending) }))] : []),
      ...FEATURES.map(([title, rows]) => this.group(t, title, rows.map(row => this.setting(t, row)))),
      this.group(t, "Reset", [this.resetting(t)]),
    ];
  }

  resetting(t) {
    const busy = Boolean(this.pending || this.status.development);
    const { moves, target } = this.defaults();
    if (!this.confirm || !moves.length) return this.line(t, "Reset to defaults", moves.length
      ? "Put every feature on this page back to its original setting." : "Every feature already uses its original setting.",
      button(t, "reset", "Reset…", () => { this.confirm = true; }, { disabled: busy || !moves.length }));
    const says = [[true, "Turns on"], [false, "Turns off"]].map(([on, verb]) => {
      const names = moves.filter(key => target(key) === on).map(key => NAMES[key]);
      return names.length ? `${verb} ${list(names)}. ` : "";
    }).join("");
    return this.line(t, "Reset to defaults?", `${says}Your notes and update settings stay as they are.`,
      h_flex().gap(8).flex_none().child(button(t, "cancel", "Cancel", cx => this.dismiss(cx)))
        .child(button(t, "confirm", "Reset", cx => this.reset(cx), { primary: true, disabled: busy })));
  }

  // One line of text with its action on the right.
  line(t, title, detail, action) {
    return h_flex().gap(16).items_center().px(16).py(12).flex_none()
      .child(v_flex().flex_1().min_w(0).gap(3).child(div().text_size(13.5).font_medium().child(title))
        .child(div().text_size(12).line_height("17px").text_color(t.muted).child(detail)))
      .child(action);
  }

  updates(t) {
    const { available, paused, rollback, trusted, version } = this.status;
    const busy = Boolean(this.pending || this.status.development);
    return [
      this.group(t, "Herdr Kit", [
        available
          ? this.line(t, `Version ${available} is available`, `You have ${version}. Panels may reload while it installs.`,
            button(t, "update", "Install update", cx => this.run("update", cx), { primary: true, disabled: busy }))
          : this.line(t, `Version ${version}`, trusted ? "Every release is verified before it installs."
            : "Run ./install.command --ota to set up signed updates.",
            button(t, "check", "Check for updates", cx => this.run("check", cx), { disabled: busy || !trusted })),
        this.setting(t, UPDATES),
        ...(paused ? [this.line(t, "Updates are paused", "They paused when you restored an earlier version.",
          button(t, "resume", "Resume updates", cx => this.run("resume", cx), { disabled: busy }))] : []),
      ]),
      this.group(t, "Recovery", [
        this.confirm
          ? this.line(t, "Undo the last change?", "This restores the previous version or settings and pauses automatic updates. Your notes are kept.",
            h_flex().gap(8).flex_none().child(button(t, "cancel", "Cancel", cx => this.dismiss(cx)))
              .child(button(t, "confirm", "Restore", cx => this.run("rollback", cx), { primary: true, disabled: busy })))
          : this.line(t, "Previous installation", rollback ? "Undo your last update or settings change." : "Nothing to restore yet.",
            button(t, "rollback", "Restore…", () => { this.confirm = true; }, { disabled: busy || !rollback })),
      ]),
    ];
  }

  // The footer always says what is happening, so nothing above it moves.
  progress(t) {
    let icon = null, text = "Changes save automatically", color = t.muted;
    if (this.pending === "apply") {
      const [key, ...more] = Object.keys(this.saving);
      icon = spinner(t);
      text = more.length ? `Saving ${more.length + 1} changes…` : `Turning ${this.saving[key] === false ? "off" : "on"} ${NAMES[key]}…`;
    } else if (this.pending) {
      icon = spinner(t);
      text = BUSY[this.pending];
    } else if (this.error) {
      text = this.error;
      color = t.blocked;
    } else if (this.status?.development) {
      text = "Live reload is on. Run herdr-kit dev stop to change settings.";
      color = t.working;
    } else if (this.notice) {
      icon = svg(ICON("check")).size(13).flex_none().text_color(t.accent);
      text = this.notice;
      color = t.foreground;
    }
    if (this.closing) text += " This closes when it is done.";
    return h_flex().id("kit-progress").role("status").flex_1().min_w(0).gap(8).items_center()
      .text_size(12).line_height("17px").text_color(color)
      .when(Boolean(icon), el => el.child(icon)).child(div().min_w(0).child(text));
  }

  tabs(t) {
    return h_flex().flex_none().p(2).gap(2).rounded(8).border(1).border_color(t.border).bg(t.background)
      .children([["features", "Features"], ["updates", "Updates"]].map(([page, label]) => {
        const active = this.page === page;
        return Button.new(`page-${page}`).selected(active).tab_stop(true).accessibility_label(label)
          .flex().items_center().gap(6).h(26).px(13).rounded(6).border(1).cursor_pointer().font_medium()
          .border_color(active ? t.input : CLEAR).text_color(active ? t.foreground : t.muted)
          .when(active, el => el.bg(t.raised)).hover(s => s.text_color(t.foreground)).focus(s => s.border_color(t.accent))
          .on_click((_event, cx) => { this.page = page; this.confirm = false; cx.notify(); }).child(label)
          .when(page === "updates" && Boolean(this.status?.available), el => el.child(div().size(6).rounded(3).bg(t.accent)));
      }));
  }

  render() {
    const t = theme();
    if (this.launcher) {
      const label = "Herdr Kit Settings";
      return h_flex().size_full().items_center().justify_center()
        .child(Button.new("kit-settings-launcher").tab_stop(true).accessibility_label(label).tooltip(label)
          .flex().size(28).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
          .text_color(t.muted).hover(s => s.bg(t.raised).text_color(t.foreground))
          .focus(s => s.bg(t.selected).text_color(t.accent))
          .on_click((_event, cx) => {
            cx.stop_propagation();
            run("mod.open", { name: "kit-settings" });
          })
          .child(svg("mods/kit-settings/mark.svg").size(17)));
    }
    const root = v_flex().id("kit-settings").role("dialog").accessibility_label("Herdr Kit Settings")
      .track_focus(this.handle).on_key_down((e, cx) => {
        if (e.key === "escape") {
          this.dismiss(cx);
          cx.stop_propagation();
        }
      }).size_full().min_h(0).bg(t.popover).text_color(t.foreground).text_size(13);
    root.child(h_flex().flex_none().px(18).py(13).gap(11).items_center().border_b(1).border_color(t.border)
      .child(h_flex().size(34).flex_none().items_center().justify_center().rounded(8).bg(t.raised)
        .child(svg("mods/kit-settings/mark.svg").size(18).text_color(t.accent)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().font_semibold().text_size(15).truncate().child("Herdr Kit Settings"))
        .child(div().text_size(11.5).text_color(t.muted).child(this.status
          ? `Version ${this.status.version}${this.status.development ? " · Development" : ""}` : " ")))
      .when(Boolean(this.status), el => el.child(this.tabs(t))));
    const body = v_flex().id(`kit-content-${this.page}`).flex_1().min_h(0).overflow_y_scrollbar().px(18).py(15).gap(18);
    if (this.status) body.children(this.page === "features" ? this.features(t) : this.updates(t));
    else if (this.error) body.child(v_flex().size_full().items_center().justify_center().gap(12)
      .child(div().text_color(t.muted).child("Your settings could not be loaded."))
      .child(button(t, "retry", "Try again", cx => this.run("status", cx), { primary: true })));
    return root.child(body)
      .child(h_flex().flex_none().min_h(52).px(18).py(11).gap(14).items_center().border_t(1).border_color(t.border)
        .child(this.progress(t))
        .child(button(t, "kit-close", "Done", cx => this.dismiss(cx), { primary: true, disabled: this.closing })));
  }
}
