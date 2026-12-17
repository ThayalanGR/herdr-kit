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
    Button: { new: id => builder("button", id) }, Switch: { new: id => builder("switch", id) },
    h_flex: () => builder("row"), v_flex: () => builder("column"),
  };
  const imports = {
    "gpui-kit": { View: class {}, div: () => builder("div"), svg: () => builder("svg"), image: () => builder("image") },
    "gpui-base": base,
    herdr: {
      theme: () => ({}), settings: () => ({ zoom: host.zoom }), window: () => ({ visible: host.visible }),
      props: () => host.props, checking: () => false, notify() {},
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
    if (name === "./popup.js")
      return new SourceTextModule(readFileSync(new URL("../mods/usage-bar/popup.js", import.meta.url), "utf8"), { context });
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
