import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import test from "node:test";
import { SourceTextModule, SyntheticModule } from "node:vm";

function element(kind, id) {
  const node = { kind, nodes: [], props: { id } };
  return new Proxy(node, {
    get(target, key, receiver) {
      if (key in target) return target[key];
      return (...args) => {
        if (key === "child") target.nodes.push(args[0]);
        else if (key === "children") target.nodes.push(...args[0]);
        else if (key === "content" || key === "trigger") target.nodes.push(args[0]);
        else if (key === "when") { if (args[0]) args[1](receiver); }
        else if (key === "on_action") (target.props.actions ??= {})[args[0]] = args[1];
        else if (key === "on_mouse_down" && args[0] === "left") target.props.leftDown = args[1];
        else target.props[key] = args.length === 1 ? args[0] : args;
        return receiver;
      };
    },
  });
}

function input({ value }) {
  let text = value, range = { start:0, end:0 };
  const listeners = {};
  return {
    value: () => text,
    set_value(next) { text = next; range = { start:0, end:0 }; },
    selected_range: () => range,
    set_selected_range(next) { range = next; },
    on(event, handler) { listeners[event] = handler; },
    focus() { this.focused = true; listeners.focus?.(); },
    type(next, cx, cursor = next.length) {
      text = next;
      range = { start:cursor, end:cursor };
      listeners.change({},cx);
    },
    set_auto_grow() {},
    release() {},
  };
}

const component = kind => ({ new: id => element(kind,id) });
const theme = () => new Proxy({}, { get: (_,key) => key });
const calls = [];
const stagedPath = "/test/private/stage/payload";
let writeFailure;
let terminal;
const host = {
  async exec(command,args,opts) {
    calls.push({ command,args,opts });
    const value = {
      list: [], stage: { path:stagedPath }, save: { path:"synthetic.md", revision:"2" },
      suggest:" continued", complete:" hosted", discard:{},
    }[args[0] === "--desktop" ? args[1] : args[0]];
    return { code:0, stdout:JSON.stringify(value), stderr:"" };
  },
  async readTextFile() { throw Error("Unexpected chunk"); },
  async writeTextFile(path,text,expected) {
    calls.push({ path,text,expected });
    if (writeFailure) throw writeFailure;
    return null;
  },
  home: () => "/test",
  theme, run(...args) { calls.push(args); }, checking: () => false, nextCommand() {},
  focused: () => terminal && {terminal:terminal.address, selection:terminal.selection},
  spaces: () => [], terminals: () => terminal ? [terminal] : [],
  terminalRows() {return {rows:[{cells:[..."abcde"].map(text => ({text}))}]};}, layout() {},
};
globalThis.localStorage = { getItem: () => null, setItem() {} };

function synthetic(bindings) {
  return new SyntheticModule(Object.keys(bindings), function () {
    for (const [name,value] of Object.entries(bindings)) this.setExport(name,value);
  });
}
const modules = {
  "gpui-kit": synthetic({ View:class {}, div:() => element("div"), image:component("image").new, svg:component("svg").new }),
  "gpui-base": synthetic({
    h_flex:() => element("row"), v_flex:() => element("column"),
    Button:component("Button"), Checkbox:component("Checkbox"), Input:component("Input"),
    Textarea:component("Textarea"), Popover:component("Popover"), Popup:component("Popup"),
    TextView:{ markdown:component("Markdown").new },
    TextareaState:{ new:input }, InputState:{ new:input },
    ScrollHandle:{ new:() => ({ scroll_to_item() {}, release() {} }) },
  }),
  herdr:synthetic(host),
};
const source = async file => new SourceTextModule(await readFile(new URL("../mods/notes/"+file,import.meta.url),"utf8"));
modules["./editor.js"] = await source("editor.js");
const main = await source("main.js");
await main.link(specifier => modules[specifier]);
await main.evaluate();
const Editor = modules["./editor.js"].namespace.default;
const Notes = main.namespace.default;
const cx = {
  notify() {}, stop_propagation() { this.stopped = true; },
  timer:{ after() {} },
};
function find(node, predicate) {
  if (!node?.props) return undefined;
  return predicate(node) ? node : node.nodes.map(child => find(child,predicate)).find(Boolean);
}
function key(name) { return { key:name, keystroke:name }; }

