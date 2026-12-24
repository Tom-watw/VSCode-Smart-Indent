'use strict';

const vscode = require('vscode');
const assert = require('node:assert/strict');
const { provider } = require('../src/extension');

// Run inside an isolated VS Code extension host without touching the system clipboard.
async function run() {
  const extension = vscode.extensions.getExtension('local-tools.relative-paste');
  await extension.activate();
  const tokenSource = new vscode.CancellationTokenSource();
  const token = tokenSource.token;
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
      ['one\r\n', 'pre=one\n    ', 1, 4],
      ['\n\n', 'pre=\n    \n    ', 2, 4],
      ['if (x) {\n\t \n\n}\n', 'pre=if (x) {\n        \n        \n    }\n    ', 4, 4],
      ['if (x) {\n', 'pre=if (x) {\n        ', 1, 8]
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
    assert.equal(doc.getText().replace(/\r\n/g, '\n'), 'pre=foo($1) {\n        $0\\path\n    }!');
    assert.ok(editor.selection.isEmpty && editor.selection.active.isEqual(new vscode.Position(2, 5)));
    await vscode.commands.executeCommand('undo');
    assert.equal(doc.getText(), 'pre=old!');

    setText('a\n\t          b\nc');
    const [siblings] = await provide();
    assert.ok(await vscode.workspace.applyEdit(siblings.additionalEdit));
    assert.equal(doc.getText().replace(/\r\n/g, '\n'), 'pre=a\n    b\n    c!');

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
      ['a{  \tright', 2, 'x\ny', 'a{x\n  y'],
      ['x  \t  ', 3, '  a\nb', 'x    a\n     b'],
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
    tokenSource.cancel();
    assert.equal(await provide(), undefined);
    console.log('Relative paste host tests passed');
  } finally {
    tokenSource.dispose();
  }
}

module.exports = { run };
