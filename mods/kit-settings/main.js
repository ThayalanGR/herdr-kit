import { View, div, svg } from "gpui-kit";
import { Button, Switch, h_flex, v_flex } from "gpui-base";
import { checking, closeOverlay, exec, home, props, run, theme } from "herdr";

const FEATURES = [
  ["Workspace", [
    ["notes", "Notes", "Keep notes beside Files and Changes."],
    ["shortcuts", "Notes shortcuts", "Use ⌘⇧N to toggle Notes and ⌘⌥N to create a note."],
    ["awake", "Keep awake", "Show sleep controls in the status bar."],
    ["toasts", "Top-right notifications", "Move Herdr notifications to the top right."],
  ]],
  ["Coding agents", [
    ["codex_usage", "Codex usage", "Show Codex plan limits in the status bar.", true],
    ["claude_usage", "Claude usage", "Show Claude Code plan limits using your signed-in account."],
    ["hybrid", "Hybrid handoffs", "Install handoff skills and templates for detected coding agents.", true],
    ["tab_titles", "Claude tab titles", "Let Claude Code hooks rename the active tab."],
    ["relight", "Reopen agents", "Remember agent tabs so herdr-kit relight can resume them after a restart.", true],
  ]],
  ["Integrations", [
    ["apple_suggestions", "Apple Intelligence suggestions", "Requires Apple Intelligence and a compatible macOS SDK."],
    ["bridge", "Legacy protocol bridge", "Run the local adapter for protocol 22 clients."],
  ]],
];

const REQUIREMENTS = {
  codex_usage: ["codex"],
  claude_usage: ["jq", "claude"],
  hybrid: ["hc", "jq"],
  tab_titles: ["hc", "jq"],
  relight: ["hc"],
  apple_suggestions: ["swiftc"],
  bridge: ["hc"],
};

const TOOLS = {
  codex: "Codex CLI",
  claude: "Claude Code",
  hc: "Herdr Core (hc)",
  jq: "jq",
  swiftc: "Xcode with Swift (swiftc)",
};

const BUSY = {
  status: "Reading settings…",
  apply: "Applying changes…",
  check: "Checking signed releases…",
  update: "Installing update…",
  rollback: "Restoring previous installation…",
  resume: "Resuming scheduled updates…",
};

const CONFIRM = {
  update: ["Install update?", "Herdr Kit will replace its managed files with the verified release. Herdr may reload affected mods.", "Install update"],
  rollback: ["Restore previous installation?", "Herdr Kit will restore its previous managed files and pause scheduled updates.", "Roll back"],
  resume: ["Resume scheduled updates?", "New signed releases can install automatically when scheduled updates are enabled.", "Resume updates"],
  discard: ["Discard pending changes?", "Your edits will be lost when you close Kit Settings.", "Discard and close"],
};

async function request(action, changes = {}) {
  const result = await exec(home() + "/.local/bin/herdr-kit", ["panel", action, JSON.stringify(changes)], { timeout: 120000 });
  if (result.code !== 0) throw Error(result.stderr.trim() || `Herdr Kit exited with status ${result.code}.`);
  const status = JSON.parse(result.stdout);
  if (typeof status?.version !== "string" || !status.config || !status.enabled) {
    throw Error("Herdr Kit returned invalid settings.");
  }
  return status;
}

function button(t, id, label, action, { disabled = false, primary = false, selected = false, accessible = label } = {}) {
  const bg = primary ? t.accent : selected ? t.selected : t.raised;
  return Button.new(id).disabled(disabled).tab_stop(!disabled).selected(selected)
    .accessibility_label(accessible).flex().flex_none().h(30).px(11).items_center().justify_center()
    .rounded(6).border(1).border_color(primary ? t.accent : t.border).bg(bg)
    .text_color(primary ? t.accent_foreground : t.foreground).font_medium()
    .when(disabled, el => el.opacity(0.55))
    .when(!disabled, el => el.cursor_pointer().hover(s => s.opacity(0.86)).focus(s => s.border_color(t.foreground)))
    .on_click((_event, cx) => { action(cx); cx.notify(); }).child(label);
}

export default class KitSettings extends View {
  init(_props, cx) {
    this.launcher = !props()?.overlay;
    if (this.launcher) return;
    this.handle = cx.focus_handle();
    this.page = "features";
    this.status = null;
    this.tools = null;
    this.changes = {};
    this.pending = null;
    this.confirm = null;
    this.error = "";
    if (checking()) return;
    this.handle.focus();
    this.run("status", cx);
  }

  run(action, cx) {
    if (this.pending || (action === "apply" && this.hasBlockedChanges())) return;
    this.pending = action;
    this.confirm = null;
    this.error = "";
    const changes = action === "apply" ? this.changes : {};
    cx.spawn(async (cx) => {
      try {
        this.status = await request(action, changes);
        if (action === "apply") this.changes = {};
        for (const key of Object.keys(this.changes)) {
          if (this.changes[key] === this.status.config[key]) delete this.changes[key];
        }
        this.tools = Array.isArray(this.status.tools) ? new Set(this.status.tools) : null;
      } catch (error) {
        this.error = (error.message || String(error)).trim().slice(0, 360);
      } finally {
        this.pending = null;
        cx.notify();
      }
    });
  }