test("renders editor controls and moves the caret between blocks at their edges", () => {
  const editor = new Editor("Intro\n- first\n# Next",{change() {}});
  const original = editor.render(theme());
  assert.equal(original.props.flex_1.length,0);
  editor.activate(editor.blocks[1],7,cx);
  assert.deepEqual(editor.input.selected_range(),{start:5,end:5});
  const field = find(editor.render(theme()),node => node.props.id === editor.active.id &&
    find(node,child => child.kind === "Textarea"));
  field.props.on_key_down(key("right"),cx);
  assert.equal(editor.active.text,"# Next");
  assert.deepEqual(editor.input.selected_range(),{start:0,end:0});
  editor.key(key("left"),cx);
  assert.equal(editor.active.text,"- first");
  editor.input.set_selected_range({start:1,end:4});
  editor.key(key("tab"),cx);
  assert.equal(editor.active.text,"  - first");
  assert.deepEqual(editor.input.selected_range(),{start:1,end:4});
  editor.key(key("cmd-z"),cx);
  assert.equal(editor.active.text,"- first");
  assert.deepEqual(editor.input.selected_range(),{start:1,end:4});
});

test("slash menu exposes the highlighted choice and Escape preserves a literal slash", () => {
  const editor = new Editor("",{change() {}});
  editor.focus();
  editor.input.type("/",cx);
  editor.key(key("down"),cx);
  const rendered = editor.render(theme());
  const list = find(rendered,node => node.props.role === "list_box");
  const option = find(list,node => "aria_active_descendant" in node.props);
  assert.equal(option.props.accessibility_label,"To-do list");
  editor.key(key("enter"),cx);
  assert.equal(editor.body,"- [ ] ");
  const literal = new Editor("",{change() {}});
  literal.input.type("/",cx);
  literal.key(key("escape"),cx);
  literal.input.type("/\n",cx);
  assert.equal(literal.body,"/\n");
});

function notesView() {
  const notes = new Notes();
  Object.assign(notes,{
    notes:[], tabs:[], order:[], folderOrder:[], collapsed:[], drafts:{}, editors:new Map(),
    saveErrors:new Map(), queue:Promise.resolve(), filter:"Notes", writing:{},
    tabScroll:{ scroll_to_item() {} }, listScroll:{ scroll_to_item() {} },
  });
  return notes;
}

test("legacy casing groups folders once and moves use the canonical parent", () => {
  const notes = notesView();
  const a = {id:"a", folder:" projects /Work", title:"A", tags:"", body:""};
  const b = {id:"b", folder:"Projects/work", title:"B", tags:"", body:""};
  notes.notes = [a,b];
  notes.folderOrder = ["Projects","projects/Work","PROJECTS/work"];
  assert.deepEqual(notes.folders(),["Projects","Projects/Work"]);
  const rendered = notes.folderRow(theme(),"Projects/Work",1);
  assert.ok(find(rendered,node => node.props.accessibility_label === "Collapse Work"));
  assert.deepEqual(notes.rows(notes.notes,"").filter(row => row.note).map(row => row.note.id),["a","b"]);
  notes.menuOpen = "folder-create";
  notes.saveFolder("PROJECTS/WORK","",cx);
  assert.match(notes.pickerError,/unused path/);
  notes.pickerError = "";
  notes.pickMode = "move";
  notes.pickInput = { value:() => "projects/Planning" };
  notes.applyPick(a,"",cx);
  assert.equal(a.folder,"Projects/Planning");
  notes.saveFolder("Projects/Delivery","Projects/Work",cx);
  assert.equal(b.folder,"Projects/Delivery");
});

test("picker takes focus after opening and does not steal it after dismissal", () => {
  const notes = notesView();
  const deferred = [];
  const context = {...cx,timer:{ after:(_,callback) => deferred.push(callback) }};
  let trigger = find(notes.picker(theme(),"create","create"),node => node.props.role === "button");
  trigger.props.on_key_down(key("enter"),context);
  deferred.shift()();
  assert.equal(notes.pickInput.focused,true);
  trigger.props.on_key_down(key("enter"),context);
  notes.menuOpen = false;
  deferred.shift()();
  assert.equal(notes.pickInput.focused,undefined);
});

