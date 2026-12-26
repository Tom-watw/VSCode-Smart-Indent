'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { matchDrop, trackInternalDrops } = require('../src/drag');

const source = { start: 9, text: ' 😃\r\n\tf();' };
const size = source.text.length;
const end = source.start + size;
const insert = rangeOffset => ({ rangeOffset, rangeLength: 0, text: source.text });
const remove = { rangeOffset: source.start, rangeLength: size, text: '' };

test('move offsets use UTF-16 and CRLF, independent of event order', () => {
  for (const to of [0, 3, end + 1, end + 20]) {
    const expected = to < source.start ? to : to - size;
    assert.equal(matchDrop(source, [insert(to), remove]), expected);
    assert.equal(matchDrop(source, [remove, insert(to)]), expected);
    assert.equal(matchDrop(source, [insert(to)]), to);
  }
});

test('only copies can drop immediately beside the selected text', () => {
  for (const to of [source.start, end]) {
    assert.equal(matchDrop(source, [insert(to), remove]), undefined);
    assert.equal(matchDrop(source, [insert(to)]), to);
  }
  assert.equal(matchDrop(source, [insert(end - 1)]), undefined);
  assert.equal(matchDrop(source, [insert(end - 1), remove]), undefined);
});

test('reject typing, replacements, different source ranges and unrelated edits', () => {
  for (const edits of [[], [remove], [{ ...insert(0), text: 'x' }],
    [{ ...insert(0), rangeLength: 2 }], [insert(0), { ...remove, rangeOffset: 2 }],
    [insert(0), insert(5)], [remove, insert(0), insert(end)]]) {
    assert.equal(matchDrop(source, edits), undefined);
  }
});

// Deliver the same document change followed by the destination selection
// as the editor's DragAndDropCommand. Only selection offsets are needed here.
function fixture(enabled = true) {
  const events = {};
  const drops = [];
  class Range {
    constructor(start, end) { this.start = start; this.end = end; }
    get isEmpty() { return this.start === this.end; }
    isEqual(r) { return this.start === r.start && this.end === r.end; }
  }
  const doc = {
    version: 1, positionAt: n => n, offsetAt: n => n,
    value: 'a'.repeat(source.start) + source.text + 'xyz',
    getText(r) { return this.value.slice(r.start, r.end); }
  };
  const editor = { document: doc, selection: new Range(source.start, end),
    get selections() { return [this.selection]; } };
  const vscode = {
    Range, TextEditorSelectionChangeKind: { Keyboard: 1 },
    window: {
      activeTextEditor: editor,
      onDidChangeActiveTextEditor: f => events.active = f,
      onDidChangeTextEditorSelection: f => events.selected = f
    },
    workspace: {
      onDidChangeTextDocument: f => events.changed = f,
      getConfiguration: () => ({ get: key => key !== 'indentOnDrop' || enabled })
    }
  };
  trackInternalDrops(vscode, async (_, range, text) => drops.push([range.start, text]));
  function change(copy, reason) {
    doc.value = source.text + (copy ? doc.value : doc.value.slice(0, source.start) + 'xyz');
    doc.version++;
    events.changed({ document: doc, contentChanges: copy ? [insert(0)] : [remove, insert(0)], reason });
  }
  function select(start, kind) {
    editor.selection = new Range(start, start + size);
    events.selected({ textEditor: editor, kind });
  }
  return { doc, drops, change, select, events };
}

test('move and Ctrl-copy wait for the inserted selection and only run once', () => {
  for (const copy of [true, false]) {
    const f = fixture();
    f.change(copy);
    assert.deepEqual(f.drops, []);
    f.select(0);
    f.select(0);
    assert.deepEqual(f.drops, [[0, source.text]]);
  }
});

test('an intermediate caret notification can precede the selected drop range', () => {
  for (const copy of [false, true]) {
    const f = fixture();
    f.change(copy);
    f.select(2);
    assert.deepEqual(f.drops, []);
    f.select(0);
    assert.deepEqual(f.drops, [[0, source.text]]);
  }
});

test('ignore undo, redo, typing, changed focus, stale versions, wrong selection and disabled drops', () => {
  for (const action of ['undo', 'redo', 'type', 'blur', 'stale', 'other', 'disabled']) {
    const f = fixture(action !== 'disabled');
    f.change(false, { undo: 1, redo: 2 }[action]);
    if (action === 'blur') f.events.active(undefined);
    if (action === 'stale') f.doc.version++;
    f.select(action === 'other' ? 1 : 0, action === 'type' ? 1 : undefined);
    assert.deepEqual(f.drops, [], action);
  }
});
