'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CppIndent } = require('../src/cpp');
const { planNewLine, planWrap, documentChanged, stateBefore } = require('../src/editing');

const spaces = { tabSize: 4, insertSpaces: true };
function context(lines, options = spaces) {
  const state = new CppIndent(options);
  for (const line of lines) state.line(line, false);
  return state;
}

for (const insertSpaces of [true, false]) {
  const options = { tabSize: 4, indentSize: 2, insertSpaces };
  const unit = insertSpaces ? '  ' : '\t';
  const style = insertSpaces ? 'spaces' : 'tabs';
  const start = ['void f() {'];
  const loop = unit + 'for (int i=0; i<n; ++i)';
  const enter = (lines, left, right = '') => planNewLine(context(lines, options), left, right);
  const wrap = (lines, selected, prefix = '', suffix = '') =>
    planWrap(context(lines, options), prefix, selected, suffix, lines.at(-1));

  test(style + ' - a single statement ends the extra indentation', () => {
    for (const header of [loop, unit + 'if (a)', unit + 'while (a)', unit + 'for (auto x : xs)']) {
      assert.equal(enter(start, header).before, '\n' + unit.repeat(2));
      const lines = [...start, header];
      for (const body of ['// ;', '/* ; */', '', 'puts(";")']) {
        assert.equal(enter(lines, unit.repeat(2) + body).before, '\n' + unit.repeat(2));
      }
      assert.equal(enter(lines, unit.repeat(2) + 'go(); // {').before, '\n' + unit);
      assert.equal(enter([], header + ' go();').before, '\n' + unit);
    }
  });

  test(style + ' - nested control flow and a dangling else', () => {
    const lines = [...start, loop, unit.repeat(2) + 'if (ok)'];
    assert.equal(enter(lines, unit.repeat(3) + 'go();').before, '\n' + unit);
    const alternate = enter([...lines, unit.repeat(3) + 'go();'], unit + 'else');
    assert.equal(alternate.replacePrefix, true);
    assert.equal(alternate.before, unit.repeat(2) + 'else\n' + unit.repeat(3));
    assert.equal(enter([...lines, unit.repeat(3) + 'go();', unit.repeat(2) + 'else'],
      unit.repeat(3) + 'stop();').before, '\n' + unit);
  });

  test(style + ' - split paired braces and move existing right text', () => {
    const left = unit + 'if (x) {';
    assert.deepEqual(enter(start, left, '  };'), {
      replacePrefix: false, before: '\n' + unit.repeat(2), after: '\n' + unit, skip: 2
    });
    assert.equal(enter(start, loop, '\t run();').before, '\n' + unit.repeat(2));
    assert.equal(enter(start, unit + 'run();', ' }').before, '\n');
    assert.equal(enter(start, unit + '// {', '}').after, '');
  });

  test(style + ' - wrap nested code and blank lines under a loop', () => {
    const plan = wrap([...start, loop], '  if (x)\n        go();\n\nnext();', '\t');
    assert.ok(plan.replacePrefix);
    assert.equal(plan.text, [unit + '{', unit.repeat(2) + 'if (x)', unit.repeat(3) + 'go();',
      unit.repeat(2), unit.repeat(2) + 'next();', unit + '}'].join('\n'));
  });

  test(style + ' - partial selection and initializer terminator', () => {
    assert.deepEqual(wrap(start, '1,\n 2', unit + 'int a[] = ', ';'), {
      text: '{1,\n' + unit.repeat(2) + '2}', replacePrefix: false
    });
    assert.equal(wrap(['struct Point'], 'int x;\nint y;').text,
      '{\n' + unit + 'int x;\n' + unit + 'int y;\n};');
  });
}

test('multiline for header and nested calls have independent semicolons', () => {
  const lines = ['for (int i = 0;', '     i < n;'];
  assert.equal(planNewLine(context(lines), '     ++i)', '').before, '\n    ');
  lines.push('     ++i)', '    log(');
  assert.equal(planNewLine(context(lines), '        i);', '').before, '\n');
});

test('native fallback in comments, macro continuations and raw strings', () => {
  for (const line of ['/**', '#define THING \\', 'auto s = R"tag(']) {
    assert.equal(planNewLine(context([]), line, ''), undefined);
    assert.equal(planWrap(context([line]), '', 'a\nb', ''), undefined);
  }
});

test('checkpoint reuses only untouched lines, respecting undo and changes to indentation', () => {
  const lines = ['void f() {', '    if (x)', '        run();'];
  let reads = 0;
  const doc = { version: 1, lineAt(i) { reads++; return { text: lines[i] }; } };
  const edit = line => {
    doc.version++;
    documentChanged({ document: doc, contentChanges: [{ range: { start: { line } } }] });
  };
  const at = (n, options = spaces) => stateBefore(doc, n, options).line('', true);
  assert.equal(at(1), '    ');
  edit(1);
  assert.equal(at(2), '        ');
  assert.equal(at(2), '        ');
  assert.equal(reads, 2);
  lines[1] = '    if (x);';
  edit(1);
  assert.equal(at(2), '    ');
  assert.equal(at(2, { ...spaces, insertSpaces: false }), '\t');
  assert.equal(at(0), '');
});
