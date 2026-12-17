import { div, image } from "gpui-kit";
import { Button, Checkbox, Popup, ScrollHandle, Textarea, TextareaState, TextView, h_flex, v_flex } from "gpui-base";

const corrections = {
  teh:"the", thier:"their", recieve:"receive", seperate:"separate", adn:"and", taht:"that",
  becuase:"because", reithink:"rethink", rigth:"right", wiht:"with", woudl:"would", shoudl:"should",
  doesnt:"doesn't", dont:"don't", wontt:"won't", acheive:"achieve", occured:"occurred", sucess:"success",
  definetly:"definitely", tommorow:"tomorrow", enviroment:"environment", deplyoment:"deployment",
  sugestions:"suggestions", sugggestion:"suggestion", exisiting:"existing", optimial:"optimal",
  develpoment:"development", developement:"development", develoment:"development", improvment:"improvement",
  correciton:"correction", suggesiton:"suggestion", suggesstion:"suggestion",
  functon:"function", accross:"across", shoud:"should", agnet:"agent", tehre:"there", adnroid:"android",
  intutive:"intuitive", seleced:"selected", postion:"position", exisitng:"existing", wroking:"working",
  thsi:"this", freind:"friend", wierd:"weird", untill:"until", alos:"also", usefull:"useful"
};
const ghost = "\u200b";
const formats = [
  ["Heading", "# ", 2, ["h1"]],
  ["To-do list", "- [ ] ", 6, ["todo","task","checkbox","checklist"]],
  ["Bullet list", "- ", 2],
  ["Numbered list", "1. ", 3],
  ["Heading 2", "## ", 3, ["h2"]],
  ["Heading 3", "### ", 4, ["h3"]],
  ["Divider", "---", 3, ["rule"]],
  ["Quote", "> ", 2],
  ["Code block", "```\n\n```", 4],
  ["Image", "", 0],
];
const fenceStart = /^ {0,3}(`{3,}|~{3,})/;
const task = /^([ \t]*[-+*]\s+\[)([ xX])(\]\s+)/;
const taskPrefix = text => text.match(task)?.[0] || "";
const listPrefix = /^([ \t]*)([-+*]|\d+[.)])([ \t]+)(\[[ xX]\][ \t]+)?/;
const markerPrefix = text => text.match(listPrefix)?.[0] || "";
const heading = /^(#{1,6}) /;
const prefixOf = text => markerPrefix(text) || text.match(heading)?.[0] || "";
const imageLine = /^!\[[^\]]*\]\((?:<([^>]+)>|([^\s)]+))\)\s*$/;
let nextEditor = 0;

function structured(line) {
  return fenceStart.test(line) || listPrefix.test(line) || imageLine.test(line) ||
    /^(?:#{1,6} |>|---$|\/|\[(?: |x|X)?\] )/.test(line);
}

function splitBlocks(body) {
  const blocks = [];
  let fence = null, prose = false;
  for (const line of body.split("\n")) {
    const marker = line.match(fenceStart)?.[1];
    if (fence) {
      blocks[blocks.length - 1] += "\n" + line;
      if (marker?.[0] === fence[0] && marker.length >= fence.length &&
          line.trim() === marker) fence = null;
    } else if (prose && !structured(line)) {
      blocks[blocks.length - 1] += "\n" + line;
    } else {
      prose = !structured(line);
      blocks.push(line);
      fence = marker ?? null;
    }
  }
  return blocks;
}

const navigation = ["up","down","shift-up","shift-down","cmd-a","cmd-up","cmd-down","cmd-shift-up","cmd-shift-down"];
const rangeKeys = ["cmd-c","cmd-x","backspace","delete","escape","left","right","shift-left","shift-right"].map(keystroke => ({
  keystroke,context:"HerdrKitNoteSelection",action:"herdr_kit_selection_"+keystroke.replace(/-/g,"_")
}));
const formatKeys = ["cmd-b","cmd-i"];
const listKeys = ["tab","shift-tab"].map(keystroke => ({
  keystroke,context:"HerdrKitNoteList",action:keystroke === "tab" ? "herdr_kit_indent" : "herdr_kit_outdent"
}));
const binding = keystroke => ({keystroke, context:"HerdrKitNoteBody", action:"herdr_kit_note_"+keystroke.replace(/-/g,"_")});
const completion = {keystroke:"tab", action:"herdr_kit_notes_accept", context:"HerdrKitNotesCompletion"};

export default class Editor {
  static bindKeys(cx) {
    cx.bind_keys([completion,...listKeys,...rangeKeys,...navigation.concat(formatKeys).map(binding)]);
  }

  constructor(bodyString, callbacks) {
    this.callbacks = callbacks;
    this.id = "notes-editor-" + ++nextEditor;
    this.nextBlock = 0;
    this.generation = 0;
    this.blocks = splitBlocks(bodyString).map(text => this.block(text));
    this.body = bodyString;
    this.active = this.blocks[0];
    this.editing = !this.active.text;
    this.scroll = ScrollHandle.new();
    this.undo = [];
    this.redo = [];
    this.menuIndex = 0;
    this.formatScroll = ScrollHandle.new();
  }

  get input() { return this.active.input; }

  block(text) {
    const input = TextareaState.new({value:text.slice(prefixOf(text).length)});
    const block = {id:this.id + "-" + ++this.nextBlock,text,input};
    input.set_auto_grow(1,80);
    input.on("focus", (_,cx) => {
      if (this.released) return;
      if (this.active !== block) {
        this.dismiss();
        this.clearRange();
        this.active = block;
        this.column = this.contextMenu = null;
        this.menuIndex = 0;
      }
      this.positioned = this.editing = this.inputFocused = true;
      cx?.notify();
    });
    input.on("blur", (_,cx) => {
      if (this.released || this.active !== block) return;
      this.inputFocused = false;
      this.dismiss();
      cx.notify();
    });
    input.on("change", (_,cx) => {
      if (this.active !== block || this.syncing) return;
      this.inputChanged(cx);
      this.rememberCaret();
    });
    input.on("paste_other", (_,cx) => this.importImage("clipboard",cx,block));
    return block;
  }

  resetBlocks(body) {
    this.dismiss();
    const old = this.blocks;
    this.range = null;
    this.blocks = splitBlocks(body).map(text => this.block(text));
    this.active = this.blocks[0];
    for (const block of old) block.input.release();
  }

  resume(cx) {
    this.hideFormats = true;
    if (this.positioned || this.editing) this.focus();
    else {
      const last = this.blocks[this.blocks.length-1];
      if (imageLine.test(last.text)) {
        this.active = last;
        this.replaceBlock([last.text,""],1,0,cx);
      } else this.activate(last,last.text.length,cx);
    }
    cx.notify();
  }

  focus() {
    this.positioned = true;
    this.editing = true;
    this.input.focus();
  }

  offset(block = this.active) {
    let start = 0;
    for (const current of this.blocks) {
      if (current === block) break;
      start += current.text.length + 1;
    }
    return start;
  }

  bounds() {
    if (!this.range) return this.input.selected_range();
    const {anchor,head} = this.range;
    return {start:Math.min(anchor,head),end:Math.max(anchor,head)};
  }

  clearRange() {
    if (!this.range) return;
    this.range = null;
    for (const block of this.blocks) {
      const end = block.input.selected_range().end;
      block.covered = false;
      block.input.set_selected_range({start:end,end});
    }
  }

  selectRange(anchor,head,cx,drag = false) {
    this.dismiss();
    this.contextMenu = null;
    this.range = {anchor,head};
    const {start,end} = this.bounds();
    let offset = 0;
    for (const block of this.blocks) {
      const left = offset + prefixOf(block.text).length;
      const clamp = pos => Math.min(block.input.value().length,Math.max(0,pos-left));
      block.covered = start <= left && end >= offset + block.text.length && start < end;
      block.input.set_selected_range({start:clamp(start),end:clamp(end)});
      offset += block.text.length + 1;
    }
    if (!drag) this.focus();
    cx.notify();
  }

  atOffset(pos, cx) {
    for (const block of this.blocks) {
      if (pos <= block.text.length) return this.activate(block,pos,cx);
      pos -= block.text.length + 1;
    }
    const last = this.blocks[this.blocks.length-1];
    this.activate(last,last.text.length,cx);
  }

  replaceRange(value, caret, cx) {
    const previous = this.snapshot();
    this.resetBlocks(value);
    this.atOffset(caret,cx);
    this.commit(cx,previous);
  }

  vertical(chord,cx) {
    const up = chord.endsWith("up"), extend = chord.includes("shift");
    const {start,end} = this.bounds();
    const base = this.range ? 0 : this.offset() + prefixOf(this.active.text).length;
    const reversed = this.range?.head === start && this.range?.anchor === end;
    const anchor = base + (reversed ? end : start);
    const head = base + (reversed ? start : end);
    const lines = this.body.split("\n");
    const index = this.body.slice(0,head).split("\n").length - 1;
    const here = head ? this.body.lastIndexOf("\n",head-1)+1 : 0;
    const column = this.column ?? Math.max(0,head-here-prefixOf(lines[index]).length);
    const target = index + (up ? -1 : 1);
    let pos = up ? 0 : this.body.length;
    if (!chord.startsWith("cmd-") && lines[target] != null) {
      const line = lines[target];
      const left = up ? here-line.length-1 : here+lines[index].length+1;
      pos = left + Math.min(line.length,prefixOf(line).length+column);
      if (/[\uDC00-\uDFFF]/.test(this.body[pos] || "")) pos--;
    }
    if (extend) this.selectRange(anchor,pos,cx);
    else this.atOffset(pos,cx);
    this.column = column;
    if (!extend) this.scroll.scroll_to_item(this.blocks.indexOf(this.active));
  }

  capture(text,cx) {
    if (this.range) this.atOffset(this.range.head,cx);
    const append = !this.positioned;
    if (append) this.resume(cx);
    this.dismiss();
    if (append && this.active.text) text = "\n"+text;
    const end = this.input.selected_range().end;
    this.input.set_selected_range({start:end,end});
    this.insert(text,cx);
  }

  selection() {
    if (this.range) return this.body.slice(this.bounds().start,this.bounds().end);
    const { start, end } = this.input.selected_range();
    return this.input.value().slice(start, end).replace(ghost,"");
  }

  release() {
    this.dismiss();
    this.released = true;
    for (const block of this.blocks) block.input.release();
    this.scroll.release();
    this.formatScroll.release();
  }

  sourceRange() {
    const { start, end } = this.input.selected_range();
    if (this.range) return {start:0,end:0};
    const offset = prefixOf(this.active.text).length;
    return { start:start + offset, end:end + offset };
  }

  insert(text, cx) {
    if (this.range) {
      const {start,end} = this.bounds();
      return this.replaceRange(this.body.slice(0,start)+text+this.body.slice(end),start+text.length,cx);
    }
    const { start, end } = this.sourceRange();
    const value = this.active.text.slice(0, start) + text + this.active.text.slice(end);
    const pieces = splitBlocks(value);
    const cursor = start + text.length;
    let index = 0;
    let offset = cursor;
    while (index < pieces.length - 1 && offset > pieces[index].length) {
      offset -= pieces[index++].length + 1;
    }
    this.replaceBlock(pieces, index, offset, cx);
  }

  activate(block, offset, cx, selectionEnd = offset) {
    this.dismiss();
    this.clearRange();
    this.column = this.contextMenu = null;
    this.active = block;
    this.editing = true;
    this.menuIndex = 0;
    this.syncing = true;
    const prefix = prefixOf(block.text);
    const value = block.text.slice(prefix.length);
    if (this.input.value() !== value) this.input.set_value(value);
    const clamp = i => Math.max(0, Math.min(i,block.text.length) - prefix.length);
    this.input.set_selected_range({ start:clamp(offset), end:clamp(selectionEnd) });
    this.syncing = false;
    this.focus();
    this.rememberCaret();
    cx.notify();
  }

  snapshot() {
    return { body: this.body, index: this.blocks.indexOf(this.active), ...this.sourceRange() };
  }

  commit(cx, previous) {
    this.dismiss();
    const body = this.blocks.map(block => block.text).join("\n");
    if (body !== this.body) {
      if (previous) {
        this.undo.push(previous);
        if (this.undo.length > 100) this.undo.shift();
        this.redo.length = 0;
      }
      this.body = body;
      this.callbacks.change(body, cx);
    }
    cx.notify();
  }

  restore(from, to, cx) {
    const previous = from.pop();
    if (!previous) return;
    to.push(this.snapshot());
    this.resetBlocks(previous.body);
    const target = this.blocks[previous.index] ?? this.blocks[0];
    this.activate(target, previous.start, cx, previous.end);
    this.commit(cx);
  }

  replaceBlock(pieces, index, offset, cx, selectionEnd = offset) {
    const previous = this.snapshot();
    const at = previous.index;
    const blocks = [this.active, ...pieces.slice(1).map(text => this.block(text))];
    this.active.text = pieces[0];
    this.blocks.splice(at, 1, ...blocks);
    this.activate(blocks[index], offset, cx, selectionEnd);
    this.commit(cx, previous);
  }

  inputChanged(cx) {
    if (this.syncing) return;
    this.column = this.contextMenu = null;
    if (this.range) {
      const old = this.active.text.slice(prefixOf(this.active.text).length);
      const next = this.input.value();
      const {start,end} = this.bounds();
      const base = this.offset()+prefixOf(this.active.text).length;
      const left = Math.max(0,Math.min(old.length,start-base));
      const right = Math.max(left,Math.min(old.length,end-base));
      const inserted = next.slice(left,Math.max(left,next.length-(old.length-right)));
      this.syncing = true;
      this.input.set_value(old);
      this.syncing = false;
      return this.insert(inserted,cx);
    }
    const choice = this.choices()[this.menuIndex];
    this.dismiss();
    this.hideFormats = false;
    const old = this.active.text;
    const prefix = prefixOf(old);
    let value = prefix + this.input.value();
    if (old === value) return;
    if (this.quickMarker && old === this.quickMarker) {
      this.quickMarker = "";
      if (value === old+" ") {
        this.syncing = true;
        this.input.set_value("");
        this.syncing = false;
        return;
      }
      if ((old === "* " && value === "* *") || (/^\d+\. $/.test(old) && /^\d+\. \d$/.test(value))) {
        const literal = old.trimEnd()+value.slice(old.length);
        this.replaceBlock([literal],0,literal.length,cx);
        return;
      }
    }
    if (!prefix && /(?:^|\n)(?:\*|\d+\.)$/.test(value) && value.slice(0,-1) === old) {
      const blocks = splitBlocks(value+" ");
      this.quickMarker = blocks[blocks.length-1];
      this.replaceBlock(blocks,blocks.length-1,this.quickMarker.length,cx);
      return;
    }
    if (this.callbacks.correct?.() && this.atEnd() && value.slice(0,-1) === old && !fenceStart.test(old)) {
      const match = value.match(/(?:^|\s)([A-Za-z]+)([ .,!?;:])$/);
      const word = match?.[1];
      const fix = word && corrections[word.toLowerCase()];
      if (typeof fix === "string" && word !== word.toUpperCase() && !((old.match(/`/g)?.length || 0) % 2)) {
        const corrected = word[0] === word[0].toUpperCase() ? fix[0].toUpperCase()+fix.slice(1) : fix;
        value = value.slice(0,-word.length-1) + corrected + match[2];
        this.syncing = true;
        this.input.set_value(value.slice(prefix.length));
        const caret = value.length - prefix.length;
        this.input.set_selected_range({start:caret,end:caret});
        this.syncing = false;
      }
    }
    const { end } = this.sourceRange();
    if (!prefix && /^\[( |x|X)?\] $/.test(value)) {
      this.replaceBlock([value.toLowerCase() === "[x] " ? "- [x] " : "- [ ] "],0,6,cx);
      return;
    }
    if (prefixOf(value) !== prefix && !value.includes("\n")) {
      this.replaceBlock([value],0,end,cx);
      return;
    }
    // Herdr emits change then submit for one Return. Only change owns line breaks.
    if (structured(old) && !fenceStart.test(value) && value[end - 1] === "\n" && !old.includes("\n") &&
        value.split("\n").length === 2 && old.startsWith(value.slice(0, end - 1)) &&
        old.endsWith(value.slice(end))) {
      if (choice) this.choose(choice,cx);
      else this.splitAt(value.slice(0,end-1), value.slice(end),cx);
      return;
    }
    const pieces = splitBlocks(value);
    if (pieces.length > 1) {
      let index = 0;
      let offset = end;
      while (index < pieces.length - 1 && offset > pieces[index].length) {
        offset -= pieces[index++].length + 1;
      }
      this.replaceBlock(pieces, index, offset, cx);
      return;
    }
    const previous = this.snapshot();
    this.active.text = value;
    if (value.startsWith("/")) this.formatScroll.scroll_to_item(0);
    this.menuIndex = 0;
    this.commit(cx, previous);
    this.schedule(cx);
  }

  showHint(text, context) {
    this.hint = text;
    this.hintKey = context.key;
    if (!this.input.tokens) return;
    const value = this.input.value(), start = value.length;
    this.syncing = true;
    try {
      this.input.set_value({text:value + ghost,tokens:[{range:{start,end:start+1},
        token:{id:"completion",text:ghost,label:text}}]});
      this.input.set_selected_range({start,end:start});
    } finally { this.syncing = false; }
  }

  dismiss() {
    if (this.hint && this.input.tokens && !this.released) {
      const range = this.input.tokens().find(t => t.token.id === "completion")?.range;
      if (range) {
        const value = this.input.value(), selection = this.input.selected_range();
        const pos = i => i > range.start ? i-1 : i;
        this.syncing = true;
        try {
          this.input.set_value(value.slice(0,range.start)+value.slice(range.end));
          this.input.set_selected_range({start:pos(selection.start),end:pos(selection.end)});
        } finally { this.syncing = false; }
      }
    }
    this.generation++;
    this.hint = "";
    this.warning = "";
  }

  atEnd() {
    const {start,end} = this.input.selected_range();
    return start === end && end === this.input.value().length - (this.hint && this.input.tokens ? 1 : 0);
  }

  schedule(cx, immediate = false) {
    this.dismiss();
    const prefix = this.input.value().split("\n").pop();
    if (prefix.trim().length < 5 || prefix.startsWith("/") || fenceStart.test(prefix) || !this.atEnd()) return;
    const context = this.callbacks.context?.();
    if (!context) return;
    const generation = this.generation;
    const valid = () => generation === this.generation && !this.released && this.atEnd() &&
      this.callbacks.context()?.key === context.key;
    const partial = prefix.match(/(?:^|\s)([a-zA-Z]{3,})$/)?.[1];
    if (partial && !prefix.includes("`")) {
      const start = this.offset() + prefixOf(this.active.text).length + this.input.value().length - prefix.length;
      const prior = this.body.slice(Math.max(0,start-6000),start);
      const candidates = prior.match(/[A-Za-z]{5,}/g) || [];
      const word = candidates.reverse().find(word => word.length > partial.length &&
        word.toLowerCase().startsWith(partial.toLowerCase()));
      if (word) {
        this.showHint(word.slice(partial.length),context);
        cx.notify();
        return;
      }
    }
    const words = prefix.match(/[a-z0-9]+/gi)?.slice(-3);
    if (words?.length >= 2) {
      const phrase = words.join(" ").toLowerCase();
      const end = this.offset()+this.active.text.length-prefix.length;
      const history = this.body.slice(Math.max(0,end-6000),end);
      const index = history.toLowerCase().lastIndexOf(phrase);
      if (index >= 0 && prefix.trimEnd().toLowerCase().endsWith(phrase)) {
        const rest = history.slice(index+phrase.length).match(/^ +[a-zA-Z][a-zA-Z0-9 '-]{1,54}/)?.[0];
        if (rest) {
          this.showHint((prefix.endsWith(" ") ? "" : " ") + rest.trim(),context);
          cx.notify();
          return;
        }
      }
    }
    cx.timer.after(immediate ? 0 : context.delay ?? 100, cx => {
      if (!valid()) return;
      if (this.busy) { this.queued = valid; return; }
      this.busy = true;
      cx.spawn(async cx => {
        try {
          const preceding = this.blocks.slice(0,this.blocks.indexOf(this.active)).map(b => b.text);
          const note = [...preceding,...this.input.value().split("\n").slice(0,-1)].join("\n").slice(-1500);
          const tail = prefix.slice(-500);
          let text = await this.callbacks.suggest({...context, note, prefix:tail});
          if (!valid()) return;
          if (text.toLowerCase().startsWith(tail.trim().toLowerCase())) text = text.slice(tail.trim().length).trim();
          if (!text || /^none[.!]?$/i.test(text)) return;
          this.showHint((/\s$/.test(prefix) || /^[.,;:!?)]/.test(text) ? "" : " ") + text, context);
        } catch {
          if (valid()) this.warning = "Suggestions unavailable · Check Notes settings";
        } finally {
          this.busy = false;
          const queued = this.queued;
          this.queued = null;
          if (queued?.()) this.schedule(cx,true);
          cx.notify();
        }
      });
    });
  }

  choices() {
    if (this.hideFormats) return [];
    const command = this.active.text.match(/^\/([a-z0-9 -]*)$/i);
    if (!command) return [];
    const query = command[1].toLowerCase().replace(/[ -]/g,"");
    return formats.filter(([label,,,aliases=[]]) => [label,...aliases].some(s => s.toLowerCase().replace(/[ -]/g,"").startsWith(query)));
  }

  choose(format, cx) {
    const [label, markup, cursor] = format;
    if (label === "Divider") return this.replaceBlock([markup,""],1,0,cx);
    this.replaceBlock([markup], 0, cursor, cx);
    if (label === "Image") this.importImage("clipboard", cx);
  }

  splitAt(before, after, cx) {
    if (!structured(this.active.text) && !structured(after)) {
      const previous = this.snapshot();
      this.active.text = before + "\n" + after;
      this.syncing = true;
      this.input.set_value(this.active.text);
      const caret = before.length + 1;
      this.input.set_selected_range({start:caret,end:caret});
      this.syncing = false;
      this.commit(cx,previous);
      return;
    }
    const prefix = before.match(listPrefix);
    if (prefix?.[0] === before && !after) {
      const out = prefix[1] ? before.slice(Math.min(2,prefix[1].length)) : "";
      this.replaceBlock([out], 0, out.length, cx);
      return;
    }
    let next = "";
    if (prefix) {
      const [, indent, marker, space, checkbox] = prefix;
      const number = marker.match(/^(\d+)([.)])$/);
      const bullet = number ? Number(number[1]) + 1 + number[2] : marker;
      next = indent + bullet + space + (checkbox ? "[ ] " : "");
    }
    this.replaceBlock([before, next + after], 1, next.length, cx);
  }

  format(chord,cx) {
    this.dismiss();
    const mark = chord === "cmd-b" ? "**" : "*";
    const value = this.range ? this.body : this.input.value();
    const {start,end} = this.bounds();
    const selected = value.slice(start,end);
    if (this.range && selected.includes("\n")) return;
    const remove = start >= mark.length && value.slice(start-mark.length,start) === mark &&
      value.slice(end,end+mark.length) === mark;
    const left = value.slice(0,remove ? start-mark.length : start) + (remove ? "" : mark);
    const next = left + selected + (remove ? "" : mark) + value.slice(remove ? end+mark.length : end);
    const prefix = this.range ? "" : prefixOf(this.active.text);
    const offset = prefix.length + left.length;
    if (this.range) {
      this.replaceRange(next,offset,cx);
      this.selectRange(offset,offset+selected.length,cx);
    } else this.replaceBlock([prefix+next],0,offset,cx,offset+selected.length);
  }

  rememberCaret() {
    this.lastCaret = {block:this.active,...this.input.selected_range()};
  }

  keyReleased(event,cx) {
    const chord = event.keystroke;
    const handled = this.handledArrow;
    this.handledArrow = null;
    if (!this.inputFocused) return;
    // Native text fields can consume Up/Down before the row sees key-down.
    if (handled !== chord && /^(shift-)?(up|down)$/.test(chord)) {
      const up = chord.endsWith("up");
      const value = this.input.value();
      const current = this.input.selected_range();
      const prior = this.lastCaret?.block === this.active ? this.lastCaret : current;
      const pos = up ? prior.start : prior.end;
      const edge = up ? !value.slice(0,pos).includes("\n") : !value.slice(pos).includes("\n");
      const movedWithin = current.start !== pos && current.start > 0 && current.start < value.length;
      if (this.range || this.choices().length || (edge && !movedWithin)) {
        if (!this.range) this.input.set_selected_range({start:pos,end:pos});
        this.key(event,cx);
        this.handledArrow = null;
      } else this.column = null;
    }
    this.rememberCaret();
  }

  extendDrag(block,cx) {
    const from = this.dragBlock;
    if (!from || from === block) return;
    const forward = this.offset(from) < this.offset(block);
    const selected = from.input.selected_range();
    const anchor = this.range?.anchor ?? this.offset(from)+prefixOf(from.text).length+
      (forward ? selected.start : selected.end);
    const head = this.offset(block)+(forward ? block.text.length : prefixOf(block.text).length);
    if (this.range?.head !== head) this.selectRange(anchor,head,cx,true);
  }

  pointerMove(event,cx) {
    const {x,y} = event.local_position;
    const inside = x >= 0 && y >= 0 && x < event.bounds.width && y < event.bounds.height;
    if (event.pressed_button !== "left") {
      this.dragBlock = null;
      this.pointerInside = inside;
      return;
    }
    // The native textarea can capture the entire drag, including its first press.
    if (!this.dragBlock && this.pointerInside && this.inputFocused) {
      this.dragBlock = this.active;
      this.clearRange();
    }
    if (!this.dragBlock || !inside) return;
    let remaining = y + this.scroll.offset().y - 2;
    for (const block of this.blocks) {
      remaining -= block.height ?? 24;
      if (remaining < 0) {
        this.extendDrag(block,cx);
        break;
      }
    }
  }

  key(event, cx) {
    const chord = event.keystroke;
    if (/^(shift-)?(up|down)$/.test(chord)) this.handledArrow = chord;
    if (!navigation.includes(chord)) this.column = null;
    if (this.contextMenu && chord === "escape") {
      this.contextMenu = null;
      cx.notify();
      cx.stop_propagation();
      return true;
    }
    if (formatKeys.includes(chord)) {
      this.format(chord,cx);
      cx.stop_propagation();
      return true;
    }
    if (this.range && ["left","right","shift-left","shift-right"].includes(chord)) {
      const right = chord.endsWith("right");
      const {anchor,head} = this.range;
      if (chord.startsWith("shift-")) {
        let pos = Math.max(0,Math.min(this.body.length,head+(right ? 1 : -1)));
        if (/[\uDC00-\uDFFF]/.test(this.body[pos] || "")) pos += right ? 1 : -1;
        this.selectRange(anchor,pos,cx);
      } else this.atOffset(right ? this.bounds().end : this.bounds().start,cx);
      cx.stop_propagation();
      return true;
    }
    if (this.range && ["cmd-c","cmd-x","backspace","delete"].includes(chord)) {
      if (chord.startsWith("cmd-")) cx.write_to_clipboard(this.selection());
      if (chord !== "cmd-c") this.insert("",cx);
      cx.stop_propagation();
      return true;
    }
    if (this.range && chord === "escape") {
      this.atOffset(this.range.head,cx);
      cx.stop_propagation();
      return true;
    }
    if (this.range && !navigation.includes(chord) && !["cmd-z","cmd-shift-z","cmd-y"].includes(chord)) return;
    if (this.hint && chord !== "tab" && chord !== "escape") { this.dismiss(); cx.notify(); }
    if (this.hint && (chord === "tab" || chord === "escape")) {
      const text = this.hint;
      this.dismiss();
      if (chord === "tab" && this.atEnd() && this.callbacks.context()?.key === this.hintKey) this.insert(text,cx);
      cx.stop_propagation();
      cx.notify();
      return true;
    }
    if (["left","right","up","down","home","end","escape"].includes(chord)) { this.dismiss(); cx.notify(); }
    const choices = this.range ? [] : this.choices();
    if (choices.length && chord === "escape") {
      this.hideFormats = true;
      cx.notify();
    } else if ((chord === "tab" || chord === "shift-tab") && listPrefix.test(this.active.text)) {
      const old = this.active.text;
      const indent = old.match(listPrefix)[1];
      const text = chord === "tab" ? "  " + old : old.slice(Math.min(2,indent.length));
      if (text === old) return;
      const {start,end} = this.sourceRange();
      const delta = text.length - old.length;
      this.replaceBlock([text],0,start + delta,cx,end + delta);
    } else if (choices.length && chord === "enter") {
      this.choose(choices[this.menuIndex],cx);
    } else if (choices.length && (chord === "up" || chord === "down")) {
      this.menuIndex = (this.menuIndex + choices.length + (chord === "up" ? -1 : 1)) % choices.length;
      this.formatScroll.scroll_to_item(this.menuIndex);
      cx.notify();
    } else if (chord === "cmd-a") {
      this.selectRange(0,this.body.length,cx);
    } else if (navigation.includes(chord)) {
      this.vertical(chord,cx);
    } else if (["left","right"].includes(chord)) {
      const {start,end} = this.input.selected_range();
      const backward = chord === "left";
      if (start !== end || (backward ? start !== 0 : !this.atEnd())) return;
      const next = this.blocks[this.blocks.indexOf(this.active) + (backward ? -1 : 1)];
      if (!next) return;
      this.activate(next,backward ? next.text.length : 0,cx);
    } else if (chord === "cmd-z") {
      this.restore(this.undo, this.redo, cx);
    } else if (chord === "cmd-shift-z" || chord === "cmd-y") {
      this.restore(this.redo, this.undo, cx);
    } else if (chord === "cmd-enter" && taskPrefix(this.active.text)) {
      this.toggleTask(this.active,cx);
    } else if (chord === "cmd-enter") {
      this.replaceBlock([this.active.text, ""], 1, 0, cx);

    } else if (chord === "backspace") {
      const { start, end } = this.input.selected_range();
      const index = this.blocks.indexOf(this.active);
      if (start !== 0 || end !== 0) return;
      if (heading.test(this.active.text)) {
        this.replaceBlock([this.input.value()],0,0,cx);
        cx.stop_propagation();
        return true;
      }
      if (listPrefix.test(this.active.text)) {
        const prefix = this.active.text.match(listPrefix);
        const skip = prefix[1] ? Math.min(2,prefix[1].length) : prefix[0].length;
        this.replaceBlock([this.active.text.slice(skip)],0,0,cx);
        cx.stop_propagation();
        return;
      }
      if (index === 0) return;
      const previous = this.snapshot();
      const above = this.blocks[index - 1];
      const offset = above.text.length;
      above.text += this.active.text;
      const [removed] = this.blocks.splice(index, 1);
      this.activate(above, offset, cx);
      removed.input.release();
      this.commit(cx, previous);
    } else {
      return;
    }
    cx.stop_propagation();
    return true;
  }

  importImage(source, cx, anchor = this.active) {
    this.callbacks.image(source, cx, (relative, insertCx) => {
      if (this.released || !relative || /[\r\n<>]/.test(relative)) return;
      const previous = this.snapshot();
      const index = this.blocks.indexOf(anchor);
      const markup = "![](<" + relative + ">)";
      if (index >= 0 && !anchor.text) {
        anchor.text = markup;
        if (anchor === this.active) {
          const next = this.block("");
          this.blocks.splice(index + 1, 0, next);
          this.activate(next, 0, insertCx);
        }
      } else {
        this.blocks.splice(index < 0 ? this.blocks.length : index + 1, 0, this.block(markup));
      }
      this.commit(insertCx, previous);
    });
  }

  toggleTask(block,cx) {
    const check = block.text.match(task);
    if (!check) return;
    const previous = this.snapshot();
    const offset = check[1].length;
    block.text = block.text.slice(0,offset) + (check[2] === " " ? "x" : " ") + block.text.slice(offset+1);
    this.commit(cx,previous);
  }

  checkbox(block,t) {
    const done = block.text.match(task)[2] !== " ";
    return Checkbox.new(block.id+"-task").checked(done).tab_stop(true).focus(s => s.bg(t.selected)).flex_none().size(22).flex().items_center().justify_center()
      .cursor_pointer().accessibility_label("Task "+block.text.slice(taskPrefix(block.text).length))
      .on_change((_,cx) => { cx.stop_propagation(); this.toggleTask(block,cx); })
      .child(div().size(15).flex().items_center().justify_center().rounded(4).border_1().border_color(done ? t.accent : t.dim)
        .when(done, el => el.bg(t.accent).child(div().text_size(11).text_color(t.background).child("✓"))));
  }

  marker(block,t) {
    if (taskPrefix(block.text)) return this.checkbox(block,t);
    const marker = block.text.match(listPrefix)[2];
    return div().min_w(18).flex_none().text_color(t.muted).line_height("22px")
      .child(/^\d/.test(marker) ? marker : "•");
  }

  readBlock(block, t) {
    const row = h_flex().gap(6).items_start().w_full().min_w(0);
    const attachment = block.text.match(imageLine);
    const relative = attachment?.[1] ?? attachment?.[2];
    const path = relative && this.callbacks.imagePath(relative);
    if (path) {
      return row.child(Button.new(block.id+"-preview").tab_stop(true).focus(s => s.bg(t.selected)).accessibility_label("Preview attached image").cursor_pointer()
        .on_click((_event, cx) => {
          cx.stop_propagation();
          this.callbacks.preview(relative, cx);
        })
        .child(image(path).w(260).h(156).rounded(4)));
    }

    const check = block.text.match(task);
    const plain = block.text.slice(prefixOf(block.text).length);
    let markdown = heading.test(block.text) ? plain : structured(block.text) ? block.text : block.text.replace(/([^\n ])\n(?=[^\n])/g,"$1  \n");
    if (markerPrefix(block.text)) {
      row.child(this.marker(block,t));
      if (check && check[2] !== " ") row.text_color(t.dim).line_through();
      markdown = block.text.slice(markerPrefix(block.text).length);
    }
    if (plain && !/[*_`~\[<>]|^---|^\s*\d+\./m.test(plain))
      return row.child(div().flex_1().min_w(0).child(plain));
    if (!fenceStart.test(markdown)) {
      markdown = markdown.replace(/\[\[([^\]\r\n]+)\]\]/g, (_, title) => {
        const label = title.replace(/([\\\[*_`])/g, "\\$1");
        const target = encodeURIComponent(title).replace(/\(/g, "%28").replace(/\)/g, "%29");
        return "[" + label + "](herdr-note:" + target + ")";
      });
    }
    return row.child(markdown.trim()
      ? TextView.markdown(block.id + "-markdown", markdown).raw_html(false).scrollable(false)
        .flex_1().min_w(0).text_size(14).line_height("22px").on_link_click((url, cx) => {
          if (url.startsWith("herdr-note:")) {
            let title;
            try { title = decodeURIComponent(url.slice("herdr-note:".length)); }
            catch (_) { return; }
            this.callbacks.link(title, cx);
          } else if (/^(https?:|mailto:)/i.test(url)) {
            cx.open_url(url);
          }
        })
      : div().h(22).w_full());
  }

  selectionMenu(t,field) {
    const {text,dest,point} = this.contextMenu;
    const menu = v_flex().id(this.id+"-selection").role("menu").w(218).p(5).rounded(8).shadow_lg()
      .bg(t.popover).border_1().border_color(t.border)
      .on_mouse_down_out((_,cx) => { this.contextMenu = null; cx.notify(); });
    const item = (name,label,action) => menu.child(Button.new(this.id+"-"+name).role("menu_item")
      .flex().items_center().justify_start().text_left().h(30).px(8).rounded(5).cursor_pointer()
      .hover(s => s.bg(t.hover)).focus(s => s.bg(t.selected)).accessibility_label(label).child(label)
      .on_click((_,cx) => {
        this.contextMenu = null;
        cx.stop_propagation();
        action(cx);
        cx.notify();
      }));
    if (text && dest) item("send","Insert into active agent",cx => this.callbacks.send(dest,text,cx));
    if (text) item("copy","Copy selection",cx => cx.write_to_clipboard(text));
    item("all","Select all",cx => this.selectRange(0,this.body.length,cx));
    const trigger = div().w(1).h(1);
    return field.child(Popup.new(this.id+"-context",trigger).absolute()
      .left(point?.x || 0).top(point?.y || 0).anchor("top_left").content(menu));
  }

  render(t) {
    const choices = this.range ? [] : this.choices();
    return v_flex().id(this.id).flex_1().w_full().min_w(0).min_h(0).overflow_y_scrollbar()
      .on_key_up((event,cx) => this.keyReleased(event,cx))
      .on_window_mouse_move((event,cx) => this.pointerMove(event,cx))
      .on_window_mouse_up("left",(event,cx) => {
        if (this.dragBlock && this.range) this.selectRange(this.range.anchor,this.range.head,cx,true);
        this.dragBlock = null;
        const point = event.local_position;
        this.pointerInside = Boolean(point && point.x >= 0 && point.y >= 0 && point.x < event.bounds.width && point.y < event.bounds.height);
        if (this.inputFocused) this.rememberCaret();
      })
      .track_scroll(this.scroll).px(4).py(2)
      .on_drop((event, cx) => {
        const anchor = this.active;
        for (const path of event.paths) this.importImage(path, cx, anchor);
      })
      .children(this.blocks.map(block => {
        const display = block.text;
        const active = this.active === block;
        const input = block.input;
        const indent = display.match(listPrefix)?.[1].length || 0;
        const level = display.match(heading)?.[1].length;
        const size = level ? [0,21,18,16][level] || 14 : 14;
        const height = Math.max(22,size+7)+"px";
        const style = el => el.text_size(size).line_height(height).when(Boolean(level), node => node.font_semibold());
        const row = style(v_flex().id(block.id).w_full().flex_shrink_0().py(1))
          .on_mouse_down("right",(event,cx) => {
            if (!this.range && !active) input.focus();
            this.dismiss();
            this.contextMenu = {block,text:this.selection(),dest:this.callbacks.destination?.(),point:event.local_position};
            cx.stop_propagation();
            cx.notify();
          })
          .on_mouse_down("left",() => {
            this.clearRange();
            this.column = null;
            this.dragBlock = block;
          })
          .on_size_change(size => { block.height = size.height; })
          .when(Boolean(this.range && block.covered && !active), el => el.bg(t.selection))
          .on_mouse_move((event,cx) => {
            if (event.pressed_button === "left") this.extendDrag(block,cx);
          })
          .when(Boolean(markerPrefix(display)), el => el.pl(Math.min(80,indent*9)))
          .when(/^#{1,6} /.test(display) && block !== this.blocks[0], el => el.pt(8));
        const rich = imageLine.test(display) || fenceStart.test(display) || /^(?:>|---$)|\[.+?\]\(|\[\[|\*\*.+?\*\*|`.+?`/.test(display);
        if (rich && !(active && this.editing)) {
          return row.role("button").accessibility_label("Edit "+(block.text.slice(0,64) || "empty line"))
            .tab_stop(true).focus(s => s.bg(t.hover))
            .on_key_down((event,cx) => {
              if (event.key === "enter" || event.key === "space") {
                this.activate(block,block.text.length,cx);
                cx.stop_propagation();
              }
            }).cursor_pointer().on_click((_event, cx) => this.activate(block, block.text.length, cx))
            .child(this.readBlock(block, t));
        }
        // GPUI handles focus traversal before raw Tab events reach the pane.
        row.key_context("HerdrKitNoteBody");
        for (const chord of navigation.concat(formatKeys)) row.on_action(binding(chord).action, (_,cx) => this.key(binding(chord),cx));
        const field = row.on_key_down((event, cx) => {
          if (this.active === block && this.inputFocused && !["tab","shift-tab"].includes(event.keystroke)) this.key(event, cx);
        })
          .relative()
          .when(!this.body, el => el.child(div().absolute().left(1).top(1).text_color(t.dim).child("Start writing or type / for blocks")))
          .child(h_flex().w_full().min_w(0).items_start().gap(6)
            .when(Boolean(active && this.range), el => {
              el.id(block.id+"-selection-keys").key_context("HerdrKitNoteSelection");
              for (const key of rangeKeys) el.on_action(key.action, (_,cx) => this.key(key,cx));
              return el;
            })
            .when(!(active && (this.hint || this.range)) && Boolean(markerPrefix(display)), el => {
              el.id(block.id+"-list").key_context("HerdrKitNoteList");
              for (const key of listKeys) el.on_action(key.action, (_,cx) => {
                if (!this.key(key,cx)) window.focus_prev();
              });
              return el;
            })
            .when(Boolean(active && this.hint), el => el.id(block.id+"-completion").key_context(completion.context)
              .on_action(completion.action, (_,cx) => {
                if (this.hint) this.key(completion,cx);
              }))
            .when(Boolean(markerPrefix(display)), el => el.child(this.marker(block,t)))
            .child(style(Textarea.new(input)).accessibility_label("Note body").flex_1().min_w(0).text_color(t.foreground)
              .token(token => div().text_color(t.dim).text_size(size).line_height(height).truncate()
                .max_w(Math.max(24,token.available_width)).child(token.token.label))
              .on_token_click((_,cx) => this.key({keystroke:"tab"},cx))))
          .when(Boolean(active && this.warning), el => el.child(div().absolute().bottom(0).right(0).text_size(11).text_color(t.dim).child(this.warning)));
        if (this.contextMenu?.block === block) return this.selectionMenu(t,field);
        if (!active || !choices.length) return field;
        const menu = v_flex().id(block.id+"-formats").role("list_box").accessibility_label("Block formats").w(216).max_h(286).p(5).gap(2)
          .overflow_y_scrollbar().track_scroll(this.formatScroll).rounded(9).shadow_lg()
          .bg(t.popover).border_1().border_color(t.border)
          .on_mouse_down_out((_,cx) => { this.hideFormats = true; cx.notify(); })
          .children(choices.map((format,index) =>
            Button.new(block.id+"-format-"+index).role("list_box_option").flex().items_center().justify_start().text_left().flex_none()
              .w_full().h(29).px(8).gap(8).rounded(5).cursor_pointer().accessibility_label(format[0])
              .when(index === this.menuIndex, el => el.bg(t.selected).aria_active_descendant())
              .hover(s => s.bg(t.hover)).text_color(t.foreground)
              .child(div().w(24).text_color(t.muted).child(["H1","☐","•","1.","H2","H3","―","❯","<>","▧"][formats.indexOf(format)]))
              .child(format[0]).on_click((_,cx) => { cx.stop_propagation(); this.choose(format,cx); })));
        return Popup.new(block.id+"-picker",field).w_full().anchor("top_left").content(menu);
      }))
      .child(div().id(this.id+"-blank").flex_1().min_h(32).w_full().cursor_text()
        .on_click((_,cx) => this.resume(cx)));
  }
}
