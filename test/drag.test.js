'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { matchDrop, trackInternalDrops } = require('../src/drag');
const { DropPlan, indentEdits } = require('../src/dropPlan');
const { planPaste } = require('../src/indent');

const source = { start: 9, text: ' 😃\r\n\tf();' };
const size = source.text.length;
const end = source.start + size;
const insert = rangeOffset => ({ rangeOffset, rangeLength: 0, text: source.text,
  range: { start: { line: 0, character: rangeOffset } } });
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
    languageId: 'cpp', lineAt: () => ({ text: '' }),
    version: 1, positionAt: n => n, offsetAt: n => n,
    value: 'a'.repeat(source.start) + source.text + 'xyz',
    getText(r) { return this.value.slice(r.start, r.end); }
  };
  const editor = { document: doc, options: { tabSize: 4, insertSpaces: true }, selection: new Range(source.start, end),
    get selections() { return [this.selection]; } };
  const vscode = {
    Range, TextEditorSelectionChangeKind: { Keyboard: 1 },
    window: {
      activeTextEditor: editor,
      onDidChangeTextEditorVisibleRanges: f => events.scrolled = f,
      onDidChangeActiveTextEditor: f => events.active = f,
      onDidChangeTextEditorSelection: f => events.selected = f
    },
    workspace: {
      onDidChangeConfiguration: f => events.config = f,
      onDidChangeTextDocument: f => events.changed = f,
      getConfiguration: () => ({ get: key => key !== 'indentOnDrop' || enabled })
    }
  };
  trackInternalDrops(vscode, async (_, range) => drops.push([range.start, doc.getText(range)]));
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

function documentFor(lines, languageId = 'cpp') {
  return {
    version: 1, languageId,
    lineAt(n) {
      assert.ok(n >= 0 && n < lines.length);
      return { text: lines[n], isEmptyOrWhitespace: !/\S/.test(lines[n]) };
    }
  };
}

function prepared(lines, start, end, options, eol = '\n') {
  const source = { start: { line: start, character: 0 },
    end: { line: end, character: lines[end].length } };
  const plan = new DropPlan(lines.slice(start, end + 1).join(eol), options);
  const visible = [{ start: { line: 0 }, end: { line: lines.length - 1 } }];
  const doc = documentFor(lines, options.language);
  Array.from(plan.prepare(doc, source, visible));
  return plan;
}

function applyChanges(original, edits) {
  const lines = original.split('\n');
  for (const { line, start, end, text } of edits.changes) {
    const row = lines[line];
    assert.match(row.slice(start, end), /^[\t ]*$/);
    assert.match(text, /^[\t ]*$/);
    lines[line] = row.slice(0, start) + text + row.slice(end);
  }
  return lines.join('\n');
}

for (const language of ['cpp', 'javascript']) {
  for (const insertSpaces of [true, false]) {
    test(language + ' - precomputed move and copy match a fresh parse, spaces=' + insertSpaces, () => {
      const options = { tabSize: 4, insertSpaces, language, alignToCursor: true };
      const eol = insertSpaces ? '\n' : '\r\n';
      const lines = ['void f() {', '    ', '    call(', '    x);', '  if (x) {',
        '\t\twork();', '    ', '\t  value();', '}', '}'];
      const plan = prepared(lines, 4, 5, options, eol);
      const neverRead = { lineAt() { assert.fail('warm hit read document'); } };
      for (const n of [1, 2, 6, 7, 8]) {
        const row = lines[n];
        for (const column of new Set([0, row.search(/\S/) < 0 ? row.length : row.search(/\S/), row.length])) {
          for (const copy of [true, false]) {
            const before = lines.slice(0, n);
            if (!copy && n > 5) before.splice(4, 2, '');
            const prefix = row.slice(0, column);
            const suffix = row.slice(column);
            const reference = planPaste({ text: plan.text, prefix, suffix, options, preceding: before });
            const edits = plan.resolve(neverRead, null, { line: n, character: column }, copy, options);
            assert.equal(edits.length, reference.text.length);
            const changed = applyChanges(prefix + plan.text.replace(/\r\n/g, '\n') + suffix, edits);
            assert.equal(changed, (reference.replacePrefix ? '' : prefix) +
              reference.text.replace(/\r\n/g, '\n') + suffix);
          }
        }
      }
    });
  }
}

test('an uncommon column reuses syntax, while changed tab settings invalidate layouts', () => {
  const options = { language: 'cpp', tabSize: 4, insertSpaces: true };
  const plan = prepared(['void f() {', '  a();', '    b();'], 2, 2, options);
  const dest = { line: 1, character: 1 };
  const dropped = ['void f() {', '     b(); a();'];
  const range = { start: dest, end: { line: 1, character: 9 } };
  const doc = documentFor(dropped);
  const hit = plan.resolve({ lineAt(n) { assert.equal(n, 1); return doc.lineAt(n); } },
    range, dest, false, options);
  assert.equal(applyChanges(dropped[1], hit), '    b(); a();');
  const cold = plan.resolve(doc, range, dest, false, { ...options, insertSpaces: false });
  assert.equal(applyChanges(dropped[1], cold), '\tb(); a();');
});

test('compact patches leave unmodified text, raw string bytes and trailing spaces untouched', () => {
  const text = 'a  \r\n    b\r\n  \t raw';
  const edits = indentEdits(text, 'x= ', { replacePrefix: false, text: 'a  \r\n      b\r\n  \t raw' });
  assert.deepEqual(edits.changes, [{ line: 1, start: 4, end: 4, text: '  ' }]);
  assert.equal(indentEdits('a', '', { text: 'b', replacePrefix: false }), undefined);
  assert.equal(indentEdits('a', '', { text: 'a\n', replacePrefix: false }), undefined);
});