  change(key, value, cx) {
    if (this.pending) return;
    if (value === this.status.config[key]) delete this.changes[key];
    else this.changes[key] = value;
    cx.notify();
  }

  value(key) {
    return this.changes[key] ?? this.status.config[key];
  }

  missing(key) {
    return this.tools ? (REQUIREMENTS[key] ?? []).filter(tool => !this.tools.has(tool)) : [];
  }

  blocked(key) {
    if (this.value(key) !== true) return false;
    if (key === "apple_suggestions" && !this.value("notes")) return this.changes[key] === true;
    return this.missing(key).length > 0;
  }

  hasBlockedChanges() {
    return Object.keys(REQUIREMENTS).some(key => this.blocked(key));
  }

  ask(action) {
    this.confirm = action;
    this.handle.focus();
  }

  dismiss(cx) {
    if (this.pending) return;
    if (this.confirm) {
      this.confirm = null;
      this.handle.focus();
    }
    else if (Object.keys(this.changes).length) this.ask("discard");
    else closeOverlay(props()?.overlay);
    cx.notify();
  }

  setting(t, [key, name, detail, auto]) {
    const changed = Object.prototype.hasOwnProperty.call(this.changes, key);
    const value = this.value(key);
    const disabled = Boolean(this.pending || this.status.development) ||
      (key === "updates" && !this.status.trusted && !this.status.config.updates);
    const label = div().font_semibold().child(name);
    const control = auto
      ? h_flex().gap(4).children([["Auto", "auto"], ["On", true], ["Off", false]].map(([label, option]) =>
        button(t, `${key}-${label}`, label, cx => this.change(key, option, cx), {
          disabled, selected: value === option, accessible: `${name}, ${label}`,
        })))
      : Switch.new(key).checked(value === true).disabled(disabled).tab_stop(!disabled)
        .accessibility_label(name).flex().flex_none().items_center().gap(7).px(7).h(30)
        .rounded(6).border(1).border_color(t.border).focus(s => s.border_color(t.accent))
        .when(disabled, el => el.opacity(0.55)).when(!disabled, el => el.cursor_pointer().hover(s => s.bg(t.hover)))
        .on_change((next, cx) => this.change(key, next, cx))
        .child(div().text_color(t.muted).child(value ? "On" : "Off"))
        .child(h_flex().w(27).h(15).flex_none().p(2).items_center().rounded(8)
          .bg(value ? t.accent : t.border).when(value, el => el.justify_end())
          .child(div().size(11).rounded(6).bg(value ? t.accent_foreground : t.muted)));
    const missing = this.missing(key);
    const notesOff = key === "apple_suggestions" && !this.value("notes");
    const blocked = this.blocked(key);
    let requirement = "";
    if (notesOff) {
      requirement = blocked ? "Turn on Notes or switch suggestions off." : "Turn on Notes to use suggestions.";
    } else if (missing.length) {
      const install = `Install ${missing.map(tool => TOOLS[tool]).join(" and ")}, then reload status.`;
      requirement = blocked ? `${install} Or choose ${auto ? "Auto or Off" : "Off"}.` : install;
    } else if (key === "hybrid" && this.tools && !this.tools.has("codex") && !this.tools.has("claude")) {
      requirement = "Install Codex CLI or Claude Code for handoff templates.";
    }
    let detailText = detail;
    if (auto && value === "auto") {
      const enabled = this.status.enabled[key];
      detailText += ` Currently ${enabled ? "on" : "off"}.`;
      if (this.tools && enabled === Boolean(missing.length)) {
        detailText += ` Auto will turn ${enabled ? "off" : "on"} when applied.`;
      }
    }
    return h_flex().gap(12).items_center().justify_between().px(12).py(9).flex_none()
      .border_t(1).border_color(t.border).when(changed, el => el.bg(t.hover))
      .child(v_flex().flex_1().min_w(0).gap(2).child(label)
        .child(div().text_size(12).text_color(t.muted).child(detailText))
        .when(Boolean(requirement), el => el.child(div().text_size(12)
          .text_color(blocked ? t.blocked : t.working).child(requirement))))
      .child(control);
  }

  group(t, title, rows) {
    return v_flex().flex_none().rounded(8).border(1).border_color(t.border).bg(t.background)
      .child(div().px(12).py(8).text_size(12).font_semibold().text_color(t.muted).child(title))
      .children(rows);
  }

