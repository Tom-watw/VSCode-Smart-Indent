'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { planPaste } = require('../src/indent');

function paste(text, { prefix = '', suffix = '', preceding = [], ...format } = {}) {
  const options = { language: 'cpp', tabSize: 4, insertSpaces: true, ...format };
  return planPaste({ text, prefix, suffix, options, preceding });
}

// Run the same cases in spaces and tabs, comparing literal characters.
for (const insertSpaces of [true, false]) {
  const style = insertSpaces ? 'spaces' : 'tabs';
  const options = { insertSpaces };
  const unit = insertSpaces ? '    ' : '\t';
  function check(rows, context = {}) {
    const input = rows.map(([, line], i) => ['\t ', '', '      '][i % 3] + line).join('\n');
    const expected = rows.map(([depth, line]) => unit.repeat(depth) + line).join('\n');
    assert.equal(paste(input, { ...options, ...context }).text, expected);
  }

  test(style + ' - nested unbraced bodies, dangling else and a for header', () => {
    check([[0, 'void f() {'], [1, 'if (a)'], [2, 'if (b)'], [3, 'go();'],
      [2, 'else if (c)'], [3, 'stop();'], [2, 'else'], [3, 'inner();'],
      [1, 'else'], [2, 'skip();'],
      [1, 'for (int i=0; i<n; ++i)'], [1, '{'], [2, 'work();'], [1, '}'],
      [1, 'done();'], [0, '}']]);
  });

  test(style + ' - class visibility and switch labels line up with their block', () => {
    check([[0, 'struct S {'], [0, 'private:'], [1, 'int x;'], [0, 'public:'],
      [1, 'void f() {'], [2, 'switch (x) {'], [2, 'case 1:'], [3, 'break;'],
      [2, 'default:'], [3, 'return;'], [2, '}'], [1, '}'], [0, '};']]);
  });

  test(style + ' - blank lines, comments, directives and strings', () => {
    check([[0, '#ifdef TEST'], [1, 'if (x) { // }'], [2, ''], [2, '/* {'],
      [2, '}} */'], [2, 'puts(") } if (x)");'], [2, "char c = '}';"],
      [2, "long x = 1'000;"], [1, '}'], [0, '#endif'], [0, '}']],
    { preceding: ['int main() {'] });
  });

  test(style + ' - continuation columns need an extra space after a tab stop', () => {
    assert.equal(paste('call(x,\r\ny,\r\n z);\r\n', {
      ...options, preceding: ['void f() {']
    }).text, unit + 'call(x,\r\n' + unit.repeat(2) + ' y,\r\n' +
      unit.repeat(2) + ' z);\r\n' + unit);
  });

  test(style + ' - keep literal contents and macro continuations byte-for-byte', () => {
    const raw = 'auto s = R"tag({\n   \t}\n\t   #endif\n )tag";';
    const macro = '#define F(x) \\\n\t if (x) { \\\n   g(); }';
    assert.equal(paste(raw + '\n' + macro + '\nnext();', {
      ...options, preceding: ['void f() {']
    }).text, unit + raw + '\n' + macro + '\n' + unit + 'next();');
  });

  test(style + ' - preserve trailing whitespace where a pasted raw string starts', () => {
    for (const eol of ['\n', '\r\n']) {
      const literal = ['auto s = R"tag(first  \t ', '   second  ', '\t)tag";'].join(eol);
      assert.deepEqual(paste('  \t' + literal, {
        ...options, prefix: '\t ', preceding: ['void f() {']
      }), { text: unit + literal, replacePrefix: true });
    }
  });

  test(style + ' - existing syntax, not cursor column, determines continuation', () => {
    const prefix = unit + 'auto n = sum(';
    const result = paste('x,\ny);\nnext();', { ...options, preceding: ['void f() {'], prefix });
    assert.equal(result.replacePrefix, false);
    assert.equal(result.text, 'x,\n' + unit.repeat(4) + ' y);\n' + unit + 'next();');
  });
}

test('top-level text and nested contexts beyond the old lookback limit', () => {
  const preceding = ['void f() {', '    if (b) {', ...Array(500).fill('// }')];
  assert.equal(paste(' \tx();\n}\nreturn;\n}', { prefix: ' ', preceding }).text,
    '        x();\n    }\n    return;\n}');
  assert.equal(paste('a();\nb();', { preceding: ['        old();'] }).text, 'a();\nb();');
});

test('the right side is used for a closing brace but stays outside the edit', () => {
  const result = paste('work();\n', { prefix: '  ', preceding: ['void f() {'], suffix: '}' });
  assert.deepEqual(result, { replacePrefix: true, text: '    work();\n' });
});

test('first paste line inside a raw string or after a splice keeps both indents', () => {
  for (const first of ['auto s = R"data(', '#define M \\']) {
    assert.deepEqual(paste('    abc', { preceding: [first], prefix: '\t' }),
      { replacePrefix: false, text: '    abc' });
  }
});

test('doc comments use their opening column plus one or two spaces', () => {
  assert.equal(paste('/**\n* text\nnote\n*/\nfoo();', { preceding: ['void f() {'] }).text,
    '    /**\n     * text\n      note\n     */\n    foo();');
});

test('C mode uses indentSize for spaces and tabSize for literal tabs', () => {
  const source = 'void f() {\nif (a) {\nx();\n}\n}';
  const options = { language: 'c', tabSize: 8, indentSize: 2 };
  assert.equal(paste(source, options).text, 'void f() {\n  if (a) {\n    x();\n  }\n}');
  assert.equal(paste(source, { ...options, insertSpaces: false }).text,
    'void f() {\n\tif (a) {\n\t\tx();\n\t}\n}');
});

test('mixed indentation advances to actual tab stops', () => {
  assert.equal(paste('go();\n}', { preceding: [' \t  if (ok) {'], insertSpaces: false }).text,
    '\t\t  go();\n\t  }');
});
