'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CppIndent } = require('../src/cpp');
const { planAccessLabel, planNewLine, planWrap, documentChanged, scanBefore, stateBefore } = require('../src/editing');

const spaces = { tabSize: 4, insertSpaces: true };
function context(lines, options = spaces) {
  const state = new CppIndent(options);
  for (const line of lines) state.line(line, false);
  return state;
}

function access(lines, label, options = spaces) {
  const document = { version: 1, lineAt: n => ({ text: n < lines.length ? lines[n] : label }) };
  return planAccessLabel(document, { line: lines.length, character: label.indexOf(':') }, options);
}

test('typing the colon aligns a label to the innermost class and restores the outer scope', () => {
  const outer = ['struct{'];
  const inner = [...outer, '    class Inner {'];
  assert.deepEqual(access(outer, '    private:'), { length: 4, text: '' });
  assert.deepEqual(access(inner, '        public: // comments stay'), { length: 8, text: '    ' });
  assert.deepEqual(access(inner, 'private  : int member;'), { length: 0, text: '    ' });
  assert.deepEqual(access([...inner, '    };'], '  public:'), { length: 2, text: '' });
  assert.equal(access([...outer, '};'], '    private:'), undefined);
});

test('protected aligns like public and private only as a class or struct access label', () => {
  const outer = ['struct Outer {'];
  const inner = [...outer, '    class Inner {'];
  assert.deepEqual(access(outer, '    protected:'), { length: 4, text: '' });
  assert.deepEqual(access(inner, '\t\tprotected : // members'), { length: 2, text: '    ' });
  assert.equal(access(inner, '    protected:'), undefined);
  assert.equal(access(inner, '        protectedField:'), undefined);
  assert.equal(access([...inner, '        void f() {'], '            protected:'), undefined);
  assert.equal(access([...inner, '        /*'], '        protected:'), undefined);
});

test('split headers use the declaration column, including templates, attributes and base lists', () => {
  const lines = ['namespace ns {', '  template<class T>', '  struct alignas(16) Box final',
    '      : public Base<T>,', '        private Other', '      {'];
  assert.deepEqual(access(lines, '      private:'), { length: 6, text: '  ' });
  assert.equal(planNewLine(context(lines), '  private:', '').before, '\n      ');
  assert.deepEqual(access(['   class [[nodiscard]] A', '/* { */', '{'], ' public:'),
    { length: 1, text: '   ' });
});

test('access labels respect tab stops and skip existing equal visual indentation', () => {
  const lines = [' \t  class Nested {'];
  assert.deepEqual(access(lines, ' public:'), { length: 1, text: '      ' });
  assert.deepEqual(access(lines, '   private:', { tabSize: 8, insertSpaces: false }),
    { length: 3, text: '\t  ' });
  assert.equal(access(lines, '\t  public:'), undefined);
});

test('a function body, enum, namespace, or ordinary nested block is not a class body', () => {
  for (const header of ['void f() {', 'enum class Color {', 'enum struct E {', 'namespace n {',
    'struct Result make() {', 'template<class T> void f() {', 'struct X; void f() {',
    'void f(struct S arg) {', 'auto f = [] {', 'if (x) {', 'union U {']) {
    assert.equal(access(['class Outer {', '    ' + header], '        public:'), undefined, header);
  }
  assert.equal(access(['enum', '/* note */', 'class Enum {'], '    private:'), undefined);
  assert.equal(access([], '    public:'), undefined);
});

test('ignore comments, macro continuations, raw strings and unrelated colons', () => {
  for (const first of ['/*', '/**', '// note \\', '#define NAME \\', 'auto s = R"tag(', 'char *s = "\\']) {
    assert.equal(access(['class X {', first], '    private:'), undefined, first);
  }
  for (const line of ['    public::', '    privateField:', '    foo :', '    // public:',
    '    publicThing private:', '    auto x = b ? public:', '    PUBLIC:']) {
    assert.equal(access(['class X {'], line), undefined, line);
  }
});

test('class header checkpoints are isolated across edits and forks', () => {
  const state = context(['    class C']);
  state.fork().line(';', false);
  state.line('{', false);
  assert.equal(state.line('private:', true), '    private:');
  const lines = ['class C {', '    public:'];
  const document = { version: 1, lineAt: i => ({ text: lines[i] }) };
  const plan = () => planAccessLabel(document, { line: 1, character: 10 }, spaces);
  assert.deepEqual(plan(), { length: 4, text: '' });
  lines[0] = 'void f() {';
  document.version++;
  documentChanged({ document, contentChanges: [{ range: { start: { line: 0 } } }] });
  assert.equal(plan(), undefined);
});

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

  test(style + ' - Enter distinguishes a control block from a braced return value', () => {
    const lines = [...start, unit + 'if (ok)'];
    const left = unit.repeat(2) + 'return Point{';
    assert.deepEqual(enter(lines, left, '};'), {
      replacePrefix: false, before: '\n' + unit.repeat(3), after: '\n' + unit.repeat(2), skip: 0
    });
    assert.equal(enter(lines, unit.repeat(2) + 'return {};').before, '\n' + unit);
    const body = [...lines, unit.repeat(2) + 'do'];
    assert.equal(enter(body, unit.repeat(3) + 'run();').before, '\n' + unit.repeat(2));
    assert.equal(enter([...body, unit.repeat(3) + 'run();'], unit.repeat(2) + 'while (x);').before,
      '\n' + unit);
  });

  test(style + ' - wrapping keeps closing braces out of trailing line comments', () => {
    const header = unit + 'if (ok) ';
    assert.equal(wrap(start, 'a();\nb(); // note', header).text,
      '{a();\n' + unit.repeat(2) + 'b(); // note\n' + unit + '}');
    assert.equal(wrap(start, 'a();\nlog("https://example.org");', header).text,
      '{a();\n' + unit.repeat(2) + 'log("https://example.org");}');
    assert.equal(wrap(start, 'a();\nb(); // short', header, ' note').text,
      '{a();\n' + unit.repeat(2) + 'b();} // short');
    assert.equal(wrap(start, 'a();\nb(); // continued\\').text,
      unit + '{\n' + unit.repeat(2) + 'a();\n' + unit.repeat(2) + 'b(); // continued\\\n\n' + unit + '}');
    assert.equal(wrap(start, 'a();\r\nb(); // note\\\r\n tail', header, ' more').text,
      '{a();\r\n' + unit.repeat(2) + 'b();} // note\\\r\n tail');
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

test('a paused drag scan keeps its own line when a second reader advances further', () => {
  const lines = ['void f() {', ...Array(80).fill('    f();'), '    if (x) {', ...Array(80).fill('        g();')];
  const doc = { version: 1, lineAt: i => ({ text: lines[i] }) };
  const scan = scanBefore(doc, 73, spaces);
  assert.equal(scan.next().done, false);
  assert.equal(stateBefore(doc, 140, spaces).line('go();', true), '        go();');
  assert.equal(scan.next().value.line('go();', true), '    go();');
  assert.equal(stateBefore(doc, 140, spaces).line('go();', true), '        go();');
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
