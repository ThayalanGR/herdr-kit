import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createContext, SourceTextModule, SyntheticModule } from "node:vm";

function builder(kind, id) {
  const node = { kind, id, children: [], style: {} };
  const chain = new Proxy({}, {
    get(_, name) {
      if (name === "node") return node;
      if (name === "children") return values => { node.children.push(...values); return chain; };
      if (name === "child") return value => { node.children.push(value); return chain; };
      if (name === "when") return (condition, apply) => condition ? apply(chain) : chain;
      return (...args) => {
        if (name === "id") node.id = args[0];
        else node.style[name] = args.length ? args[0] : true;
        return chain;
      };
    },
  });
  return chain;
}

function descendants(tree) {
  if (!tree?.node) return [];
  return [tree.node, ...tree.node.children.flatMap(descendants)];
}

const lookup = (tree, id) => descendants(tree).find(node => typeof node.id === "string" && (node.id === id || node.id.startsWith(id + "-")));
const strings = tree => descendants(tree).flatMap(node => node.children.filter(child => typeof child === "string"));

async function harness(mod) {
  const data = new Map(), storage = new Map(), calls = [], overlays = [];
  const host = { zoom: 1, visible: true, props: {}, size: { width: 900, height: 700 }, response: {}, writes: 0 };
  const context = createContext({
    window: { viewport_size: () => host.size, mouse_position: () => host.pointer ?? { x:0, y:0 } },
    sessionStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
  });
  const base = {
    Button: { new: id => builder("button", id) }, Switch: { new: id => builder("switch", id) }, Checkbox: { new: id => builder("checkbox", id) },
    h_flex: () => builder("row"), v_flex: () => builder("column"),
  };
  const imports = {
    "gpui-kit": { View: class {}, div: () => builder("div"), svg: () => builder("svg"), image: () => builder("image") },
    "gpui-base": base,
    herdr: {
      theme: () => ({}), settings: () => ({ zoom: host.zoom }), window: () => ({ visible: host.visible }),
      props: () => host.props, checking: () => false, notify() {}, home: () => "/home", run() {},
      shared: key => data.get(key), setShared: (key, value) => { host.writes++; data.set(key, value); },
      openOverlay: overlay => overlays.push(overlay), closeOverlay: id => overlays.push(id),
      nextCommand: () => new Promise(() => {}),
      exec: (_exe, args) => {
        calls.push(args);
        return host.exec ? host.exec(args) : Promise.resolve({ code: 0, stdout: JSON.stringify(host.response) });
      },
    },
  };

  function source(name) {
    const path = new URL(`../mods/${name}/main.js`, import.meta.url);
    return new SourceTextModule(readFileSync(path, "utf8"), { context });
  }
  const module = source(mod);
  await module.link(name => {
    if (name === "./popup.js" || name === "./history.js" || name === "./resets.js")
      return new SourceTextModule(readFileSync(new URL("../mods/usage-bar/" + name, import.meta.url), "utf8"), { context });
    if (name.startsWith("./")) return source(name.slice(2, -3));
    const exports = imports[name];
    assert.ok(exports, name);
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
    }, { context });
  });
  await module.evaluate();

  return { host, data, calls, overlays, create(overlay) {
    const timers = new Map();
    let changes = 0, focused = false;
    const cx = {
      timer: { every(ms, fn) { const callbacks = timers.get(ms) ?? []; callbacks.push(fn); timers.set(ms, callbacks); } },
      notify() { changes++; }, stop_propagation() {},
      spawn(fn) { return fn(cx); },
      focus_handle() { return { focus() { focused = true; } }; },
    };
    host.props = overlay ? { overlay } : {};
    const view = new module.namespace.default();
    view.init({}, cx);
    return { view, cx, timers, changes: () => changes, focused: () => focused };
  } };
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const plan = {
  limits: Array.from({ length: 12 }, (_, index) => ({
    kind: index ? "weekly_all" : "session", group: index ? "weekly" : "session",
    label: `Window ${index} ${"wide label ".repeat(8)}`, pct: 45 + index, reset: Date.now() / 1000 + 86400,
  })),
  credits: { enabled: true, currency: "USD", used: 20, limit: 50, pct: 40 },
  fetched: Date.now() / 1000,
};

