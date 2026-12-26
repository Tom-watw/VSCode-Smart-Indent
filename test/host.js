'use strict';

const vscode = require('vscode');
const assert = require('node:assert/strict');
const { provider } = require('../src/extension');

async function testLineCopy(token) {
  const doc = await vscode.workspace.openTextDocument({ content: 'source();\n  target();\n' });
  const view = await vscode.window.showTextDocument(doc);
  let data = new vscode.DataTransfer();
  const setText = text => data.set('text/plain', new vscode.DataTransferItem(text));
  const setMetadata = value => data.set('vscode-editor-data', new vscode.DataTransferItem(value));
  const { Automatic, PasteAs } = vscode.DocumentPasteTriggerKind;
  const provide = (column, triggerKind = Automatic) => provider.provideDocumentPasteEdits(
    doc, [new vscode.Range(1, column, 1, column)], data, { triggerKind }, token);
  const enabled = vscode.workspace.getConfiguration('editor', doc).get('emptySelectionClipboard');

  setText('source();\r\n');
  setMetadata(JSON.stringify({ version: 1, isFromEmptySelection: true }));
  if (!enabled) {
    assert.ok((await provide(5))?.length, 'disabled setting keeps smart paste');
    return;
  }
  for (const column of [0, 1, 2, 5, 11]) {
    view.selection = new vscode.Selection(1, column, 1, column);
    assert.equal(await provide(column), undefined);
    // Exercise the native editor operation with the same payload used by VS Code.
    await vscode.commands.executeCommand('paste', { text: 'source();\n', pasteOnNewLine: true });
    assert.equal(doc.getText().replace(/\r\n/g, '\n'), 'source();\nsource();\n  target();\n');
    await vscode.commands.executeCommand('undo');
    assert.equal(doc.getText().replace(/\r\n/g, '\n'), 'source();\n  target();\n');
  }
  assert.ok((await provide(5, PasteAs))?.length, 'explicit Paste As is available');
  setMetadata(JSON.stringify({ version: 1, isFromEmptySelection: false }));
  assert.ok((await provide(5))?.length, 'manual selection ending in a newline');
  setMetadata('{invalid');
  assert.ok((await provide(5))?.length, 'unrecognized clipboard data');
  data = new vscode.DataTransfer();
  setText('source();\r\n');
  assert.ok((await provide(5))?.length, 'external text ending in a newline');
  provider.prepareDocumentPaste(doc, [new vscode.Range(0, 0, 1, 0)], data, token);
  assert.ok((await provide(5))?.length, 'manually selected newline in the same window');
  provider.prepareDocumentPaste(doc, [doc.lineAt(0).range], data, token);
  assert.equal(await provide(5), undefined, 'same-window fallback for CRLF');
  setText('source();\n');
  assert.equal(await provide(5), undefined, 'same-window fallback for LF');
  setText('source();');
  assert.ok((await provide(0))?.length, 'manual selection of all text without newline');
  setText('source();\nmore();\n');
  assert.ok((await provide(5))?.length, 'multiline text');
  setText('\n');
  provider.prepareDocumentPaste(doc, [doc.lineAt(2).range], data, token);
  assert.equal(await provide(5), undefined, 'empty source line');
}