test("save and suggestions stage payloads outside argv and discard failed writes", async () => {
  calls.length = 0;
  const notes = notesView();
  const note = {id:"test", body:"private ".repeat(20000), title:"Note"};
  notes.open(note);
  await notes.save(note);
  assert.deepEqual(calls.map(call => call.args),[["stage"],undefined,["--desktop","save","--file",stagedPath]]);
  assert.equal(calls[1].expected,null);
  assert.equal(JSON.parse(calls[1].text).body,note.body);
  calls.length = 0;
  assert.equal(await notes.editor.callbacks.suggest({provider:"auto", prefix:"private"})," continued");
  assert.deepEqual(calls[2].args,["--desktop","suggest","--file",stagedPath]);
  calls.length = 0;
  assert.equal(await notes.editor.callbacks.suggest({provider:"codex", prefix:"private"})," hosted");
  assert.deepEqual(calls[2].args,["--desktop","complete","--file",stagedPath]);
  calls.length = 0;
  writeFailure = Error("Cannot write stage");
  try {
    await assert.rejects(notes.editor.callbacks.suggest({provider:"codex", prefix:"private"}),/Cannot write stage/);
    assert.deepEqual(calls[2].args,["discard",stagedPath]);
  } finally {
    writeFailure = undefined;
  }
});

test("move and reload a large note through the real helper without a duplicate", async t => {
  const { execFileSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(),"kit notes "));
  const body = "private🍎".repeat(460000);
  const bindings = {
    async exec(command,args) {
      assert.equal(command,"/test/.local/bin/herdr-notes");
      assert.ok(!args.some(a => a.includes("private🍎")));
      const stdout = execFileSync("bin/herdr-notes",args,{
        env:{...process.env,HOME:dir},encoding:"utf8",maxBuffer:8*1024*1024,
      });
      return {code:0,stdout};
    },
    async writeTextFile(path,text,expected) {
      assert.equal(expected,null);
      await writeFile(path,text,{flag:"wx"});
    },
    async readTextFile(path) {
      const part = await readFile(path,"utf8");
      assert.ok(Buffer.byteLength(part)<1024*1024);
      return part;
    },
  };
  t.after(async () => {
    for (const key of Object.keys(bindings)) modules.herdr.setExport(key,host[key]);
    await rm(dir,{recursive:true,force:true});
  });
  for (const [key,fn] of Object.entries(bindings)) modules.herdr.setExport(key,fn);
  const notes = notesView();
  const note = {id:"large",title:"Project",body,folder:"",tags:"",pinned:false,archived:false,trashed:0,revision:null};
  notes.notes.push(note);
  await notes.save(note);
  notes.moveNote(note,"Group",cx);
  await notes.save(note);
  const view = notesView();
  let loaded;
  view.load({...cx,spawn:fn => { loaded = fn(cx); }});
  await loaded;
  assert.equal(view.error,"");
  assert.deepEqual(view.notes.map(n => [n.id,n.folder]),[["large","Group"]]);
  assert.ok(view.notes[0].body === body);
  assert.deepEqual(await readdir(join(dir,".local/share/herdr-notes/requests")),[]);
});

test("one Return adds one line and list continuation keeps the marker", () => {
  const prose = new Editor("Intro",{change() {}});
  prose.input.type("Intro\n",cx);
  assert.equal(prose.body,"Intro\n");
  assert.equal(prose.blocks.length,1);
  prose.input.type("Intro",cx);
  assert.equal(prose.body,"Intro");
  for (const [prefix,next] of [["1. ","2. "],["* ","* "],["- [x] ","- [ ] "]]) {
    const editor = new Editor(prefix+"Item",{change() {}});
    editor.input.type("Item\n",cx);
    assert.equal(editor.body,prefix+"Item\n"+next);
    editor.input.type("\n",cx);
    assert.equal(editor.body,prefix+"Item\n");
  }
});