for (const name of ["claude-limits", "codex-limits"]) {
  test(`${name} keeps long content scrollable and popup controls keyboard accessible`, async () => {
    const env = await harness(name);
    env.data.set(name, plan);
    const panel = env.create("popup-1");
    const tree = panel.view.render();
    const body = lookup(tree, name + "-body");
    assert.equal(body?.style.overflow_y_scrollbar, true);
    assert.equal(body.style.min_h, 0);
    assert.equal(descendants(tree).filter(node => node.style.w === "100%").length, 13);
    assert.equal(strings(tree).filter(value => value.startsWith("Window ")).length, 12);
    assert.equal(panel.focused(), true);
    assert.equal(tree.node.style.role, "dialog");
    const close = lookup(tree, name + "-close");
    assert.equal(close.kind, "button");
    assert.equal(close.style.tab_stop, true);
    close.style.on_click();
    assert.deepEqual(env.overlays, ["popup-1"]);
  });

  test(`${name} coalesces refresh from footer and popup`, async () => {
    const env = await harness(name);
    env.host.response = plan;
    const footer = env.create();
    footer.view.footerWidth = 200;
    const popup = env.create("popup-1");
    const control = lookup(popup.view.render(), name + "-refresh-btn");
    lookup(footer.view.render(), name + "-refresh").style.on_click({}, footer.cx);
    control.style.on_click({}, popup.cx);
    assert.equal(env.calls.length, 1);
    await flush();
    assert.equal(env.host.writes, 1);
    control.style.on_click({}, popup.cx);
    assert.equal(env.calls.length, 2);
    if (name === "codex-limits") assert.match(env.calls[1][1], / --refresh$/);
    await flush();
    assert.equal(env.host.writes, 1);
  });
}

test("combined usage footer fits icon controls and opens a bounded popup at high zoom", async () => {
  const env = await harness("usage-bar");
  env.host.response = plan;
  env.host.zoom = 2;
  env.host.size = { width: 420, height: 300 };
  const footer = env.create();
  await flush();
  for (const width of [0, 16, 28, 48, 54, 92, 200, 480]) {
    footer.view.width = width * 2;
    const tree = footer.view.render(), [claude, codex] = tree.node.children;
    assert.equal(claude.node.style.max_w + codex.node.style.max_w + tree.node.style.gap, width);
    if (width === 48) {
      assert.equal(lookup(tree, "claude-limits-icon").style.tab_stop, true);
      assert.equal(lookup(tree, "codex-limits-icon").style.tab_stop, true);
      lookup(tree, "codex-limits-icon").style.on_click();
      const spec = env.overlays.at(-1);
      assert.ok(spec.at.x >= 0 && spec.at.x + spec.width * 2 <= 420);
      assert.ok(spec.at.y >= 0 && spec.at.y + spec.height * 2 <= 300);
    }
  }
  footer.view.width = 200 * 2;
  let tree = footer.view.render();
  const full = lookup(tree, "claude-limits-full");
  full.style.on_size_change({ width: 260 }, footer.cx);
  tree = footer.view.render();
  assert.equal(lookup(tree, "claude-limits-full"), undefined);
  footer.view.width = 480 * 2;
  assert.ok(lookup(footer.view.render(), "claude-limits-full"));
});

