import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, Button, Input, InputState, ScrollHandle, Popover, Popup } from "gpui-base";
import { exec, readTextFile, writeTextFile, home, theme, run, checking, nextCommand, focused, spaces, terminals, terminalRows, layout } from "herdr";
import Editor from "./editor.js";

const APPLE_SUGGESTIONS = true;
const icon = name => svg(name === "trash" ? "mods/notes/trash.svg" : `mods/workspace-chrome/${name}.svg`).size(14).flex_none();
const title = n => n.title.trim() || "Untitled";
const fileLabel = n => n.filename || title(n).replace(/[/\\:\x00-\x1f]/g,"-").replace(/\.md$/i,"") || "Untitled";
const read = (key, fallback) => JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
const store = (key, value) => localStorage.setItem(key, JSON.stringify(value));
const cleanPath = raw => (raw || "").split("/").map(s => s.trim()).filter(Boolean).join("/");
const parentOf = path => path.split("/").slice(0,-1).join("/");
const under = (path,root) => path === root || path.startsWith(root+"/");
const folderKey = raw => cleanPath(raw).toLowerCase();
const tagsOf = n => [...new Set((n.tags || "").split(",").map(s => s.trim().replace(/^#+/,"")).filter(Boolean))];
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
const find = (node, id) => node?.id === id ? node : node?.children?.map(n => find(n,id)).find(Boolean);

async function request(action, payload, options) {
  const command = home() + "/.local/bin/herdr-notes";
  const call = async (args, options) => {
    const result = await exec(command, args, options);
    if (result.code !== 0) throw Error(result.stderr.trim().slice(-160) || "Notes storage unavailable");
    const value = JSON.parse(result.stdout);
    if (!value?.chunks) return value;
    const parts = [];
    try {
      const dir = value.path.slice(0, value.path.lastIndexOf("/"));
      for (let i=0; i<value.chunks; i++) {
        const part = await readTextFile(dir + "/" + i);
        if (part === null) throw Error("Incomplete Notes response");
        parts.push(part);
      }
      return JSON.parse(parts.join(""));
    } finally {
      await exec(command, ["discard", value.path]);
    }
  };
  if (payload === undefined) return call(["--desktop", action], options);
  const json = JSON.stringify(payload);
  const {path} = await call(["stage"]);
  if (typeof path !== "string" || !path) throw Error("Notes staging unavailable");
  try {
    await writeTextFile(path, json, null);
    return await call(["--desktop", action, "--file", path], options);
  } catch (error) {
    await exec(command, ["discard", path]).catch(() => {});
    throw error;
  }
}

function button(id, label, action, symbol, active = false) {
  const t = theme();
  return Button.new("notes-" + id).tab_stop(true).flex().focus(s => s.bg(t.selected).text_color(t.foreground)).flex_none().h(26).px(6).gap(5).rounded(6).items_center()
    .text_size(12).text_color(active ? t.accent : t.muted).cursor_pointer().accessibility_label(label)
    .when(active, el => el.bg(t.hover)).hover(s => s.bg(t.hover).text_color(t.foreground))
    .on_click((_event, cx) => { action(cx); cx.notify(); })
    .when(Boolean(symbol), el => el.tooltip(label).child(icon(symbol)))
    .when(!symbol, el => el.child(label));
}

const captureAddress = key => key.replace(/^menu[a-z0-9]+-/, "");
const copyHint = "Copy the selected text, then click Paste.";

function selectionText(address) {
  const current = focused();
  const target = terminals().find(t => t.address === address);
  const f = target?.selection ? target : current?.terminal === address ? current : null;
  const terminal = address || f?.terminal;
  if (!terminal || !f?.selection) return "";
  const [a,b] = [f.selection.start, f.selection.end].sort((x,y) => x.row-y.row || x.col-y.col);
  let text = "";
  for (let row = a.row; row <= b.row; row += 128) {
    const chunk = terminalRows(terminal, row, Math.min(128, b.row-row+1));
    if (!chunk?.rows.length) throw Error(copyHint);
    chunk.rows.forEach((line, i) => {
      const index = row + i;
      text += line.cells.slice(index === a.row ? a.col : 0, index === b.row ? b.col+1 : undefined)
        .map(cell => cell.text || (cell.wide ? "" : " ")).join("").trimEnd();
      if (!line.wrapped && index < b.row) text += "\n";
    });
  }
  return text;
}

export default class Notes extends View {
  init(_, cx) {
    this.notes = [];
    this.tabs = read("tabs", []);
    this.tabScroll = ScrollHandle.new();
    this.listScroll = ScrollHandle.new();
    this.saveErrors = new Map();
    this.writing = read("writing", {provider:read("assist",true) ? "auto" : "off",
      codex:"gpt-6.2-sol",claude:"haiku",effort:"low",correct:true,session:false});
    this.order = read("order", []);
    this.folderOrder = read("folders", []);
    this.collapsed = read("collapsed", []);
    this.drafts = read("drafts", {});
    this.editors = new Map();
    this.queue = Promise.resolve();
    this.page = "";
    this.filter = "Notes";
    if (checking()) return;
    Editor.bindKeys(cx);
    this.focusHandle = cx.focus_handle();
    this.popupFocus = cx.focus_handle();
    this.search = this.field("", "Search notes, tags or folders", () => { this.confirm = null; this.listScroll.scroll_to_item(0); });
    this.search.on("submit", (_,cx) => {
      const first = this.rows(this.matches(),this.search.value().trim()).find(row => row.note)?.note;
      if (first && !first.trashed) { this.open(first); this.editor.resume(cx); }
    });
    this.load(cx);
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command.startsWith("prepare-menu")) {
          this.prepareCapture(command.slice(8),cx);
          continue;
        }
        if (command.startsWith("capture-")) {
          if (this.ready) this.capture(command.slice(8),cx);
          else this.pendingCommand = command;
        }
        if (command === "focus" && !this.settingsOpen && !this.menuOpen) {
          if (this.page === "browse") this.search.focus();
          else if (!this.page) this.editor?.resume(cx);
        }
        if (command === "settings") {
          if (this.ready) this.showSettings(true);
          else this.pendingCommand = command;
        }
        if (command === "new" || command === "search") {
          run("layout.show",{id:"notes"});
          if (!this.ready) this.pendingCommand = command;
          else if (command === "new") this.create(cx);
          else this.browse();
        }
        cx.notify();
      }
    });
  }

  destination() {
    const f = focused();
    const dest = f?.terminal;
    return dest && (f.agent === dest || terminals().some(t => t.address === dest && t.program?.agent)) ? dest : null;
  }

  send(dest,text,cx) {
    if (!dest || this.destination() !== dest) {
      this.error = "Agent changed. Choose the destination again.";
      return;
    }
    if (!text) return;
    cx.write_to_clipboard(text);
    run("pane.focus",{terminal:dest});
    run("terminal.paste");
  }

  prepareCapture(key,cx) {
    this.pendingCapture = null;
    const address = captureAddress(key);
    if (!address || address === key) return;
    // Keep this menu's selection in memory only. A dismissed menu cannot
    // supply text to a later click, even in the same pane.
    let text;
    try { text = selectionText(address); } catch { return; }
    if (!text) return;
    this.pendingCapture = {key,text,note:this.note?.id};
    cx.timer.after(30000, () => {
      if (this.pendingCapture?.key === key) this.pendingCapture = null;
    });
  }

  capture(key,cx) {
    const pending = this.pendingCapture;
    this.pendingCapture = null;
    this.insertCapture(() => {
      if (pending?.key !== key) return selectionText(captureAddress(key));
      if (pending.note && pending.note !== this.note.id) throw Error("Note changed. Select the text again.");
      return pending.text;
    },cx);
  }

  pasteCapture(cx) {
    this.insertCapture(() => cx.read_from_clipboard(),cx);
  }

  insertCapture(readText,cx) {
    try {
      if (!this.note || !this.editor || this.note.trashed || this.note.archived || this.confirm)
        throw Error("Open an editable note first.");
      const text = readText();
      if (!text) throw Error(copyHint);
      this.error = "";
      this.menuOpen = this.settingsOpen = false;
      this.page = "";
      this.editor.capture(text,cx);
    } catch (e) { this.error = e.message; }
    cx.notify();
  }

  field(value, placeholder, changed) {
    const input = InputState.new({ value: value || "", placeholder });
    input.on("change", (_, cx) => { changed(input.value(), cx); cx.notify(); });
    return input;
  }

  load(cx) {
    this.error = "";
    cx.spawn(async cx => {
      try {
        this.notes = await request("list");
        const recovered = {};
        for (const draft of Object.values(this.drafts)) {
          const prior = this.notes.find(n => n.id === draft.id);
          if (prior && prior.revision !== draft.revision) {
            if (["title","filename","body","folder","tags","pinned","archived","trashed"].every(k => prior[k] === draft[k])) continue;
            draft.id = uid();
            draft.title += " (recovered)";
            draft.revision = null;
            delete draft.path;
          }
          recovered[draft.id] = draft;
          if (prior?.id === draft.id) Object.assign(prior, draft);
          else this.notes.push(draft);
        }
        this.drafts = recovered;
        store("drafts",recovered);
        const ids = new Set(this.notes.map(n => n.id));
        this.order = [...new Set([...this.order.filter(id => ids.has(id)), ...ids])];
        store("order",this.order);
        this.tabs = this.tabs.filter(id => this.notes.some(n => n.id === id && !n.trashed));
        this.folderOrder = this.folders();
        store("folders",this.folderOrder);
        this.ready = true;
        const active = this.notes.find(n => n.id === read("active","") && !n.trashed)
          ?? this.notes.find(n => !n.trashed && !n.archived);
        if (read("active",null) === "" && this.notes.length && !this.tabs.length) this.browse();
        else if (active) this.open(active);
        else this.create(cx, "Scratchpad");
        if (this.pendingCommand === "new") this.create(cx);
        if (this.pendingCommand === "search") this.browse();
        if (this.pendingCommand === "settings") this.showSettings(true);
        if (this.pendingCommand?.startsWith("capture-")) this.capture(this.pendingCommand.slice(8),cx);
        this.pendingCommand = null;
        for (const note of this.notes) if (this.drafts[note.id]) await this.save(note);
      } catch (e) { this.error = e.message; }
      cx.notify();
    });
  }

  closeTab(id) {
    const index = this.tabs.indexOf(id);
    if (index < 0) return;
    this.tabs.splice(index,1);
    store("tabs", this.tabs);
    const editor = this.editors.get(id);
    if (!editor?.importing) {
      editor?.release();
      this.editors.delete(id);
    }
    if (this.note?.id !== id) return;
    const next = this.tabs[Math.min(index,this.tabs.length-1)];
    if (next) return this.open(this.notes.find(n => n.id === next));
    this.note = this.editor = null;
    store("active","");
    this.browse();
  }

  open(note) {
    this.menuOpen = this.settingsOpen = false;
    this.confirm = null;
    this.page = "";
    this.message = "";
    this.editor?.dismiss();
    this.note = note;
    if (!this.tabs.includes(note.id)) this.tabs.push(note.id);
    if (!this.order.includes(note.id)) {
      this.order.push(note.id);
      store("order",this.order);
    }
    this.tabScroll.scroll_to_item(this.tabs.indexOf(note.id));
    store("active", note.id);
    store("tabs", this.tabs);
    for (const field of [this.title]) field?.release?.();
    this.title = this.field(note.title, "Untitled", (value,cx) => this.edit(note, {title:value}, cx));
    this.title.on("submit", (_,cx) => this.editor.resume(cx));
    if (!this.editors.has(note.id)) {
      const editor = new Editor(note.body, {
        destination: () => this.destination(),
        send: (dest,text,cx) => this.send(dest,text,cx),
        correct: () => this.writing.correct,
        context: () => {
          if (this.writing.provider === "off" || this.menuOpen || this.settingsOpen || this.note !== note || this.page || find(layout(),"notes")?.hidden) return null;
          const f = focused(), space = spaces().find(s => s.active);
          const agent = terminals().find(t => t.address === f?.terminal && t.program?.agent);
          const {provider,effort,session} = this.writing;
          const local = provider === "auto";
          return {space:space?.name || "", terminal:local && session ? agent?.address || "" : "",
            provider,model:this.writing[provider],effort,delay:local ? 100 : 550,
            key:[space?.id,f?.tab,f?.terminal,provider].join("/")};
        },
        suggest: async context => {
          if (context.provider !== "auto") {
            const {provider,model,effort,note,prefix} = context;
            return request("complete",{provider,model,effort,note,prefix});
          }
          if (!APPLE_SUGGESTIONS) return "";
          return request("suggest", context, {timeout:10000});
        },
        change: (body,cx) => this.edit(note, {body}, cx),
        imagePath: relative => home() + "/.local/share/herdr-notes/notes/" + relative,
        image: (source,cx,insert) => this.task(cx, async cx => {
          editor.importing = (editor.importing || 0) + 1;
          try {
            const result = await request("image", {id:note.id,source});
            insert(result.relative,cx);
          } finally { editor.importing--; }
        }),
        link: (name,cx) => {
          const target = this.notes.find(n => !n.trashed && title(n) === name);
          if (target) this.open(target);
          else this.create(cx,name);
          cx.notify();
        },
        preview: (relative,cx) => { this.preview = relative; this.page = "preview"; cx.notify(); },
      });
      this.editors.set(note.id, editor);
    }
    this.editor = this.editors.get(note.id);
    this.editor.contextMenu = null;
    this.editor.editing = Boolean(this.editor.range) || !this.editor.active.text;
    this.editor.hideFormats = true;
    for (const [id,editor] of this.editors) {
      if (this.tabs.includes(id) || editor.importing) continue;
      editor.release();
      this.editors.delete(id);
    }
  }

  create(cx, name = "", body = "", folder = "") {
    const base = spaces().find(s => s.active)?.name.trim() || "Untitled";
    let label = base;
    for (let i=2; !name && this.notes.some(n => !n.trashed && n.title === label); i++) label = base + " (" + i + ")";
    const note = {id:uid(), title:name || label, body, pinned:false, folder, tags:"", archived:false,
      trashed:0, updated:Date.now(), revision:null};
    this.notes.push(note);
    this.open(note);
    this.edit(note, {}, cx);
    if (!body) this.editor.focus();
  }

  edit(note, changes, cx) {
    Object.assign(note, changes, {updated:Date.now()});
    this.message = "";
    const draft = {...note};
    this.drafts[note.id] = draft;
    store("drafts",this.drafts);
    cx.timer.after(450, cx => {
      if (this.drafts[note.id] === draft) this.task(cx, () => this.save(note));
    });
  }

  save(note) {
    this.queue = this.queue.catch(() => {}).then(async () => {
      const pending = this.drafts[note.id];
      if (!pending && note.path) return;
      let result;
      try {
        result = await request("save",note);
        this.saveErrors.delete(note.id);
      } catch (e) {
        this.saveErrors.set(note.id,e.message);
        throw e;
      }
      note.path = result.path;
      note.revision = result.revision;
      if (this.drafts[note.id] === pending) delete this.drafts[note.id];
      else this.drafts[note.id].revision = result.revision;
      store("drafts",this.drafts);
    });
    return this.queue;
  }

  task(cx, action) {
    this.error = "";
    cx.spawn(async cx => {
      try { await action(cx); }
      catch (e) { this.error = e.message || String(e); }
      cx.notify();
    });
  }

  browse() {
    this.confirm = null;
    this.menuOpen = this.settingsOpen = false;
    this.editor?.dismiss();
    this.page = "browse";
    this.search.focus();
  }

  share(kind,cx,note = this.note) {
    this.task(cx, async cx => {
      await this.save(note);
      const path = kind === "markdown" ? null : (await request(kind === "reference" ? "path" : kind,{id:note.id})).path;
      const text = kind === "markdown" ? "# " + title(note) + "\n\n" + note.body :
        kind === "path" || kind === "export" ? path : "Read this note and its referenced images for context:\n" + path;
      cx.write_to_clipboard(text);
      if (this.note !== note) return;
      this.message = kind === "export" ? "Exported · path copied" : "Copied";
      cx.timer.after(1500, cx => { if (this.note === note) { this.message = ""; cx.notify(); } });
    });
  }

  trash(note,cx) {
    if (note.trashed) return;
    const browsing = this.page === "browse";
    this.edit(note,{trashed:Date.now()},cx);
    this.closeTab(note.id);
    if (browsing) this.page = "browse";
  }

  folders() {
    const paths = new Map();
    for (const raw of [...this.folderOrder,...this.notes.filter(n => !n.trashed).map(n => n.folder)]) {
      let prefix = "";
      for (const segment of cleanPath(raw).split("/").filter(Boolean)) {
        const candidate = prefix ? prefix+"/"+segment : segment;
        const key = folderKey(candidate);
        if (!paths.has(key)) paths.set(key,candidate);
        prefix = paths.get(key);
      }
    }
    return [...paths.values()];
  }

  moveNote(n,path,cx) {
    if (cleanPath(n.folder) !== path) this.edit(n,{folder:path},cx);
    this.collapsed = this.collapsed.filter(p => !under(folderKey(path),folderKey(p)));
    store("collapsed",this.collapsed);
    this.menuOpen = false;
  }

  saveFolder(path,old,cx) {
    const paths = this.folders();
    const segments = cleanPath(path).split("/");
    let next = segments.join("/");
    if (!next || next.split("/").length > 12 || next.split("/").some(s => /^\.{1,2}$/.test(s))) {
      this.pickerError = "Use a name or a path up to 12 levels deep.";
      return;
    }
    const byKey = new Map(paths.map(p => [folderKey(p),p]));
    for (let depth = segments.length-1; depth > 0; depth--) {
      const parent = byKey.get(folderKey(segments.slice(0,depth).join("/")));
      if (parent) {
        next = parent+"/"+segments.slice(depth).join("/");
        break;
      }
    }
    if (next === old) { this.menuOpen = false; return; }
    const from = folderKey(old), to = folderKey(next);
    if (from !== to && (byKey.has(to) || (from && under(to,from)))) {
      this.pickerError = "Choose an unused path outside this folder.";
      return;
    }
    const depth = old.split("/").length;
    const contains = p => from && under(folderKey(p),from);
    const rename = p => contains(p) ? [next,...cleanPath(p).split("/").slice(depth)].join("/") : p;
    if (old && paths.some(p => contains(p) && rename(p).split("/").length > 12)) {
      this.pickerError = "This would exceed 12 folder levels.";
      return;
    }
    this.folderOrder = old ? paths.map(rename) : [...paths,next];
    store("folders",this.folderOrder);
    this.collapsed = this.collapsed.map(rename).filter(p => !under(to,folderKey(p)));
    store("collapsed",this.collapsed);
    if (old) for (const note of this.notes) {
      if (contains(note.folder)) this.edit(note,{folder:rename(note.folder)},cx);
    }
    this.menuOpen = false;
    return next;
  }

  rows(matches,query) {
    if (query || this.filter === "Trash") return matches.map(note => ({note,depth:0}));
    const paths = this.filter === "Notes" ? this.folders() : this.folders().filter(p => matches.some(n => under(folderKey(n.folder),folderKey(p))));
    const collapsed = new Set(this.collapsed.map(folderKey));
    const groups = new Map([["",[]]]);
    const children = new Map();
    for (const path of paths) {
      groups.set(folderKey(path),[]);
      const parent = parentOf(path);
      if (!children.has(parent)) children.set(parent,[]);
      children.get(parent).push(path);
    }
    for (const note of matches) groups.get(folderKey(note.folder))?.push(note);
    const rows = [];
    const visit = (path,depth) => {
      if (path || paths.length) rows.push({path,depth});
      if (paths.length && collapsed.has(folderKey(path))) {
        if (path) return;
      } else {
        for (const note of groups.get(folderKey(path))) rows.push({note,depth:depth+(paths.length ? 1 : 0)});
      }
      for (const child of children.get(path) || []) visit(child,path ? depth+1 : depth);
    };
    visit("",0);
    return rows;
  }

  folderRow(t,path,depth) {
    const closed = this.collapsed.some(p => folderKey(p) === folderKey(path));
    const label = path.split("/").pop() || "Unfiled";
    const row = h_flex().id("folder-"+path).h(30).flex_none().pl(Math.min(72,depth*14)).items_center()
      .rounded(6).hover(s => s.bg(this.drag ? t.selected : t.hover))
      .on_mouse_up("left",(_,cx) => {
        const note = this.notes.find(n => n.id === this.drag);
        if (!note) return;
        this.drag = null;
        this.moveNote(note,path,cx);
        cx.notify();
      });
    row.child(Button.new("toggle-"+path).flex().flex_1().min_w(0).items_center().justify_start().text_left().px(5).gap(5)
      .tab_stop(true).focus(s => s.bg(t.selected)).cursor_pointer().tooltip(path || label)
      .accessibility_label((closed ? "Expand " : "Collapse ")+label)
      .on_click((_,cx) => {
        this.collapsed = closed ? this.collapsed.filter(p => folderKey(p) !== folderKey(path)) : [...this.collapsed,path];
        store("collapsed",this.collapsed);
        cx.notify();
      })
      .child(icon(closed ? "chevron-right" : "chevron-down"))
      .child(icon(path ? "folder" : "file-text"))
      .child(div().flex_1().truncate().font_medium().child(label)));
    if (this.filter === "Notes" && path) {
      row.child(this.picker(t,"manage-"+path,"manage",null,path));
    }
    return row;
  }

  menuItem(t,key,label,action,symbol,selected=false) {
    return Button.new(key).tab_stop(true).w_full().h(29).flex_none().flex().justify_start().text_left().items_center()
      .gap(8).px(8).rounded(5).cursor_pointer().accessibility_label(label).tooltip(label)
      .text_size(12.5).text_color(symbol === "trash" ? t.blocked : t.foreground)
      .hover(s => s.bg(t.hover)).focus(s => s.bg(t.selected))
      .on_click((_,cx) => { cx.stop_propagation(); action(cx); cx.notify(); })
      .when(Boolean(symbol),el => el.child(icon(symbol)))
      .child(div().flex_1().min_w(0).text_left().truncate().child(label))
      .when(selected,el => el.child(icon("check")));
  }

  startPick(mode,n,path,cx) {
    this.pickMode = mode;
    this.pickerError = "";
    this.pickInput?.release?.();
    this.pickInput = this.field(mode === "manage" ? path : "",mode === "tags" ? "Find or create a tag" : "Folder or Parent/Child",() => { this.pickerError = ""; });
    const input = this.pickInput;
    input.on("submit",(_,cx) => {
      if (!this.menuOpen || this.pickInput !== input) return;
      this.applyPick(n,path,cx);
      cx.notify();
    });
    if (mode !== "row") cx.timer.after(0, () => {
      if (this.menuOpen && this.pickInput === input) input.focus();
    });
  }

  picker(t,id,mode,n,path="") {
    const open = this.menuOpen === id;
    const name = {manage:"Folder options",create:"New folder",move:"Move note",tags:"Edit tags",row:"Note options"}[mode];
    const tagList = n ? tagsOf(n) : [];
    const crumb = mode === "move" || mode === "tags";
    const toggle = (value,cx) => {
      if (!value) { if (this.menuOpen === id) this.menuOpen = false; return; }
      this.menuOpen = id;
      this.settingsOpen = false;
      this.editor?.dismiss();
      this.startPick(mode,n,path,cx);
    };
    const trigger = h_flex().id("trigger-"+id).role("button").tab_stop(true).items_center().gap(4)
      .h(25).px(5).rounded(5).cursor_pointer().focus(s => s.bg(t.selected)).hover(s => s.bg(t.hover))
      .tooltip(mode === "move" ? n.folder || "Move to folder" : mode === "tags" ? n.tags || "Add a tag" : name).accessibility_label(name+(n ? " · "+title(n) : "")).text_color(t.muted)
      .on_key_down((e,cx) => { if (["enter","space"].includes(e.key)) { toggle(true,cx); cx.stop_propagation(); cx.notify(); } })
      .when(crumb,el => el.max_w(mode === "move" ? 140 : 106).min_w(0).text_size(11.5))
      .when(mode === "move",el => el.child(icon("folder")).child(div().truncate().child(cleanPath(n.folder).split("/").join(" › ") || "Unfiled")))
      .when(mode === "tags",el => el.child(div().truncate().child(tagList.length ? "#"+tagList.join("  #") : "+ Tag")))
      .when(!crumb,el => el.child(mode === "create" ? icon("folder-plus") : "•••"));
    return Popover.new(id).anchor(crumb ? "top_left" : "top_right").open(open)
      .when(open,el => el.track_focus(this.popupFocus))
      .on_open_change((v,cx) => { toggle(v,cx); cx.notify(); }).trigger(trigger)
      .content(open ? this.pickerContent(t,id,n,path) : div());
  }

  applyPick(n,path,cx) {
    const text = this.pickInput.value().trim();
    if (this.pickMode === "tags") {
      const raw = text.replace(/^#+/,"").trim();
      const tag = this.notes.flatMap(tagsOf).find(t => t.toLowerCase() === raw.toLowerCase()) || raw;
      if (!tag || tag.includes(",")) { this.pickerError = "Add one tag at a time."; return; }
      const current = tagsOf(n);
      if (!current.some(x => x.toLowerCase() === tag.toLowerCase())) this.edit(n,{tags:[...current,tag].join(", ")},cx);
      this.pickInput.set_value("");
      this.pickInput.focus();
    } else if (this.pickMode === "move") {
      const paths = this.folders();
      const next = paths.find(p => folderKey(p) === folderKey(text));
      if (next) return this.moveNote(n,next,cx);
      if (!cleanPath(text)) return;
      const created = this.saveFolder(text,"",cx);
      if (created) this.moveNote(n,created,cx);
    } else this.saveFolder(text,this.pickMode === "manage" ? path : "",cx);
  }

  pickerContent(t,id,n,path) {
    const box = v_flex().id("picker-"+id).role("dialog").accessibility_label("Note organization")
      .track_focus(this.popupFocus).w(244).max_h(340).overflow_y_scrollbar().p(7).gap(3)
      .rounded(9).shadow_lg().border_1().border_color(t.border).bg(t.popover).text_color(t.foreground);
    const mode = this.pickMode;
    const input = this.pickInput;
    const item = (key,label,action,symbol,selected) => box.child(this.menuItem(t,id+key,label,cx => {
      if (this.menuOpen === id && this.pickInput === input && this.pickMode === mode) action(cx);
    },symbol,selected));
    if (mode === "row") {
      item("pin",n.pinned ? "Unpin" : "Pin",cx => { this.edit(n,{pinned:!n.pinned},cx); this.menuOpen=false; },n.pinned ? "pin-off" : "pin");
      for (const [key,label,symbol] of [["move","Move to folder","folder"],["tags","Edit tags","layers"]])
        item(key,label,cx => this.startPick(key,n,path,cx),symbol);
      item("trash","Move to Trash",cx => { this.menuOpen=false; this.trash(n,cx); },"trash");
      return box;
    }
    const text = this.pickInput.value().trim();
    const label = {tags:"Tags",move:"Move to folder",manage:"Rename or move folder",create:"New folder"}[mode];
    box.child(div().px(6).py(4).font_medium().child(label))
      .child(this.input(this.pickInput,t).accessibility_label(label));
    if (this.pickerError) box.child(div().text_color(t.blocked).child(this.pickerError));
    if (mode === "create" || mode === "manage") {
      box.child(div().px(6).text_size(11).text_color(t.dim).child("Use / for nested folders"));
      item("save",mode === "create" ? "Create folder" : "Save path",cx => this.applyPick(n,path,cx),"check");
      if (mode === "manage") {
        item("new-note","New note in this folder",cx => this.create(cx,"","",path),"square-pen");
        item("child","Add subfolder",() => { this.pickMode="create"; this.pickInput.set_value(path+"/"); this.pickInput.focus(); },"folder-plus");
        const paths = this.folders(), siblings = paths.filter(p => parentOf(p) === parentOf(path));
        for (const step of [-1,1]) {
          const other = siblings[siblings.indexOf(path)+step];
          if (!other) continue;
          item("sort"+step, step < 0 ? "Move up" : "Move down",() => {
            const a=paths.indexOf(path), b=paths.indexOf(other);
            [paths[a],paths[b]]=[paths[b],paths[a]];
            this.folderOrder=paths;
            store("folders",paths);
            this.menuOpen=false;
          });
        }
        if (!this.notes.some(note => under(folderKey(note.folder),folderKey(path))) && !paths.some(p => parentOf(p) === path))
          item("remove","Remove empty folder",() => { this.folderOrder=paths.filter(p => p!==path); store("folders",this.folderOrder); this.menuOpen=false; },"trash");
      }
      return box;
    }
    const tags = mode === "tags";
    const values = tags ? [...new Set(this.notes.filter(note => !note.trashed).flatMap(tagsOf))].sort() : this.folders();
    const query = tags ? text.replace(/^#+/,"") : cleanPath(text);
    if (query && !values.some(value => value.toLowerCase() === query.toLowerCase()))
      item("create",(tags ? "Create tag “" : "Move to new folder “")+query+"”",cx => this.applyPick(n,path,cx),"plus");
    if (!tags && !query) item("root","Unfiled",cx => this.moveNote(n,"",cx),"file-text",!n.folder);
    for (const [i,value] of values.entries()) {
      if (!value.toLowerCase().includes(query.toLowerCase())) continue;
      const current = tagsOf(n);
      const selected = tags ? current.includes(value) : folderKey(n.folder) === folderKey(value);
      item("value"+i,tags ? "#"+value : value.split("/").join(" › "),cx => {
        if (!tags) return this.moveNote(n,value,cx);
        this.edit(n,{tags:(selected ? current.filter(tag => tag !== value) : [...current,value]).join(", ")},cx);
        this.pickInput.set_value("");
      },tags ? null : "folder",selected);
    }
    return box;
  }

  matches() {
    const query = this.search.value().trim().toLowerCase();
    const matches = this.notes.filter(n => {
      const bucket = n.trashed ? "Trash" : n.archived ? "Archive" : "Notes";
      return bucket === this.filter && [n.title,n.tags,n.folder,n.body].some(s => s.toLowerCase().includes(query));
    });
    const rank = n => this.order.includes(n.id) ? this.order.indexOf(n.id) : Infinity;
    matches.sort((a,b) => Number(b.pinned)-Number(a.pinned) || rank(a)-rank(b) || b.updated-a.updated);
    return matches;
  }

  listView(t) {
    const matches = this.matches();
    const query = this.search.value().trim();
    const list = v_flex().id("notes-list").role("list").accessibility_label(this.filter+" · "+matches.length).track_scroll(this.listScroll).flex_1().min_h(0).overflow_y_scrollbar().gap(3);
    const rows = this.rows(matches,query);
    if (!rows.length) list.child(v_flex().p(12).gap(6).text_color(t.dim)
      .child(query ? "No matches in "+this.filter : {Notes:"No notes yet",Archive:"No archived notes",Trash:"Trash is empty"}[this.filter])
      .when(!query && this.filter === "Notes", el => el.child(button("first","Create a note",cx => this.create(cx),null,true))));
    for (const {note:n,path,depth} of rows) {
      if (!n) { list.child(this.folderRow(t,path,depth)); continue; }
      const key = n.id;
      const row = h_flex().id("row-"+key).flex_none().gap(5).p(6).pl(6+Math.min(72,depth*14)).rounded(6).items_center()
        .when(n === this.note, el => el.bg(t.hover)).hover(s => s.bg(t.hover))
        .on_mouse_up("left", (_,cx) => {
          if (!this.drag || this.drag === key || query) return;
          const ids = matches.filter(item => item.pinned === n.pinned && folderKey(item.folder) === folderKey(n.folder)).map(item => item.id);
          const from = ids.indexOf(this.drag);
          if (from < 0) return;
          const target = ids.indexOf(key);
          ids.splice(from,1);
          ids.splice(target,0,this.drag);
          const moving = new Set(ids);
          this.order = this.order.map(id => moving.has(id) ? ids.shift() : id);
          store("order",this.order);
          this.drag = null;
          cx.notify();
        });
      if (!n.trashed && !query) row.child(div().id("grip-"+key).cursor_pointer().text_color(t.dim)
        .on_mouse_down("left", () => { this.drag = key; }).child("⠿"));
      row.child((n.trashed ? v_flex().id("open-"+key) : Button.new("open-"+key).tab_stop(true).flex().flex_col().items_start().text_left()
        .cursor_pointer().focus(s => s.bg(t.selected)).accessibility_label("Open "+title(n)))
        .flex_1().min_w(0).gap(3)
        .on_click((_,cx) => { if (!n.trashed) this.open(n); cx.notify(); })
        .child(div().truncate().font_medium().child(title(n)))
        .child(div().truncate().text_size(11).text_color(t.dim).child([query && n.folder,n.tags,n.body.slice(0,90).replace(/\s+/g," ")].filter(Boolean).join(" · "))));
      if (n.trashed) {
        row.child(button("restore-"+key,"Restore",cx => {
          this.edit(n,{trashed:0,archived:false},cx);
          this.open(n);
        })).child(button("delete-"+key,this.confirm === key ? "Delete forever" : "Delete",cx => {
          if (this.confirm !== key) {
            this.confirm = key;
            cx.timer.after(4000,cx => { if (this.confirm === key) { this.confirm = null; cx.notify(); } });
            return;
          }
          this.confirm = null;
          this.task(cx,async () => {
            await this.save(n);
            await request("purge",{id:key});
            this.notes = this.notes.filter(item => item !== n);
            this.editors.get(key)?.release();
            this.editors.delete(key);
          });
        }));
      } else {
        if (n.pinned) row.child(icon("pin").text_color(t.accent));
        row.child(this.picker(t,"row-menu-"+n.id,"row",n));
      }
      list.child(row);
    }
    return v_flex().flex_1().min_h(0).gap(8).on_window_mouse_up("left", () => { this.drag = null; })
      .child(h_flex().items_center().gap(4).flex_none()
        .child(this.input(this.search,t).flex_1().min_w(0))
        .when(Boolean(this.search.value()), el => el.child(button("clear","Clear",() => {
          this.search.set_value(""); this.search.focus(); this.confirm = null;
        }))))
      .child(h_flex().gap(5).children(["Notes","Archive","Trash"].map(name =>
        button(name,name,() => { this.filter = name; this.confirm = null; this.listScroll.scroll_to_item(0); },null,this.filter === name)))
        .child(div().flex_1()).when(this.filter === "Notes",el => el.child(this.picker(t,"folder-create","create"))))
      .when(this.filter === "Trash",el => el.child(div().text_color(t.dim).child("Deleted after 30 days")))
      .child(list);
  }

  input(state,t) {
    const label = state === this.search ? "Search notes, tags or folders" : state === this.find ? "Find in note" : "Replace with";
    return Input.new(state).accessibility_label(label).focus(s => s.border_color(t.accent)).h(32).flex_none().px(8).rounded(6).border_1().border_color(t.border).bg(t.background).text_color(t.foreground);
  }

  replaceBody(note, changes, cx) {
    this.edit(note,changes,cx);
    this.editors.get(note.id)?.release();
    this.editors.delete(note.id);
    this.open(note);
  }

  showSettings(open) {
    this.settingsOpen = open;
    if (open) {
      this.menuOpen = false;
      this.confirm = null;
      this.editor?.dismiss();
    }
  }

  settingsButton(t) {
    return Popover.new("notes-preferences").anchor("top_right").open(Boolean(this.settingsOpen))
      .when(Boolean(this.settingsOpen),el => el.track_focus(this.popupFocus))
      .on_open_change((open,cx) => {
        this.showSettings(open);
        cx.notify();
      })
      .trigger(h_flex().id("settings-trigger").role("button").tab_stop(true).focus(s => s.bg(t.selected))
        .on_key_down((e,cx) => { if (["enter","space"].includes(e.key)) { this.showSettings(true); cx.stop_propagation(); cx.notify(); } }).size(26).items_center().justify_center().rounded(6)
        .accessibility_label("Notes settings").tooltip("Notes settings · All spaces").cursor_pointer()
        .text_color(this.settingsOpen ? t.accent : t.muted).hover(s => s.bg(t.hover)).child(icon("settings")))
      .content(this.settingsOpen ? this.writingSettings(t) : div());
  }

  writingSettings(t) {
    const w = this.writing;
    const group = (label,key,choices) => v_flex().gap(3).flex_none()
      .child(div().text_size(11).text_color(t.dim).child(label))
      .child(h_flex().gap(2).children(choices.map(([name,value],i) =>
        button(key+i,name,() => {
          w[key] = value;
          store("writing",w);
          for (const editor of this.editors.values()) editor.dismiss();
        },null,w[key] === value).accessibility_label(label+", "+name+(w[key] === value ? ", selected" : "")))));
    const toggle = [["On",true],["Off",false]];
    const cloud = ["codex","claude"].includes(w.provider);
    return v_flex().id("writing-settings").role("dialog").accessibility_label("Notes settings")
      .track_focus(this.popupFocus).w(256).max_h(395).overflow_y_scrollbar().gap(10)
      .p(12).rounded(9).border_1().border_color(t.border).bg(t.popover).shadow_lg().text_color(t.foreground)
      .child(h_flex().items_center().gap(5)
        .child(div().flex_1().font_semibold().child("Notes settings"))
        .child(button("settings-done","Done",() => { this.settingsOpen = false; })))
      .child(div().text_size(11).text_color(t.dim).child("Applies to every note in every space"))
      .child(group("Correct common typos","correct",toggle))
      .child(div().text_size(11).text_color(t.dim).child("Codex and Claude send nearby note text to the provider and use your plan."))
      .child(group("Suggestions","provider",[["Auto","auto"],["Codex","codex"],["Claude","claude"],["Off","off"]]))
      .when(w.provider === "auto",el => el.child(div().text_size(12).child(APPLE_SUGGESTIONS ? "Fast local matches + Apple Intelligence" : "Fast local matches"))
        .child(group("Include local agent screen","session",toggle)))
      .when(cloud,el => el.child(w.provider === "codex"
        ? group("Model","codex",[["6.2 Sol","gpt-6.2-sol"],["6.3 Astra","gpt-6.3-astra"]])
        : group("Model","claude",[["Haiku","haiku"],["Sonnet","sonnet"]])))
      .when(cloud && w[w.provider] !== "haiku",el => el.child(group("Effort","effort",[["Low","low"],["Medium","medium"]])))
      .child(div().text_size(11).text_color(t.dim).child("Tab accepts · Esc dismisses · ⌘Z undoes"));
  }

  renameFile(n,cx) {
    this.renameInput?.release?.();
    const field = this.renameInput = this.field(fileLabel(n),"Use note title",() => {});
    this.renaming = n.id;
    field.on("submit",(_,cx) => {
      if (this.renaming !== n.id || this.renameInput !== field) return;
      const name = field.value().trim().replace(/\.md$/i,"").replace(/^[. ]+|[. ]+$/g,"");
      if (/[/\\:\x00-\x1f]/.test(name) || encodeURIComponent(name).replace(/%../g,"x").length > 240) {
        this.error = "Choose a shorter filename without slashes or colons.";
      } else {
        this.renaming = null;
        this.edit(n,{filename:name},cx);
      }
      cx.notify();
    });
    field.on("blur",(_,cx) => { if (this.renameInput === field) this.renaming = null; cx.notify(); });
    cx.timer.after(0,() => { if (this.renaming === n.id) field.focus(); });
  }

  fileMenu(t,n) {
    const items = [
      [n.pinned ? "Unpin" : "Pin",cx => this.edit(n,{pinned:!n.pinned},cx)],
      ["Rename file",cx => this.renameFile(n,cx)],
      ["Find and replace", () => {
        if (this.note !== n) this.open(n);
        this.page = "find";
        this.find = this.field("", "Find in note", () => {});
        this.replacement = this.field("", "Replace with", () => {});
        this.find.focus();
      }],
      ["Duplicate", cx => this.task(cx, async () => {
        await this.save(n);
        const copy = await request("duplicate",{id:n.id,newId:uid()});
        this.notes.push(copy);
        this.order.push(copy.id);
        store("order",this.order);
        if (this.note === n && !this.page) this.open(copy);
      })],
      ["Version history", cx => this.task(cx, async () => {
        if (this.note !== n) this.open(n);
        await this.save(n);
        this.history = await request("history",{id:n.id});
        if (this.note === n && !this.page) this.page = "history";
      })],
      ["Copy file path",cx => this.share("path",cx,n)],
      ["Copy Markdown",cx => this.share("markdown",cx,n)],
      ["Copy snapshot link",cx => this.share("snapshot",cx,n)],
      ["Export to Downloads",cx => this.share("export",cx,n)],
      [n.archived ? "Unarchive" : "Archive",cx => { this.edit(n,{archived:!n.archived},cx); if (this.note === n) this.browse(); }],
      ["Move to Trash",cx => this.trash(n,cx)],
    ];
    const symbols = [n.pinned ? "pin-off" : "pin","square-pen","search","layers","clock","folder","file-text","square-pen","server","archive","trash"];
    return v_flex().id("note-menu").role("dialog").accessibility_label("Note options")
      .track_focus(this.popupFocus).w(228).max_h(398).overflow_y_scrollbar().gap(3)
      .p(7).rounded(9).border_1().border_color(t.border).bg(t.popover).shadow_lg().text_color(t.foreground)
      .on_mouse_down_out((_,cx) => { if (this.menuOpen === "tab-"+n.id) this.menuOpen = false; cx.notify(); })
      .children(items.map(([label,fn],i) => this.menuItem(t,"action-"+i,label,cx => {
        this.menuOpen = false;
        fn(cx);
      },symbols[i]).when(i === 5 || i === 9,el => el.mt(4).border_t(1).border_color(t.border))));
  }

  menu(t) {
    return Popover.new("note-options").anchor("top_right").open(this.menuOpen === "note")
      .when(this.menuOpen === "note",el => el.track_focus(this.popupFocus))
      .on_open_change((open,cx) => { if (open || this.menuOpen === "note") this.menuOpen = open ? "note" : false; this.settingsOpen = false; this.editor?.dismiss(); cx.notify(); })
      .trigger(h_flex().id("options").role("button").tab_stop(true).focus(s => s.bg(t.selected))
        .on_key_down((e,cx) => {
          if (!["enter","space"].includes(e.key)) return;
          this.menuOpen = "note";
          this.settingsOpen = false;
          this.editor?.dismiss();
          cx.stop_propagation();
          cx.notify();
        }).h(26).w(26).items_center().justify_center().rounded(6)
        .accessibility_label("Note options").tooltip("Note options").cursor_pointer()
        .text_color(t.muted).hover(s => s.bg(t.hover)).child("•••"))
      .content(this.menuOpen === "note" ? this.fileMenu(t,this.note) : div());
  }

  content(t) {
    const n = this.note;
    if (!n || this.page === "browse") return this.listView(t);
    if (this.page === "history") {
      return v_flex().id("versions").flex_1().min_h(0).gap(8).overflow_y_scrollbar()
        .when(!this.history.length, el => el.child("No previous versions"))
        .children(this.history.map((version,i) => v_flex().flex_none().p(8).bg(t.hover).rounded(7).gap(5)
          .child(div().text_color(t.dim).text_size(11).child(new Date(version.updated).toLocaleString()))
          .child(div().font_medium().child(version.title)).child(div().child(version.body.slice(0,160)))
          .child(button("version-"+i,"Restore",cx => this.replaceBody(n,{title:version.title,body:version.body},cx)))));
    }
    if (this.page === "preview") return image(home()+"/.local/share/herdr-notes/notes/"+this.preview).flex_1().w_full();
    const tabs = this.tabs.map(id => this.notes.find(item => item.id === id && !item.trashed)).filter(Boolean);
    const body = v_flex().flex_1().min_h(0).gap(8);
    if (tabs.length) body.child(h_flex().id("note-tabs").h(29).flex_none().gap(4).overflow_x_scroll().track_scroll(this.tabScroll)
      .on_size_change((_,cx) => { this.tabScroll.scroll_to_item(this.tabs.indexOf(n.id)); cx.notify(); })
      .children(tabs.map((item,i) => {
        const key = "tab-"+item.id;
        const name = fileLabel(item);
        const slot = h_flex().id("slot-"+item.id).flex_none().items_center().rounded(6)
        .when(n === item, el => el.bg(t.hover))
        .when(i <= this.tabs.indexOf(n.id), el => el.on_size_change((_,cx) => {
          this.tabScroll.scroll_to_item(this.tabs.indexOf(n.id)); cx.notify();
        }))
        .on_mouse_down("right",(_,cx) => {
          this.menuOpen = key;
          this.settingsOpen = false;
          this.editor?.dismiss();
          cx.stop_propagation();
          cx.notify();
        })
        .child(this.renaming === item.id ? Input.new(this.renameInput).w(156).h(25).px(5).accessibility_label("File name") :
          button(key,name.length > 20 ? name.slice(0,13)+"…"+name.slice(-6) : name,() => this.open(item),null,n === item)
            .tooltip(name+(item.pinned ? " · Pinned" : "")).accessibility_label(name+(item === n ? ", current note" : "")))
        .child(Button.new("close-"+item.id).tab_stop(true).focus(s => s.bg(t.selected)).size(24).flex().items_center().justify_center().cursor_pointer()
          .accessibility_label("Close "+title(item)).tooltip("Close tab").text_color(t.dim).hover(s => s.text_color(t.foreground))
          .on_click((_,cx) => { this.closeTab(item.id); cx.notify(); }).child(svg("mods/pane/close.svg").size(12)));
        return this.menuOpen === key ? Popup.new(key+"-options",slot).flex_none().anchor("top_left").content(this.fileMenu(t,item)) : slot;
      })));
    if (this.page === "find") {
      const term = this.find.value();
      const count = term ? n.body.split(term).length-1 : 0;
      body.child(this.input(this.find,t)).child(this.input(this.replacement,t))
        .child(button("replace","Replace all ("+count+")",cx => {
          if (count) this.replaceBody(n,{body:n.body.split(term).join(this.replacement.value())},cx);
        }));
    }
    const heading = h_flex().h(38).flex_none().items_center().gap(2)
      .child(Input.new(this.title).accessibility_label("Note title").focus(s => s.bg(t.hover)).h(38).px(4).flex_1().min_w(0).text_size(19).font_semibold().text_color(t.foreground));
    if (!this.page) {
      heading.child(this.menu(t));
      body.child(h_flex().items_center().gap(4).flex_none()
        .child(this.picker(t,"breadcrumb","move",n)).child(this.picker(t,"note-tags","tags",n)));
    }
    return body.child(heading).child(this.editor.render(t));
  }

  render() {
    const t = theme();
    const root = v_flex().size_full().min_w(0).px(10).py(8).gap(8).text_size(13).bg(t.background).text_color(t.foreground);
    if (checking()) return root;
    root.track_focus(this.focusHandle);
    if (!this.ready) {
      root.child(h_flex().items_center().child(div().flex_1().child("All notes")).child(this.settingsButton(t))
        .child(button("collapse","Collapse notes",() => run("layout.hide",{id:"notes"}),"chevron-right")));
      return this.error ? root.child(this.error).child(button("retry","Retry",cx => this.load(cx))) : root.child("Opening notes…");
    }
    const n = this.note;
    const bar = h_flex().role("toolbar").accessibility_label("Notes").h(30).flex_none().gap(3).items_center();
    const browsing = this.page === "browse";
    const back = Boolean(this.page && n);
    const label = !this.page || browsing ? "All notes" : ({find:"Find",history:"History",preview:"Image"}[this.page] || "Notes");
    bar.child(Button.new("note-navigation").tab_stop(true).flex().focus(s => s.bg(t.selected)).items_center().h(26).gap(4).px(4).rounded(6)
      .cursor_pointer().accessibility_label(back ? "Back to note" : "All notes")
      .tooltip(back ? "Back to note" : "Search and switch notes")
      .text_color(t.foreground).font_medium().hover(s => s.bg(t.hover))
      .on_click((_,cx) => {
        if (back) this.page = "";
        else if (browsing) this.search.focus();
        else this.browse();
        cx.notify();
      })
      .when(back, el => el.child(icon("chevron-left")))
      .child(label)
      .when(!this.page, el => el.child(icon("chevron-down"))));
    bar.child(div().flex_1())
      .child(button("add","New note",cx => this.create(cx),"plus"));
    bar.child(this.settingsButton(t));
    bar.child(button("expand",this.expanded ? "Restore width" : "Expand",() => {
        if (!this.expanded) this.previous = find(layout(),"notes")?.size?.px || 356;
        this.expanded = !this.expanded;
        run("layout.resize",{id:"notes",px:this.expanded ? 1100 : this.previous});
      },"square"));
    bar.child(button("collapse","Collapse notes",() => run("layout.hide",{id:"notes"}),"chevron-right"));
    const dest = focused()?.terminal;
    root.on_key_down((e,cx) => {
      if (e.keystroke === "tab" || e.keystroke === "shift-tab") {
        const editor = this.editor;
        if (!this.page && !this.menuOpen && !this.settingsOpen && editor &&
            (editor.inputFocused || (editor.hint && editor.inputFocused !== false)) && editor.key(e,cx)) return;
        if (e.keystroke === "tab") window.focus_next();
        else window.focus_prev();
        cx.stop_propagation();
        return;
      }
      if (e.keystroke === "cmd-f" && !this.menuOpen && !this.settingsOpen) {
        this.browse();
        cx.stop_propagation();
        cx.notify();
      }
      if (e.key === "escape") {
        cx.stop_propagation();
        if (this.renaming) this.renaming = null;
        else if (this.settingsOpen) this.settingsOpen = false;
        else if (this.menuOpen) this.menuOpen = false;
        else if (this.confirm) this.confirm = null;
        else if (browsing && this.search.value()) this.search.set_value("");
        else if (this.page && n) this.page = "";
        else if (dest) run("pane.focus",{terminal:dest});
        cx.notify();
      }
    });
    root.child(bar);
    const failed = this.notes.find(item => this.saveErrors.has(item.id));
    if (failed) root.child(h_flex().gap(4).items_center()
      .child(div().flex_1().min_w(0).text_color(t.blocked).child("Could not save "+title(failed)).tooltip(this.saveErrors.get(failed.id)))
      .child(button("retry","Retry",cx => this.task(cx,() => this.save(failed)))));
    else if (this.error) root.child(h_flex().items_center()
      .child(div().flex_1().text_color(t.blocked).child(this.error))
      .when(this.error === copyHint, el => el.child(button("paste-capture","Paste",cx => this.pasteCapture(cx))))
      .child(button("dismiss","Dismiss",() => { this.error = ""; })));
    root.child(this.content(t));
    if (browsing || this.page === "preview" || this.page === "history") return root;
    const footer = h_flex().flex_none().border_t(1).border_color(t.border).pt(7).gap(4).items_center();
    if (!this.page && this.destination()) footer.child(button("insert","← Insert to active agent",cx => {
      const selected = this.editor.selection();
      if (!selected && this.drafts[n.id]) { this.error = "Wait for save before inserting."; return; }
      if (selected) this.send(dest,selected,cx);
      else this.task(cx,async cx => {
        const {path} = await request("path",{id:n.id});
        if (this.note === n) this.send(dest,"Read this note and its referenced images for context:\n"+path,cx);
      });
    }));
    footer.child(button("copy",this.message === "Copied" ? "Copied" : "Copy link",cx => this.share("reference",cx),null,true));
    if (!this.page && focused()?.selection) root.child(h_flex().flex_none().child(
      button("capture","Insert selection into note",cx => this.capture(dest,cx))));
    footer.child(div().flex_1().min_w(0));
    const pending = Boolean(this.drafts[n.id]);
    const status = this.saveErrors.has(n.id) ? "Error" : pending ? "Saving…" : "Saved";
    const color = this.saveErrors.has(n.id) ? t.blocked : pending ? t.muted : t.done;
    footer.child(h_flex().id("save-status").role("status").accessibility_label(status).gap(4).min_w(0).items_center().tooltip(this.message || status)
      .child(div().size(6).flex_none().rounded(3).bg(color))
      .child(div().min_w(0).truncate().text_size(11).text_color(color).child(status)));
    return root.child(footer);
  }
}