test("Notes routes Tab to a visible completion before moving focus", t => {
  const moves = [];
  const previous = globalThis.window;
  globalThis.window = {focus_next:() => moves.push("next"), focus_prev:() => moves.push("prev")};
  t.after(() => {globalThis.window = previous;});
  const notes = notesView();
  notes.ready = true;
  notes.open({id:"completion",title:"Test",body:"Run the",folder:"",tags:""});
  const editor = notes.editor;
  const input = editor.input;
  let tokens = [];
  const set = input.set_value.bind(input);
  input.tokens = () => tokens;
  input.set_value = value => {
    tokens = value.tokens ?? [];
    set(value.text ?? value);
  };
  notes.content = () => editor.render(theme());
  editor.focus();
  editor.showHint(" tests", editor.callbacks.context());
  const bindings = [];
  const init = new Notes();
  init.load = () => {};
  init.init({}, {...cx,focus_handle:()=>({}),spawn(){},bind_keys:keys=>bindings.push(...keys)});
  const dispatch = chord => {
    const tree = notes.render();
    // GPUI resolves actions before bubbling raw key events.
    const wrapper = find(tree,node => ["HerdrKitNotesCompletion","HerdrKitNoteList"].includes(node.props.key_context) && find(node,child => child.kind === "Textarea"));
    const binding = bindings.find(b => b.keystroke === chord && b.context === wrapper?.props.key_context);
    if (editor.inputFocused && (editor.hint || editor.active.text.trimStart().startsWith("- "))) {
      assert.ok(binding,"Missing scoped Tab binding");
      wrapper.props.actions[binding.action]({action:binding.action},cx);
      return;
    }
    if (editor.inputFocused) assert.equal(binding,undefined);
    const field = find(tree,node => node !== tree && typeof node.props.on_key_down === "function" &&
      find(node,child => child.kind === "Textarea"));
    field.props.on_key_down(key(chord),cx);
    tree.props.on_key_down(key(chord),cx);
  };
  dispatch("tab");
  assert.deepEqual(moves,[]);
  assert.equal(editor.body,"Run the tests");
  assert.equal(input.value(),"Run the tests");
  assert.deepEqual(input.selected_range(),{start:13,end:13});
  assert.deepEqual(tokens,[]);
  dispatch("tab");
  dispatch("shift-tab");
  assert.deepEqual(moves,["next","prev"]);
  editor.replaceBlock(["- Run"],0,5,cx);
  editor.showHint(" tests",editor.callbacks.context());
  dispatch("tab");
  assert.equal(editor.body,"- Run tests");
  dispatch("tab");
  assert.equal(editor.body,"  - Run tests");
  dispatch("shift-tab");
  assert.equal(editor.body,"- Run tests");
  assert.deepEqual(moves,["next","prev"]);
  editor.inputFocused = undefined;
  editor.showHint(" again",editor.callbacks.context());
  notes.render().props.on_key_down(key("tab"),cx);
  assert.equal(editor.body,"- Run tests again");
  editor.inputFocused = false;
  dispatch("tab");
  assert.deepEqual(moves,["next","prev","next"]);
});

test("vertical arrows keep the column through short rows and list markers", () => {
  const e = new Editor("one\nsecond\n- x\n- third", {change() {}});
  e.activate(e.blocks[2],6,cx);
  e.key(key("up"),cx);
  assert.equal(e.active.text,"- x");
  assert.equal(e.input.selected_range().start,1);
  e.key(key("up"),cx);
  assert.equal(e.input.selected_range().start,8);
  e.key(key("down"),cx);
  e.key(key("down"),cx);
  assert.equal(e.input.selected_range().start,4);
});

test("extend and replace across blocks, then undo without losing Markdown", () => {
  const e = new Editor("first\n- second\n- third",{change() {}});
  e.activate(e.blocks[0],2,cx);
  e.key(key("shift-down"),cx);
  assert.equal(e.selection(),"rst\n- se");
  e.key(key("shift-down"),cx);
  assert.equal(e.selection(),"rst\n- second\n- th");
  e.insert("X",cx);
  assert.equal(e.body,"fiXird");
  e.key(key("cmd-z"),cx);
  assert.equal(e.body,"first\n- second\n- third");
});