test("Keep Awake shows both active states in narrow space and shares the footer poll", async () => {
  const env = await harness("keep-awake");
  env.host.response = { caffeinate: { on: true, until: null }, lid: { on: true } };
  const footer = env.create();
  await flush();
  footer.view.footerWidth = 64;
  const tree = footer.view.render();
  const trigger = lookup(tree, "keep-awake");
  assert.equal(trigger.kind, "button");
  assert.match(trigger.style.accessibility_label, /Lid-closed mode: ON/);
  assert.equal(strings(tree).length, 0);
  env.host.pointer = { x:410, y:685 };
  trigger.style.on_click();
  const popup = env.overlays.at(-1);
  assert.equal(popup.at.x + popup.width / 2, 410);
  assert.ok(popup.at.y + popup.height <= 700 - 32);
  const panel = env.create("popup-2");
  assert.equal(panel.timers.has(30000), false);
  assert.equal(env.calls.length, 1);
  const lid = lookup(panel.view.render(), "ka-lid");
  assert.equal(lid.kind, "switch");
  assert.equal(lid.style.checked, true);
  const [poll] = footer.timers.get(30000);
  env.host.visible = false;
  poll(footer.cx);
  assert.equal(env.calls.length, 1);
  env.host.visible = true;
  poll(footer.cx);
  poll(footer.cx);
  await flush();
  assert.equal(env.calls.length, 2);
  assert.equal(env.host.writes, 1);
  lid.style.on_change(false, panel.cx);
  assert.equal(lookup(panel.view.render(), "ka-lid").style.disabled, true);
  await flush();
  assert.deepEqual(Array.from(env.calls[2].slice(-2)), ["lid", "off"]);
  assert.equal(env.data.get("keep-awake.pending"), null);
});

test("local daily history retains fresh account snapshots and detects only observed early changes", async () => {
  const script = new SourceTextModule(readFileSync(new URL("../mods/usage-bar/history.js", import.meta.url), "utf8"));
  await script.link(name => {
    const names = name === "gpui-kit" ? ["div"] : ["Button", "h_flex", "v_flex"];
    return new SyntheticModule(names, () => {});
  });
  await script.evaluate();
  const { withHistory } = script.namespace;
  const base = new Date(2026,11,20,12).getTime()/1000, day = 86400;
  const check = (prev, fetched, w, wr, extra = {}) =>
    withHistory(prev, { fetched, w, wr, ...extra }, fetched);
  const old = check(null,base,80,base+2*day,{credits:{balance:55}});
  assert.equal(old.history.length,1);
  assert.equal(old.history[0].credits,undefined);
  const next = check(old,base+300,0,base+7*day);
  assert.equal(next.history.length,1);
  assert.equal(next.history[0].early.before,80);
  assert.equal(check(next,base+600,2,base+7*day).history[0].early.after,0);
  for (const change of [{error:"offline"},{stale:"cached"}])
    assert.deepEqual(check(old,base+300,0,base+7*day,change).history,old.history);
  assert.deepEqual(withHistory(old,{fetched:base+300,w:1},base+900).history,old.history);
  assert.equal(check(old,base+300,0,base+2*day+1).history[0].early,undefined);
  assert.equal(check(old,base+3*day,0,base+10*day).history[0].early,undefined);
  assert.equal(check(old,base+300,95,base+7*day).history[0].early,undefined);
  let data = old;
  for (let i=1;i<=31;i++) data = check(data,base+i*day,30,null);
  assert.equal(data.history.length,30);
  assert.equal(data.history[29].at,base+2*day);
});

for (const name of ["claude-limits","codex-limits"]) {
  test(name + " shows account-wide history only on the Mac that observed it", async () => {
    const mac = await harness(name), other = await harness(name);
    const now = Math.floor(Date.now()/1000);
    mac.host.response = {fetched:now-90,w:80,wr:now+172800};
    other.host.response = {fetched:now,w:0,wr:now+604800};
    mac.create();
    other.create();
    await flush();
    const popup = mac.create("detail");
    mac.host.response = other.host.response;
    lookup(popup.view.render(),name+"-refresh-btn").style.on_click({},popup.cx);
    await flush();
    const card = popup.view.render();
    assert.ok(strings(card).some(s => s.includes("Possible early weekly reset")));
    assert.equal(other.data.get(name).history[0].early,undefined);
    lookup(card,name+"-history").style.on_click({},popup.cx);
    assert.ok(strings(popup.view.render()).some(s => s.includes("7d 100%")));
    assert.equal(mac.calls.length,2);
  });
}

