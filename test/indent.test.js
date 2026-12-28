'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { reindent } = require('../src/generic');
const { reindentCopiedLine, planPaste } = require('../src/indent');

const spaces = { tabSize: 4, insertSpaces: true, language: 'javascript' };

for (const insertSpaces of [true, false]) {
  const unit = insertSpaces ? '    ' : '\t';
  const options = { ...spaces, insertSpaces, language: 'cpp' };
  const context = ['void f() {', unit + 'if (ready) {'];
  const style = insertSpaces ? 'spaces' : 'tabs';

  test(style + ' - whole-line paste indents only the new line, including an empty one', () => {
    for (const eol of ['\r\n', '\n']) {
      const paste = (body, preceding = context) => reindentCopiedLine(body + eol, options, preceding);
      assert.equal(paste('\t  work();  '), unit.repeat(2) + 'work();  ' + eol);
      assert.equal(paste('}'), unit + '}' + eol);
      assert.equal(paste('    '), unit.repeat(2) + eol);
      assert.equal(paste(''), unit.repeat(2) + eol);
      assert.equal(paste(' \tfoo();', []), 'foo();' + eol);
      assert.equal(paste('foo();', ['void f() {', unit + 'if (ready)']), unit.repeat(2) + 'foo();' + eol);
      assert.equal(paste('\tprotected:', ['class C {']), 'protected:' + eol);
      assert.equal(paste(' \t payload  ', ['auto s = R"tag(']), ' \t payload  ' + eol);
    }
  });

  test(style + ' - ordinary paste replaces whitespace to the left of the caret on the first line', () => {
    for (const prefix of ['', ' ', '\t  ', ' \t  \t']) {
      const plan = planPaste({ text: '\t work();\n  next();', prefix, suffix: '  suffix',
        options, preceding: context });
      assert.deepEqual(plan, { replacePrefix: true,
        text: unit.repeat(2) + 'work();\n' + unit.repeat(2) + 'next();' });
    }
    assert.deepEqual(planPaste({ text: '\t work();', prefix: '    value = ', options, preceding: context }),
      { replacePrefix: false, text: 'work();' });
  });
}

test('only one complete line qualifies for whole-line paste, also in generic languages', () => {
  for (const text of ['', 'code();', 'a\nb', 'a\nb\n', '\r\n\r\n']) {
    assert.equal(reindentCopiedLine(text, spaces, []), undefined);
  }
  assert.equal(reindentCopiedLine('   \tfoo();\n', spaces, ['if (ready) {']), '    foo();\n');
  assert.equal(reindentCopiedLine('    print(x)\r\n', { ...spaces, language: 'python', indentSize: 2 },
    ['if x:']), '  print(x)\r\n');
});

test('an empty destination ignores stale indentation and uses the nearest code block', () => {
  const context = ['int main() {', '    if (ready) {', '', '   ', '        // note }'];
  assert.equal(reindent('\t  run();', '', spaces, context), '        run();');
  assert.equal(reindent('if (x) {\n\n  work();\n}', '', spaces, context),
    '        if (x) {\n            \n            work();\n        }');
  assert.equal(reindent('} else {\nwork();\n}', '', spaces, context),
    '    } else {\n        work();\n    }');
});

test('an empty destination uses top level or the actual indentation of a sibling', () => {
  assert.equal(reindent('   int x;', '', spaces, []), 'int x;');
  assert.equal(reindent('foo();', '', spaces, ['  run();', '', ' // {']), '  foo();');
  assert.equal(reindent('foo();', '', spaces, ['void f() {', '    if (x) {', '    }']), '    foo();');
  assert.equal(reindent('foo();', '', spaces, ['    if (x)', '        run();']), '    foo();');
  assert.equal(reindent('foo();', '', spaces, ['    if (x)']), '        foo();');
});

test('context works with tab indentation, Python blocks and markup', () => {
  assert.equal(reindent('   go();', '', { ...spaces, insertSpaces: false }, ['\tif (ready) {']),
    '\t\tgo();');
  assert.equal(reindent('  print(x)', '', { ...spaces, language: 'python', indentSize: 2 }, ['  if x:']),
    '    print(x)');
  assert.equal(reindent('<div>\n</div>', '', { ...spaces, language: 'html' }, ['<section>']),
    '    <div>\n    </div>');
});

test('all original indentation after the first line is irrelevant', () => {
  const lines = ['if (ready) {', 'run();', 'if (x) {', 'check();', '}', '} else {', 'stop();', '}'];
  const expected = 'if (ready) {\n        run();\n        if (x) {\n            check();\n        }\n    } else {\n        stop();\n    }';
  const prefixes = ['', ' ', '\t', '\t \t', ' '.repeat(80)];
  for (const indent of prefixes) {
    assert.equal(reindent(lines.join('\n' + indent), '    ', spaces), expected);
  }
  const scrambled = lines.map((line, i) => prefixes[i % prefixes.length] + line);
  assert.equal(reindent(scrambled.join('\n'), '    ', spaces), expected);
});