test("repeat completions are immediate and local corrections preserve code", () => {
  const e = new Editor("Check the deployment\n- check the dep",{change(){},correct:()=>true,context:()=>({key:"a"})});
  e.activate(e.blocks[1],e.blocks[1].text.length,cx);
  e.schedule(cx);
  assert.equal(e.hint,"loyment");
  e.key(key("tab"),cx);
  assert.equal(e.active.text,"- check the deployment");
  e.input.type("develpoment",cx);
  e.input.type("develpoment ",cx);
  assert.equal(e.input.value(),"development ");
  e.input.type("`teh",cx);
  e.input.type("`teh ",cx);
  assert.equal(e.input.value(),"`teh ");
});

test("selection menu sends only the selection and refuses a changed agent", t => {
  terminal = {address:"t1",program:{agent:true}};
  t.after(()=>{terminal=null;});
  const n = notesView();
  n.open({id:"menu",title:"Test",body:"one\n- two",folder:"",tags:""});
  const e = n.editor;
  e.selectRange(1,7,cx);
  const open = () => {
    const row = find(e.render(theme()),node => node.props.id === e.active.id);
    row.props.on_mouse_down[1]({local_position:{x:4,y:8}},cx);
    return find(e.render(theme()),node => node.props.accessibility_label === "Insert into active agent");
  };
  let pasted;
  const context = {...cx,write_to_clipboard:text=>{pasted=text;}};
  open().props.on_click({},context);
  assert.equal(pasted,"ne\n- t");
  assert.deepEqual(calls.slice(-2),[["pane.focus",{terminal:"t1"}],["terminal.paste"]]);
  const stale = open();
  terminal.address = "t2";
  pasted = null;
  stale.props.on_click({},context);
  assert.equal(pasted,null);
  assert.match(n.error,/changed/);
});

test("terminal capture appends or inserts at the caret and never overwrites selected text", t => {
  terminal = {address:"t1",selection:{start:{row:0,col:3},end:{row:0,col:1}}};
  t.after(()=>{terminal=null;});
  const n = notesView();
  n.open({id:"capture",title:"Test",body:"line",folder:"",tags:""});
  const e = n.editor;
  e.callbacks.change = () => {};
  n.capture("t1",cx);
  assert.equal(e.body,"line\nbcd");
  e.input.set_selected_range({start:0,end:2});
  n.capture("t1",cx);
  assert.equal(e.body,"libcdne\nbcd");
  n.capture("t2",cx);
  assert.equal(e.body,"libcdne\nbcd");
});

test("an input selection survives a redraw only for the menu that opened on it", t => {
  terminal = {address:"t1", selection:{start:{row:0,col:1},end:{row:0,col:3}}};
  t.after(()=>{terminal=null;});
  const n = notesView();
  n.open({id:"draft",title:"Test",body:"line",folder:"",tags:""});
  n.editor.callbacks.change = () => {};
  n.prepareCapture("menu1-t1",cx);
  terminal.selection = null;
  n.capture("menu1-t1",cx);
  assert.equal(n.editor.body,"line\nbcd");
  n.capture("menu1-t1",cx);
  assert.equal(n.editor.body,"line\nbcd");
  terminal.selection = {start:{row:0,col:0},end:{row:0,col:1}};
  n.prepareCapture("menu2-t1",cx);
  terminal.selection = null;
  n.capture("menu3-t1",cx);
  assert.equal(n.editor.body,"line\nbcd");
  let expire;
  terminal.selection = {start:{row:0,col:0},end:{row:0,col:1}};
  n.prepareCapture("menu4-t1",{timer:{after(_,fn){expire=fn;}}});
  terminal.selection = null;
  expire();
  n.capture("menu4-t1",cx);
  assert.equal(n.editor.body,"line\nbcd");
  terminal.selection = {start:{row:0,col:0},end:{row:0,col:1}};
  n.prepareCapture("menu5-t1",cx);
  n.open({id:"other",title:"Other",body:"unchanged",folder:"",tags:""});
  n.capture("menu5-t1",cx);
  assert.equal(n.editor.body,"unchanged");
  assert.match(n.error,/Note changed/);
});