for (const [name, url] of [
  ["claude-limits", "https://claude.ai/settings/usage"],
  ["codex-limits", "https://chatgpt.com/codex/settings/usage"],
]) {
  test(name + " opens only the official usage page, even offline", async () => {
    const env = await harness(name);
    env.data.set(name, {error:"offline", resets:{count:3,url:"https://example.invalid"}});
    const panel = env.create("usage");
    const card = panel.view.render();
    assert.ok(strings(card).includes("Check availability"));
    if (name === "claude-limits") assert.ok(strings(card).some(s => s.includes("Fable")));
    const button = lookup(card, name+"-reset-link");
    assert.equal(button.style.tab_stop,true);
    const opened = [];
    button.style.on_click({}, { open_url: link => opened.push(link) });
    assert.deepEqual(opened,[url]);
    assert.equal(env.calls.length,0);
  });
}

test("claude-limits never shows a reset count, even with fresh data", async () => {
  const env = await harness("claude-limits");
  env.data.set("claude-limits", {...plan, fetched:Math.floor(Date.now()/1000), resets:{count:2}});
  const text = strings(env.create("usage").view.render());
  assert.ok(text.includes("Check availability"));
  assert.ok(!text.some(s => s.includes("banked")));
});

test("banked resets are distinct from balances and scheduled resets", async () => {
  const env = await harness("codex-limits");
  const now = Math.floor(Date.now()/1000);
  env.data.set("codex-limits",plan);
  const panel = env.create("usage");
  const display = data => {
    env.data.set("codex-limits", {...plan,fetched:now,...data});
    return strings(panel.view.render());
  };
  assert.ok(display({}).includes("Check availability"));
  assert.ok(display({resets:{count:0}}).includes("None banked"));
  const resets = {count:2,expires:now+86400};
  assert.ok(display({resets}).includes("2 banked"));
  assert.ok(display({resets}).some(s => s.startsWith("Next expiry")));
  assert.ok(display({resets,stale:"cached"}).includes("Check availability"));
  assert.ok(display({resets,fetched:now-301}).includes("Check availability"));
  assert.ok(display({resets:{count:1,expires:now-1}}).includes("Check availability"));
});

const kit = (change = {}) => ({
  version: "0.7.1", development: false, trusted: true, available: null, paused: false, rollback: true, message: "Settings saved",
  tools: ["codex", "claude", "hc", "jq", "swiftc"],
  config: { notes: true, awake: false, relight: "auto", updates: true },
  defaults: { notes: true, awake: true, relight: "auto", updates: false },
  enabled: { notes: true, shortcuts: true, awake: false, toasts: true, relight: true, codex_usage: true, updates: true },
  ...change,
});

// Opens Kit Settings with each request held until the test answers it.
async function settingsPanel(status = kit()) {
  const env = await harness("kit-settings");
  const requests = [];
  env.host.exec = args => new Promise(resolve => requests.push({
    action: args[1], changes: JSON.parse(args[2]),
    async reply(value) { resolve({ code: 0, stdout: JSON.stringify(value) }); await flush(); },
    async fail(stderr) { resolve({ code: 1, stdout: "", stderr }); await flush(); },
  }));
  const { view, cx } = env.create("settings");
  if (status) await requests[0].reply(status);
  return {
    env, requests, view,
    node: id => descendants(view.render()).find(node => node.id === id),
    text: () => strings(view.render()),
    footer: () => strings({ node: descendants(view.render()).find(node => node.id === "kit-progress") }).join(" "),
    flip(key, on) { this.node(key).style.on_change(on, cx); },
    click(id) { this.node(id).style.on_click({}, cx); },
    escape() { view.render().node.style.on_key_down({ key: "escape" }, cx); },
  };
}

test("kit-settings switches move at once, save themselves and confirm", async () => {
  const panel = await settingsPanel();
  assert.equal(panel.node("awake").style.checked, false);
  panel.flip("awake", true);
  assert.equal(panel.node("awake").style.checked, true);
  assert.deepEqual([panel.requests[1].action, panel.requests[1].changes], ["apply", { awake: true }]);
  assert.match(panel.footer(), /Turning on Keep awake/);
  assert.equal(panel.node("toasts").style.disabled, false, "other switches stay usable while saving");
  await panel.requests[1].reply(kit({ enabled: { ...kit().enabled, awake: true } }));
  assert.match(panel.footer(), /Keep awake turned on/);
  assert.equal(panel.requests.length, 2);
});

