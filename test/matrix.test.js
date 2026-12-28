'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { planPaste } = require('../src/indent');
const { DropPlan, indentEdits } = require('../src/dropPlan');

const blocks = [
  ['if (x)', 'if (y)', 'return Point{', 'x, y', '};', 'else', 'return {};', 'else', 'return -1;', 'after();'],
  ['if (ready)', 'for (int k = 0; k < 3; k++)', 'do {', 'task();', '}', 'while (retry());',
    'else', 'abort();', 'next();'],
  ['if (x)', 'f([] {', 'work();', '});', 'else', 'log();'],
  ['if (ok)', 'task = [this] {', 'f();', '};', 'next();'],
  ['for (auto item: list)', 'if (item.ok())', 'return Result{item};', 'else', 'continue;'],
  ['auto 中文if = 1;', '对象.for函数();', 'doWork(); // close }', 'std::string t = "if () { }";'],
  ['class Box final : public Base<T> {', 'public: int x;', 'protected: ::Data obj;', 'private:',
    'void f() {', 'switch (x) {', 'case Code::A: return;', 'case Code::B: {', 'log();', 'break;',
    '}', 'default: break;', '}', '}', '};'],
  ['if (a) {', '    ', '\t', '} else {', 'auto s = R"TAG(  opening  \t', 'raw data    ',
    ' } "  ', '  )TAG";', '}', 'next();'],
  ['#define MACRO(a) \\', 'do { \\', 'a(); \\', '} while(0)', '// stuff', 'end();'],
  ['if (ok)', 'if (b) [[likely]]', '{', 'run();', '}', 'else if (c)', 'test();', 'else', 'done();', 'end();'],
  ['int x = call(', 'one,', 'fn(thing,', 'other),', 'two);', 'next();'],
  ['foo();', '/* comment', '  if (not code) {', '*/', 'std::string a = "a\\\\b";',
    'auto s = u8R"abc($0  ', '  文本😊 ', ' x )abc";', 'end();']
];

function* styles() {
  for (const language of ['cpp', 'c', 'cuda-cpp', 'objective-c', 'objective-cpp']) {
    for (const tabSize of [1, 2, 3, 4, 8]) {
      for (const indentSize of ['tabSize', 2, 4]) {
        for (const insertSpaces of [false, true]) yield { language, tabSize, indentSize, insertSpaces };
      }
    }
  }
}

test('paste matrix preserves raw strings, line endings and non-indent text on repeated formatting', t => {
  let cases = 0;
  const preceding = ['namespace Demo {', '\tvoid f() {'];
  for (const options of styles()) {
    for (const eol of ['\n', '\r\n']) {
      for (const prefix of ['', ' ', '\t   \t']) {
        for (const block of blocks) {
          const source = block.map((s, i) => ['', '  \t', '\t   \t', '  '][i % 4] + s);
          const format = text => planPaste({ text, options, preceding, prefix }).text;
          const output = format(source.join(eol));
          assert.equal(format(output), output);
          const rows = output.split(eol);
          assert.equal(rows.length, source.length);
          let literal = false;
          for (const [i, row] of source.entries()) {
            if (literal) assert.equal(rows[i], row);
            else assert.equal(rows[i].replace(/^[ \t]*/, ''), row.replace(/^[ \t]*/, ''));
            if (row.includes('R"')) literal = true;
            if (/\)(TAG|abc)";/.test(row)) literal = false;
          }
          cases++;
        }
      }
    }
  }
  t.diagnostic(cases + ' paste cases');
});

function position(text, offset) {
  const rows = text.slice(0, offset).split('\n');
  return { line: rows.length - 1, character: rows.at(-1).length };
}

function documentFor(text, languageId) {
  const lines = text.split('\n');
  return { version: 1, languageId, lineAt(n) {
    assert.ok(n >= 0 && n < lines.length);
    return { text: lines[n], isEmptyOrWhitespace: !/\S/.test(lines[n]) };
  } };
}

test('seeded drag matrix compares cached and uncached edits with formatting after the move or copy', t => {
  let seed = 800184;
  const int = n => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(n * seed / 4294967296);
  };
  const pick = values => values[int(values.length)];
  const tokens = ['void f() {', 'if (a)', 'if (b) {', 'return {};', '}', 'auto s = R"tag(open ',
    'close)tag";', '', 'foo();', 'else', 'foo(', 'arg,', 'x);', 'class A {', 'public:', '/*',
    '*/', '// abc', '#ifdef WIN32', '//', '\t abc', '😀', 'private: int x;', '   ', 'do {',
    '} while(x);', 'for (;;)', 'value = [] {', '};', 'n = `', 'lit`;', 'if x:', 'else:', 'print(x)', '<div>', '</div>'];
  let count = 0;
  for (let i = 0; i < 800; i++) {
    const options = { language: pick(['cpp', 'cpp', 'c', 'cuda-cpp', 'python', 'javascript', 'html']),
      tabSize: pick([1, 2, 3, 4, 8]), indentSize: pick([1, 2, 4, 'tabSize']),
      insertSpaces: !!int(2), alignToCursor: !!int(2) };
    const lines = Array.from({ length: 5 + int(16) }, () => pick(['', ' ', ' \t', '\t', '     ']) + pick(tokens));
    const all = lines.join('\n');
    const from = int(all.length - 1);
    const to = Math.min(from + 1 + int(35), all.length);
    const selected = all.slice(from, to);
    const plan = new DropPlan(selected, options);
    const source = { start: position(all, from), end: position(all, to) };
    const visible = [{ start: { line: 0 }, end: { line: lines.length - 1 } }];
    const run = plan.prepare(documentFor(all, options.language), source, visible);
    // Sometimes release before the background calculation has finished.
    for (let n = int(3) ? Infinity : int(20); n > 0; n--) {
      if (run.next().done) break;
    }
    for (let j = 0; j < 10; j++) {
      const line = int(lines.length);
      const row = lines[line];
      const column = pick([0, row.length, int(row.length + 1), row.match(/^\s*/)[0].length]);
      const dest = lines.slice(0, line).join('\n').length + (line ? 1 : 0) + column;
      if (dest >= from && dest <= to) continue;
      for (const copy of [true, false]) {
        const text = copy ? all : all.slice(0, from) + all.slice(to);
        const offset = copy || dest < from ? dest : dest - selected.length;
        const preceding = text.slice(0, offset).split('\n');
        const prefix = preceding.pop();
        const suffix = text.slice(offset).split('\n')[0];
        const changed = text.slice(0, offset) + selected + text.slice(offset);
        const range = { start: position(changed, offset), end: position(changed, offset + selected.length) };
        const skip = /\S/.test(prefix) && !/[\r\n]/.test(selected) && !/^[ \t]/.test(selected);
        const expected = skip ? undefined : indentEdits(selected, prefix,
          planPaste({ text: selected, prefix, suffix, options, preceding }));
        const actual = plan.resolve(documentFor(changed, options.language), range, { line, character: column },
          copy, options);
        assert.deepEqual(actual, expected, 'fixture ' + i + ', target ' + j + ', copy=' + copy);
        count++;
      }
    }
  }
  t.diagnostic(count + ' drop cases');
});