test("a selection private to the input box requires an explicit paste", t => {
  terminal = {address:"t1",selection:null};
  t.after(()=>{terminal=null;});
  const n = notesView();
  n.open({id:"draft",title:"Test",body:"line",folder:"",tags:""});
  n.editor.callbacks.change = () => {};
  let reads=0;
  const context={...cx,read_from_clipboard(){reads++;return "draft text";}};
  n.capture("t1",context);
  assert.equal(reads,0);
  assert.equal(n.editor.body,"line");
  assert.match(n.error,/copy/i);
  n.ready = true;
  find(n.render(theme()),node=>node.props.accessibility_label==="Paste").props.on_click({},context);
  assert.equal(reads,1);
  assert.equal(n.editor.body,"line\ndraft text");
  assert.equal(n.error,"");
  n.note.archived = true;
  n.pasteCapture(context);
  assert.equal(reads,1);
});

test("heading typography matches the editing field and the list marker stays separate", () => {
  const e = new Editor("## Title\n- item",{change(){}});
  const read = find(e.render(theme()),node => node.props.id === e.active.id);
  e.activate(e.active,4,cx);
  assert.equal(e.input.value(),"Title");
  const field = find(e.render(theme()),node => node.kind === "Textarea");
  assert.equal(field.props.text_size,read.props.text_size);
  assert.equal(field.props.line_height,read.props.line_height);
});

test("format shortcuts keep list markers out of the selected span", () => {
  const e = new Editor("- one",{change() {}});
  e.activate(e.active,2,cx,5);
  e.key(key("cmd-b"),cx);
  assert.equal(e.body,"- **one**");
  assert.equal(e.selection(),"one");
  e.key(key("cmd-b"),cx);
  assert.equal(e.body,"- one");
  e.key(key("cmd-i"),cx);
  assert.equal(e.body,"- *one*");
});

test("native fields keep their own caret on focus and never scroll a clicked row", () => {
  const e = new Editor("# Title\n- first\n- second",{change(){}});
  e.scroll.scroll_to_item = () => assert.fail("unexpected scroll");
  const fields = e.blocks.map(block => find(find(e.render(theme()),n => n.props.id === block.id),n => n.kind === "Textarea").props.id);
  assert.equal(new Set(fields).size,3);
  for (const i of [2,0,1,2]) {
    fields[i].set_selected_range({start:2,end:2});
    fields[i].focus();
    assert.equal(e.input,fields[i]);
    assert.equal(e.input.selected_range().start,2);
    assert.equal(find(find(e.render(theme()),n=>n.props.id===e.active.id),n=>n.kind==="Textarea").props.id,fields[i]);
  }
});

test("cross-block selection leaves headings, checkboxes and separate native fields mounted", () => {
  const e = new Editor("# Title\n- [ ] first\n- second",{change(){}});
  e.selectRange(3,24,cx);
  const tree = e.render(theme());
  assert.ok(find(tree,n=>n.kind==="Checkbox"));
  for (const b of e.blocks) {
    const field = find(find(tree,n=>n.props.id===b.id),n=>n.kind==="Textarea");
    assert.equal(field.props.id.value(),b.text.split(" ").at(-1));
  }
  e.key(key("escape"),cx);
  assert.equal(e.body,"# Title\n- [ ] first\n- second");
});

test("right-click on a background tab pins that file without changing notes", () => {
  const n = notesView();
  n.ready=true;
  n.popupFocus={};
  n.notes=["a","b"].map(id=>({id,title:id,body:"body",folder:"",tags:"",pinned:false}));
  for(const note of n.notes) n.open(note);
  const tabs = n.content(theme());
  assert.equal(find(tabs,node=>node.props.id==="notes-tab-pin-a"),undefined);
  const tab = find(tabs,node=>node.props.id==="slot-a");
  tab.props.on_mouse_down[1]({},cx);
  const menu = n.content(theme());
  assert.ok(find(menu,node=>node.props.accessibility_label==="Rename file"));
  find(menu,node=>node.props.accessibility_label==="Pin").props.on_click({},cx);
  assert.equal(n.note.id,"b");
  assert.equal(n.notes[0].pinned,true);
  assert.equal(n.notes[1].pinned,false);
});