test("kit-settings sends switches moved during a save together afterwards", async () => {
  const panel = await settingsPanel();
  panel.flip("awake", true);
  panel.flip("toasts", false);
  panel.flip("notes", false);
  panel.flip("notes", true);
  assert.equal(panel.requests.length, 2);
  await panel.requests[1].reply(kit({ enabled: { ...kit().enabled, awake: true } }));
  assert.deepEqual(panel.requests[2].changes, { toasts: false });
  assert.equal(panel.node("awake").style.checked, true);
});

test("kit-settings can undo the switch that is being saved", async () => {
  const panel = await settingsPanel();
  panel.flip("awake", true);
  panel.flip("awake", false);
  assert.equal(panel.node("awake").style.checked, false);
  await panel.requests[1].reply(kit({ enabled: { ...kit().enabled, awake: true } }));
  assert.deepEqual(panel.requests[2].changes, { awake: false });
});

test("kit-settings returns a switch and explains when saving fails", async () => {
  const panel = await settingsPanel();
  panel.flip("awake", true);
  await panel.requests[1].fail("herdr-kit: relight needs hc, jq\n");
  assert.equal(panel.node("awake").style.checked, false);
  assert.match(panel.footer(), /Keep awake could not be changed.*Reopen agents needs Herdr Core \(hc\) and jq/);
  panel.flip("awake", true);
  assert.equal(panel.requests.length, 3);
  panel.flip("toasts", false);
  await panel.requests[2].fail("herdr-kit: Existing or locally changed files. Review before proceeding.\n/home/x/main.js");
  assert.match(panel.footer(), /Keep awake and Top-right notifications.*edited outside Herdr Kit:\n~\/x\/main.js/);
  assert.equal(panel.node("toasts").style.checked, true, "a waiting switch must not stay busy");
  assert.equal(panel.requests.length, 3);
});

test("kit-settings keeps tool-following settings on auto", async () => {
  const panel = await settingsPanel(kit({ enabled: { ...kit().enabled, relight: false } }));
  panel.flip("relight", true);
  assert.deepEqual(panel.requests[1].changes, { relight: "auto" });
  await panel.requests[1].reply(kit());
  panel.flip("relight", false);
  assert.deepEqual(panel.requests[2].changes, { relight: false });
});

test("kit-settings explains switches that cannot be used and lets active ones be turned off", async () => {
  const panel = await settingsPanel(kit({
    tools: ["hc"], enabled: { ...kit().enabled, notes: false, shortcuts: true, claude_usage: true, codex_usage: false },
  }));
  assert.equal(panel.node("shortcuts").style.disabled, true);
  assert.equal(panel.node("shortcuts").style.checked, false);
  assert.ok(panel.text().includes("Turn on Notes to use this."));
  assert.equal(panel.node("codex_usage").style.disabled, true);
  assert.ok(panel.text().includes("Needs Codex CLI."));
  assert.equal(panel.node("claude_usage").style.disabled, false);
  assert.ok(panel.text().includes("Not working: needs jq and Claude Code."));
  panel.click("recheck");
  assert.equal(panel.requests[1].action, "status");
});

test("kit-settings finishes saving before it closes, but stays open on an error", async () => {
  const saved = await settingsPanel();
  saved.flip("awake", true);
  saved.escape();
  assert.deepEqual(saved.env.overlays, []);
  assert.match(saved.footer(), /closes when it is done/);
  await saved.requests[1].reply(kit());
  assert.deepEqual(saved.env.overlays, ["settings"]);
  const failed = await settingsPanel();
  failed.flip("awake", true);
  failed.click("kit-close");
  await failed.requests[1].fail("disk full");
  assert.deepEqual(failed.env.overlays, []);
  assert.match(failed.footer(), /disk full/);
  failed.click("kit-close");
  assert.deepEqual(failed.env.overlays, ["settings"]);
});