async function testEditing(insertSpaces) {
  const unit = insertSpaces ? '    ' : '\t';
  const language = insertSpaces ? 'cpp' : 'c';
  const command = vscode.commands.executeCommand;
  const header = unit + 'for (int i = 0; i < n; ++i)';
  const original = ['void f() {', header, '}'].join('\n');
  const doc = await vscode.workspace.openTextDocument({ content: original, language });
  const view = await vscode.window.showTextDocument(doc);
  view.options = { tabSize: 4, indentSize: 4, insertSpaces };
  const caret = (line, column) => new vscode.Selection(line, column, line, column);
  const check = (line, column) => assert.ok(view.selection.isEqual(caret(line, column)),
    'Expected caret at ' + [line, column] + ', got ' + JSON.stringify(view.selection));
  view.selection = caret(1, header.length);
  await command('smartIndent.newLine');
  assert.equal(doc.lineAt(2).text, unit.repeat(2));
  check(2, 2 * unit.length);
  await command('type', { text: 'work();' });
  await command('smartIndent.newLine');
  assert.equal(doc.lineAt(3).text, unit);
  check(3, unit.length);
  await command('undo');
  assert.equal(doc.lineAt(2).text, unit.repeat(2) + 'work();');
  assert.equal(doc.lineAt(3).text, '}');

  const body = ['void f() {', header, '    call("$1");', '   done();', unit + 'next();', '}'];
  const target = await vscode.workspace.openTextDocument({ content: body.join('\r\n'), language });
  const editor = await vscode.window.showTextDocument(target);
  editor.options = { tabSize: 4, indentSize: 4, insertSpaces };
  const wrapped = ['void f() {', header, unit + '{', unit.repeat(2) + 'call("$1");',
    unit.repeat(2) + 'done();', unit + '}', unit + 'next();', '}'];
  for (const selection of [new vscode.Selection(2, 4, 3, body[3].length),
    new vscode.Selection(4, 0, 2, 0), new vscode.Selection(2, 0, 4, unit.length)]) {
    editor.selection = selection;
    await command('smartIndent.wrapBraces');
    assert.equal(target.getText(), wrapped.join('\r\n'));
    assert.ok(editor.selection.isEqual(caret(5, unit.length + 1)));
    await command('undo');
    assert.equal(target.getText(), body.join('\r\n'));
  }
  editor.selection = new vscode.Selection(3, 3, 3, 7);
  await command('smartIndent.wrapBraces');
  assert.equal(target.lineAt(3).text, '   {done}();');

  const pair = await vscode.workspace.openTextDocument({ content: 'void f() {  }', language });
  const pairView = await vscode.window.showTextDocument(pair);
  pairView.options = { tabSize: 4, indentSize: 4, insertSpaces };
  pairView.selection = caret(0, 10);
  await command('smartIndent.newLine');
  assert.equal(pair.getText().replace(/\r\n/g, '\n'), 'void f() {\n' + unit + '\n}');
  assert.ok(pairView.selection.isEqual(caret(1, unit.length)));
  await command('undo');
  assert.equal(pair.getText(), 'void f() {  }');
}