test("drag through several list rows and adjust the last character in place", () => {
  const e = new Editor("start\n- one\n- two",{change(){}});
  e.activate(e.active,2,cx);
  const row = index => find(e.render(theme()),node=>node.props.id===e.blocks[index].id);
  row(0).props.leftDown({},cx);
  row(1).props.on_mouse_move({pressed_button:"left"},cx);
  row(2).props.on_mouse_move({pressed_button:"left"},cx);
  assert.equal(e.selection(),"art\n- one\n- two");
  e.key(key("shift-left"),cx);
  assert.equal(e.selection(),"art\n- one\n- tw");
  let copied;
  e.key(key("cmd-c"),{...cx,write_to_clipboard:text=>{copied=text;}});
  assert.equal(copied,e.selection());
  assert.equal(e.blocks.length,3);
  assert.equal(e.input.value(),"start");
});

test("key release crosses rows when the native textarea consumes the press", () => {
  const e = new Editor("- first\n- second\n- third",{change(){}});
  e.activate(e.blocks[1],5,cx);
  e.input.set_selected_range({start:0,end:0});
  e.render(theme()).props.on_key_up(key("up"),cx);
  assert.equal(e.active,e.blocks[0]);
  assert.equal(e.input.selected_range().start,3);
  e.render(theme()).props.on_key_up(key("down"),cx);
  assert.equal(e.active,e.blocks[1]);
  assert.equal(e.input.selected_range().start,3);
  const row = find(e.render(theme()),n=>n.props.id===e.active.id);
  row.props.actions.herdr_kit_note_up({},cx);
  e.render(theme()).props.on_key_up(key("up"),cx);
  assert.equal(e.active,e.blocks[0]);
  e.render(theme()).props.on_key_up(key("down"),cx);
  assert.equal(e.active,e.blocks[1]);
});

test("window-only drag reaches other rows when a text field captures the pointer", () => {
  const e = new Editor("- start\n- middle\n- finish",{change(){}});
  e.activate(e.active,4,cx);
  e.scroll.offset = () => ({x:0,y:15});
  const view = e.render(theme());
  e.blocks.forEach((b,i)=>find(view,n=>n.props.id===b.id).props.on_size_change({height:[32,42,26][i]},cx));
  const move = (y,pressed_button) => view.props.on_window_mouse_move({
    local_position:{x:50,y},bounds:{width:300,height:130},pressed_button
  },cx);
  move(6);
  move(7,"left");
  e.input.set_selected_range({start:2,end:5});
  move(43,"left");
  move(73,"left");
  view.props.on_window_mouse_up[1]({},cx);
  assert.equal(e.selection(),"art\n- middle\n- finish");
  assert.deepEqual(e.blocks[1].input.selected_range(),{start:0,end:6});
  assert.equal(e.dragBlock,null);
  move(15,"left");
  assert.equal(e.selection(),"art\n- middle\n- finish");
});

test("captured reverse drag highlights intermediate rows and one press only moves one row", () => {
  const e = new Editor("- start\n- middle\n- finish",{change(){}});
  e.activate(e.blocks[2],5,cx);
  const view = e.render(theme());
  e.scroll.offset = () => ({x:0,y:0});
  const move = (y,pressed_button) => view.props.on_window_mouse_move({
    local_position:{x:30,y},bounds:{width:300,height:130},pressed_button
  },cx);
  move(66);
  move(65,"left");
  e.input.set_selected_range({start:0,end:3});
  move(10,"left");
  assert.equal(e.selection(),"start\n- middle\n- fin");
  assert.equal(find(e.render(theme()),n=>n.props.id===e.blocks[1].id).props.bg,"selection");
  view.props.on_window_mouse_up[1]({},cx);
  e.key(key("escape"),cx);
  const row = find(e.render(theme()),n=>n.props.id===e.active.id);
  row.props.on_key_down(key("down"),cx);
  e.render(theme()).props.on_key_up(key("down"),cx);
  assert.equal(e.active,e.blocks[1]);
});