test("kit-settings asks before restoring and offers a retry when it cannot load", async () => {
  const panel = await settingsPanel();
  panel.click("page-updates");
  assert.equal(panel.node("page-updates").style.selected, true);
  panel.click("rollback");
  assert.equal(panel.requests.length, 1);
  panel.escape();
  assert.equal(panel.node("confirm"), undefined);
  panel.click("rollback");
  panel.click("confirm");
  assert.equal(panel.requests[1].action, "rollback");
  const broken = await settingsPanel(null);
  await broken.requests[0].fail("no such file");
  assert.match(broken.footer(), /no such file/);
  broken.click("retry");
  assert.equal(broken.requests.length, 2);
});

test("kit-settings never locks itself when tools disappear", async () => {
  const on = { claude_usage: true, tab_titles: true, apple_suggestions: true };
  const panel = await settingsPanel(kit({
    tools: ["codex"], config: { ...kit().config, ...on, notes: false }, enabled: { ...kit().enabled, ...on, notes: false },
  }));
  assert.equal(panel.node("shortcuts").style.disabled, true);
  assert.deepEqual([panel.node("apple_suggestions").style.disabled, panel.node("apple_suggestions").style.checked], [false, true]);
  panel.flip("claude_usage", false);
  assert.deepEqual(panel.requests[1].changes, { claude_usage: false, tab_titles: false, apple_suggestions: false });
});

test("kit-settings keeps offering an update after a setting is saved", async () => {
  const panel = await settingsPanel(kit({ available: "0.8.0" }));
  panel.flip("awake", true);
  await panel.requests[1].reply(kit());
  panel.click("page-updates");
  assert.ok(panel.text().includes("Version 0.8.0 is available"));
  panel.click("update");
  await panel.requests[2].reply(kit({ version: "0.8.0" }));
  assert.ok(panel.text().includes("Version 0.8.0"));
  assert.ok(!panel.text().some(text => text.includes("is available")));
});

test("kit-settings switches announce themselves and show keyboard focus", async () => {
  const panel = await settingsPanel();
  const { style } = panel.node("notes");
  assert.deepEqual([style.role, style.accessibility_label, style.tab_stop], ["switch", "Notes", true]);
  assert.equal(typeof style.focus, "function");
});

test("kit-settings names what a reset changes, asks first and leaves updates alone", async () => {
  const panel = await settingsPanel(kit({
    config: { notes: true, awake: false, relight: false, claude_usage: true, hybrid: true, updates: true, models: { a: "b" } },
    defaults: { notes: true, awake: true, relight: "auto", claude_usage: false, hybrid: "auto", updates: false, models: {} },
    enabled: { ...kit().enabled, awake: false, relight: false, claude_usage: true, hybrid: true },
  }));
  panel.click("reset");
  assert.equal(panel.requests.length, 1);
  assert.ok(panel.text().includes(
    "Turns on Keep awake and Reopen agents. Turns off Claude usage. Your notes and update settings stay as they are."));
  panel.escape();
  assert.equal(panel.node("confirm"), undefined);
  assert.deepEqual(panel.env.overlays, []);
  panel.click("reset");
  panel.click("confirm");
  assert.deepEqual(panel.requests[1].changes, { awake: true, relight: "auto", claude_usage: false, hybrid: "auto" });
  assert.equal(panel.node("claude_usage").style.checked, false);
  const same = { notes: true, awake: true, relight: "auto", claude_usage: false, hybrid: "auto", updates: true, models: {} };
  await panel.requests[1].reply(kit({ config: same, defaults: { ...same, updates: false },
    enabled: { ...kit().enabled, awake: true, claude_usage: false, hybrid: true } }));
  assert.equal(panel.node("reset").style.disabled, true);
  assert.match(panel.footer(), /4 changes saved/);
});

test("kit-settings uses only colors Herdr accepts", async () => {
  const panel = await settingsPanel(kit({ available: "0.8.0", paused: true }));
  for (const page of ["features", "updates"]) {
    panel.click(`page-${page}`);
    for (const { style } of descendants(panel.view.render()))
      for (const name of ["bg", "border_color", "text_color"])
        if (style[name] !== undefined) assert.match(style[name], /^#[0-9a-f]{6}([0-9a-f]{2})?$/i);
  }
});