// Run inside an isolated VS Code extension host without touching the system clipboard.
async function run() {
  const extension = vscode.extensions.getExtension('local-tools.smart-indent');
  await extension.activate();
  assert.equal(extension.packageJSON.displayName, vscode.env.language === 'zh-cn' ? '智能缩进' : 'Smart Indent');
  for (const insertSpaces of [true, false]) await testEditing(insertSpaces);
  const tokenSource = new vscode.CancellationTokenSource();
  const token = tokenSource.token;
  await testLineCopy(token);
  const doc = await vscode.workspace.openTextDocument({ content: 'pre=old!', language: 'cpp' });
  const editor = await vscode.window.showTextDocument(doc);
  editor.options = { tabSize: 4, indentSize: 4, insertSpaces: true };
  const range = new vscode.Selection(0, 4, 0, 7);
  editor.selection = range;
  const data = new vscode.DataTransfer();
  const provide = (ranges = [range]) => provider.provideDocumentPasteEdits(
    doc, ranges, data, { triggerKind: vscode.DocumentPasteTriggerKind.Automatic }, token);
  const setText = text => data.set('text/plain', new vscode.DataTransferItem(text));
  try {
    setText('one');
    assert.equal(await provide(), undefined);
    const throughEnd = new vscode.Selection(0, 4, 0, 8);
    for (const [input, expected, line, column] of [
      ['one\r\n', 'pre=one\n', 1, 0],
      ['\n\n', 'pre=\n\n', 2, 0],
      ['if (x) {\n\t \n\n}\n', 'pre=if (x) {\n    \n    \n}\n', 4, 0],
      ['if (x) {\n', 'pre=if (x) {\n    ', 1, 4]
    ]) {
      editor.selection = throughEnd;
      setText(input);
      const [blankEdit] = await provide([throughEnd]);
      assert.ok(await vscode.workspace.applyEdit(blankEdit.additionalEdit));
      assert.equal(doc.getText().replace(/\r\n/g, '\n'), expected);
      assert.ok(editor.selection.isEmpty && editor.selection.active.isEqual(new vscode.Position(line, column)));
      await vscode.commands.executeCommand('undo');
      assert.equal(doc.getText(), 'pre=old!');
    }
    editor.selection = range;
    setText('foo($1) {\n$0\\path\n\t       }');
    assert.equal(await provide([range, range]), undefined);
    const [edit] = await provide();
    assert.equal(edit.kind.value, 'text.relativeIndent');
    assert.ok(await vscode.workspace.applyEdit(edit.additionalEdit));
    assert.equal(doc.getText().replace(/\r\n/g, '\n'), 'pre=foo($1) {\n    $0\\path\n}!');
    assert.ok(editor.selection.isEmpty && editor.selection.active.isEqual(new vscode.Position(2, 1)));
    await vscode.commands.executeCommand('undo');
    assert.equal(doc.getText(), 'pre=old!');

    setText('a\n\t          b\nc');
    const [siblings] = await provide();
    assert.ok(await vscode.workspace.applyEdit(siblings.additionalEdit));
    assert.equal(doc.getText().replace(/\r\n/g, '\n'), 'pre=a\nb\nc!');

    for (const [originalLine, column, input, expected, end = column] of [
      ['', 0, 'go();', '        go();'],
      ['  \t       ', 1, '  \tgo();', '        go();'],
      ['  ', 2, 'if (x) {\n\nrun();\n}', '        if (x) {\n            \n            run();\n        }'],
      ['          ', 0, 'go();\n', '        go();\n        '],
      ['right();', 0, 'a\nb', '        a\n        b'],
      ['  right();', 2, '  go();', '        go();'],
      ['   \t right();', 1, 'x\n  y ', '        x\n        y '],
      ['    old  \tnew', 2, 'a\nb\n', '        a\n        b\n        ', 7],
      ['    old  \tnew', 4, 'a\nb', '        a\n        b', 7],
      ['a{  \tright', 2, 'x\ny', 'a{x\n    y'],
      ['x  \t  ', 3, '  a\nb', 'x    a\n        b'],
      ['   suffix', 3, 'x\n}\n', '        x\n    }\n    ']
    ]) {
      const before = 'void f() {\n    if (ready) {\n\n';
      const after = '\n    }\n}';
      const original = before + originalLine + after;
      const target = await vscode.workspace.openTextDocument({ content: original, language: 'cpp' });
      const view = await vscode.window.showTextDocument(target);
      view.options = { tabSize: 4, indentSize: 4, insertSpaces: true };
      const caret = new vscode.Selection(3, column, 3, end);
      view.selection = caret;
      setText(input);
      const [paste] = await provider.provideDocumentPasteEdits(target, [caret], data, {}, token);
      assert.ok(await vscode.workspace.applyEdit(paste.additionalEdit));
      const suffix = originalLine.slice(end);
      assert.equal(target.getText().replace(/\r\n/g, '\n'), before + expected + suffix + after);
      const lines = expected.split('\n');
      assert.ok(view.selection.isEmpty && view.selection.active.isEqual(
        new vscode.Position(3 + lines.length - 1, lines.at(-1).length)));
      await vscode.commands.executeCommand('undo');
      assert.equal(target.getText().replace(/\r\n/g, '\n'), original);
    }
    for (const insertSpaces of [true, false]) {
      const original = 'void f() {\n\told();\n}';
      const target = await vscode.workspace.openTextDocument({ content: original, language: 'cpp' });
      const view = await vscode.window.showTextDocument(target);
      view.options = { tabSize: 4, indentSize: 4, insertSpaces };
      const selection = new vscode.Selection(1, 1, 1, 7);
      view.selection = selection;
      setText('  if (x) {\nfoo(a,\n b);\n}');
      const [paste] = await provider.provideDocumentPasteEdits(target, [selection], data, {}, token);
      assert.ok(await vscode.workspace.applyEdit(paste.additionalEdit));
      const indent = insertSpaces ? '    ' : '\t';
      const expected = ['void f() {', indent + 'if (x) {', indent.repeat(2) + 'foo(a,',
        indent.repeat(3) + 'b);', indent + '}', '}'];
      assert.equal(target.getText().replace(/\r\n/g, '\n'), expected.join('\n'));
      await vscode.commands.executeCommand('undo');
      assert.equal(target.getText().replace(/\r\n/g, '\n'), original);
      const raw = 'auto s = R"tag(first  \t \n  second  \n\t)tag";';
      view.selection = selection;
      setText('\t ' + raw.replace(/\n/g, '\r\n'));
      const [literal] = await provider.provideDocumentPasteEdits(target, [selection], data, {}, token);
      assert.ok(await vscode.workspace.applyEdit(literal.additionalEdit));
      assert.equal(target.getText().replace(/\r\n/g, '\n'), 'void f() {\n' + indent + raw + '\n}');
      await vscode.commands.executeCommand('undo');
      assert.equal(target.getText().replace(/\r\n/g, '\n'), original);
    }
    tokenSource.cancel();
    assert.equal(await provide(), undefined);
    console.log('Relative paste host tests passed');
  } finally {
    tokenSource.dispose();
  }
}

module.exports = { run };
