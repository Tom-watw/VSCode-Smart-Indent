'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { LinePasteSwitch } = require('../src/linePaste');

const undo = 1;
const position = (line, character) => ({ line, character });
const caret = position(2, 5);
const insert = (start, text) => ({ range: { start, end: start }, rangeLength: 0, text });
const original = '  abcdef();';
const smart = '        log();  \r\n';
const copied = '\tlog();  \n';
const initial = insert(position(2, 0), smart);
const remove = { range: { start: position(2, 0), end: position(3, 0) }, rangeLength: smart.length, text: '' };
const plain = insert(caret, '    log();  \r\n  ');
const split = ['  abc    log();  ', '  def();'];

function fixture() {
  let rows = [original];
  const doc = { version: 1, lineAt: n => ({ text: rows[n - 2] }) };
  const session = new LinePasteSwitch(doc, caret, copied, smart);
  function event(change, reason, after, now = 100) {
    rows = after;
    doc.version++;
    return session.advance(doc, change, reason, undo, now);
  }
  return { doc, session, event };
}

test('a matching plain-text switch restores original tabs, trailing spaces and displaced prefix once', () => {
  const { event } = fixture();
  assert.equal(event(initial, undefined, ['        log();  ', original]), undefined);
  assert.equal(event(remove, undo, [original]), undefined);
  assert.deepEqual(event(plain, undefined, split), { line: 2, endColumn: 2, text: '\tlog();  \r\n  abc' });
  assert.equal(event(plain, undefined, split), undefined);
});

test('ordinary inserts, redo, unrelated undo and stale versions never repair', () => {
  for (const action of ['direct', 'moved', 'changed', 'redo', 'late', 'skipped', 'different',
    'noUndo', 'wrongUndo', 'otherLine', 'suffix', 'prefix', 'moreLines', 'replacement']) {
    const { event, doc, session } = fixture();
    if (action !== 'direct') {
      event(action === 'changed' ? insert(position(2, 0), 'x\n') : initial);
      if (action !== 'noUndo') {
        event(action === 'wrongUndo' ? insert(caret, '') : remove, undo, [original]);
      }
    }
    if (action === 'skipped') doc.version++;
    const change = {
      moved: insert(position(2, 2), plain.text),
      otherLine: insert(position(1, 5), plain.text),
      moreLines: insert(caret, plain.text + '\n'),
      different: insert(caret, '    log();\r\n  '),
      replacement: { ...plain, rangeLength: 1 }
    }[action] ?? plain;
    const after = split.slice();
    if (action === 'prefix') after[0] = 'oops' + after[0];
    if (action === 'suffix') after[1] += '!';
    assert.equal(event(change, action === 'redo' ? 2 : undefined, after, action === 'late' ? 1000 : 150),
      undefined, action);
    assert.equal(session.phase, 'done', action);
  }
});

test('a plain edit that already inserted the exact line needs no additional edit', () => {
  const doc = { version: 1, lineAt: () => ({ text: original }) };
  const session = new LinePasteSwitch(doc, position(2, 0), copied, smart);
  const next = (change, reason) => {
    doc.version++;
    return session.advance(doc, change, reason, undo, 0);
  };
  next(initial);
  next(remove, undo);
  doc.lineAt = n => ({ text: n === 2 ? '\tlog();  ' : original });
  assert.equal(next(insert(position(2, 0), copied)), undefined);
  assert.equal(session.phase, 'done');
});