  updates(t, dirty) {
    const { available, paused, rollback, trusted } = this.status;
    const busy = Boolean(this.pending || this.status.development);
    return [
      this.group(t, "Signed releases", [
        v_flex().px(12).py(10).gap(7).border_t(1).border_color(t.border)
          .child(div().font_semibold().child(available ? `Version ${available} is available` : `Installed version ${this.status.version}`))
          .child(div().text_size(12).text_color(t.muted).child(trusted
            ? "Check your trusted update source for a newer signed release."
            : "Set up a trusted source with the release installer or herdr-kit trust."))
          .child(h_flex().gap(8).flex_wrap()
            .child(button(t, "check", "Check for updates", cx => this.run("check", cx), { disabled: busy || !trusted }))
            .child(button(t, "update", "Install update", () => this.ask("update"), {
              primary: Boolean(available), disabled: busy || dirty || !trusted || !available,
            }))),
      ]),
      this.group(t, "Scheduled updates", [
        this.setting(t, ["updates", "Automatic updates", "Check daily and install new signed releases."]),
        ...(paused ? [
          h_flex().px(12).py(9).gap(12).items_center().border_t(1).border_color(t.border)
            .child(div().flex_1().min_w(0).text_color(t.working).child("Scheduled updates are paused."))
            .child(button(t, "resume", "Resume updates", () => this.ask("resume"), { disabled: busy || dirty })),
        ] : []),
      ]),
      this.group(t, "Recovery", [
        h_flex().px(12).py(9).gap(12).items_center().border_t(1).border_color(t.border)
          .child(div().flex_1().min_w(0).text_color(t.muted)
            .child(rollback ? "Restore the previous managed installation." : "No previous installation is available."))
          .child(button(t, "rollback", "Roll back", () => this.ask("rollback"), { disabled: busy || dirty || !rollback })),
      ]),
    ];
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
    const busy = Boolean(this.pending);
    const count = Object.keys(this.changes).length;
    const blocked = count > 0 && this.hasBlockedChanges();
    const root = v_flex().id("kit-settings").role("dialog").accessibility_label("Herdr Kit Settings")
      .track_focus(this.handle).on_key_down((e, cx) => {
        if (e.key === "escape") {
          this.dismiss(cx);
          cx.stop_propagation();
        }
      }).size_full().min_h(0).bg(t.popover).text_color(t.foreground).text_size(13);
    const header = h_flex().flex_none().px(18).py(13).gap(10).items_center().border_b(1).border_color(t.border)
      .child(h_flex().size(36).flex_none().items_center().justify_center().rounded(8).bg(t.raised)
        .child(svg("mods/kit-settings/mark.svg").size(19).text_color(t.accent)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().font_semibold().text_size(17).child("Herdr Kit Settings"))
        .child(div().text_size(11).text_color(t.muted).child(this.status ? `${this.status.development ? "Development · Base" : "Installed ·"} ${this.status.version}` : "Local installation")))
      .when(!this.confirm, el => el.child(button(t, "kit-close", "Close", cx => this.dismiss(cx), { disabled: busy })));
    root.child(header);
    if (this.confirm) {
      const action = this.confirm;
      const [title, detail, label] = CONFIRM[action];
      return root.child(v_flex().flex_1().p(18).gap(10)
        .child(div().font_semibold().text_size(16).child(title))
        .child(div().text_color(t.muted).child(detail))
        .child(h_flex().gap(8).justify_end().pt(6)
          .child(button(t, "cancel", "Cancel", cx => this.dismiss(cx)))
          .child(button(t, "confirm", label, cx => {
            if (action === "discard") closeOverlay(props()?.overlay);
            else this.run(action, cx);
          }, { primary: true }))));
    }

    const message = BUSY[this.pending] || this.error || (this.status?.development
      ? "Live reload active. Run herdr-kit dev stop before applying settings or updates." : this.status?.message);
    const body = v_flex().id("kit-content").flex_1().min_h(0).overflow_y_scrollbar().px(18).py(12).gap(10);
    if (this.status) {
      const pages = [["features", "Features"], ["updates", "Updates"]];
      root.child(h_flex().px(18).pt(10).gap(6).flex_none().children(pages.map(([page, label]) =>
        button(t, `page-${page}`, label, () => { this.page = page; }, { selected: this.page === page }))));
      if (this.page === "features") {
        if (!this.tools && !busy) body.child(div().role("status").text_size(12).text_color(t.working)
          .child("Could not check optional tools. Reload status to retry."));
        body.children(FEATURES.map(([title, rows]) =>
          this.group(t, title, rows.map(row => this.setting(t, row)))));
      } else {
        body.children(this.updates(t, count > 0));
      }
    } else if (this.error) {
      body.child(div().text_color(t.muted).child("Reload to retry reading your local installation."));
    }
    if (message) {
      root.child(div().role("status").px(18).pt(8).flex_none().text_size(12)
        .text_color(this.error && !busy ? t.blocked : t.muted)
        .child(this.error && !busy ? `Error: ${message}` : message));
    }
    return root.child(body)
      .child(h_flex().flex_none().px(18).py(11).gap(8).items_center().border_t(1).border_color(t.border)
        .child(div().flex_1().min_w(0).text_size(12).text_color(blocked ? t.blocked : count ? t.accent : t.muted)
          .child(blocked ? "Resolve requirements in Features" : count ? `${count} pending ${count === 1 ? "change" : "changes"}`
            : this.status ? "All changes applied" : ""))
        .child(button(t, "reload", "Reload status", cx => this.run("status", cx), { disabled: busy }))
        .child(button(t, "apply", "Apply changes", cx => this.run("apply", cx), { primary: true, disabled: busy || !count || blocked || this.status?.development })));
  }
}