test('plain text also ignores leading indentation on the first line', () => {
  assert.equal(reindent('a\n     b\n\tc', '  ', spaces), 'a\n  b\n  c');
  assert.equal(reindent('  首行\n\t下一行\n末行', '  ', { ...spaces, language: 'plaintext' }),
    '首行\n  下一行\n  末行');
  assert.equal(reindent('  单行', '    ', spaces), '单行');
});

test('indent width, tabs and fractional tab stops come from the destination', () => {
  assert.equal(reindent('fn() {\n\tgo();\n }', '\t', { ...spaces, indentSize: 2 }),
    'fn() {\n      go();\n    }');
  assert.equal(reindent('a[\n     b\n   ]', '\t ', { ...spaces, insertSpaces: false }),
    'a[\n\t\t b\n\t ]');
});

test('empty and whitespace-only lines inherit indentation without changing line endings', () => {
  assert.equal(reindent('a\r\n  \r\n  $1  \r\n\r\n\t\\path\r\n', '  ', spaces),
    'a\r\n  \r\n  $1  \r\n  \r\n  \\path\r\n  ');
  assert.equal(reindent('\nitem\n\n', '\t', spaces), '\n    item\n    \n    ');
  assert.equal(reindent('\n\n', '  ', spaces), '\n  \n  ');
  assert.equal(reindent(' \t\n', '  ', spaces), '\n  ');
});

test('blank lines use the active block level, including before and after a closing brace', () => {
  assert.equal(reindent('if (a) {\n\n\t  \nif (b) {\n\n}\n\n}\n', '  ', spaces),
    'if (a) {\n      \n      \n      if (b) {\n          \n      }\n      \n  }\n  ');
  assert.equal(reindent('if (x)\n\nrun();\n', '  ', spaces), 'if (x)\n      \n      run();\n  ');
});

test('blank lines use destination tabs, including the last line', () => {
  assert.equal(reindent('{\r\n  \t\r\n}\r\n', '\t', { ...spaces, insertSpaces: false }),
    '{\r\n\t\t\r\n\t}\r\n\t');
});

test('inline paste anchors at the first pasted column and ignores code on the left', () => {
  for (const prefix of ['if {', 'a = ', 'x/* ', 'f(x,', 'abcd']) {
    assert.equal(reindent('x\ny\nz', prefix, spaces), 'x\n    y\n    z');
    assert.equal(reindent('{\n\t    x\n }\n}', prefix, spaces), '{\n        x\n    }\n}');
  }
  assert.equal(reindent('  a\nb', 'x=', spaces), 'a\n  b');
  assert.equal(reindent('\n  code\n   }', '  if (x) {', { ...spaces, alignToCursor: false }),
    '\n  code\n}');
  assert.equal(reindent('a\nb', '\tlet x = ', { ...spaces, alignToCursor: true }),
    'a\n            b');
});

test('only the computed first column is shared with the original code', () => {
  const input = 'first();\nif (ok) {\n\nnext();\n}\nlast();';
  const expected = '    first();\n    if (ok) {\n        \n        next();\n    }\n    last();';
  for (const context of [['if (ready)'], ['void f() {'], ['    prior();'], ['    prior();', '/*']]) {
    assert.equal(reindent(input, '', spaces, context), expected);
  }
  assert.equal(reindent('x\n}\nz', '', spaces, ['if (ready) {', '        prior();']),
    '        x\n    }\n    z');
});

test('comments and quoted delimiters do not affect nesting', () => {
  assert.equal(reindent('if (x) { // }\nputs("}");\n/* {\n } */\ny();\n}', '', spaces),
    'if (x) { // }\n    puts("}");\n    /* {\n    } */\n    y();\n}');
});

test('single statements, switch cases and nested arrays', () => {
  assert.equal(reindent('if (ok)\nrun();\nnext();', '', spaces), 'if (ok)\n    run();\nnext();');
  assert.equal(reindent('switch (x) {\ncase 1:\nrun();\ndefault:\nbreak;\n}', '', spaces),
    'switch (x) {\n    case 1:\n        run();\n    default:\n        break;\n}');
  assert.equal(reindent('call({\nvalues: [\n1\n]\n});\nnext();', '', spaces),
    'call({\n    values: [\n        1\n    ]\n});\nnext();');
});

test('Python block headers and clauses', () => {
  assert.equal(reindent('if ok: # ready\nx()\n         else:\n\t  y()', '  ', { ...spaces, language: 'python' }),
    'if ok: # ready\n      x()\n  else:\n      y()');
});

test('HTML nested tags and void elements', () => {
  assert.equal(reindent('<div>\n <br>\n\t\t<span>one</span>\n    </div>', '', { ...spaces, language: 'html' }),
    '<div>\n    <br>\n    <span>one</span>\n</div>');
});
