'use strict';

const vscode = require('vscode');
const assert = require('node:assert/strict');
// Match the extension loader's drive-letter casing on Windows. Requiring a
// second instance would bypass the session registered during activation.
const extension = vscode.extensions.getExtension('local-tools.smart-indent');
const { provider } = require(vscode.Uri.joinPath(extension.extensionUri, 'src', 'extension.js').fsPath);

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

async function testIndentedLineCopy(token, insertSpaces) {
  const unit = insertSpaces ? '    ' : '\t';
  const eol = insertSpaces ? '\n' : '\r\n';
  const fromEol = insertSpaces ? '\r\n' : '\n';
  const target = ' \t  target();  ';
  const lines = ['void f() {', unit + 'if (ok) {', target, unit + '}', '}'];
  const original = lines.join(eol);
  const document = await vscode.workspace.openTextDocument({ content: original, language: 'cpp' });
  const editor = await vscode.window.showTextDocument(document);
  editor.options = { insertSpaces, tabSize: 4, indentSize: 4 };
  const enabled = vscode.workspace.getConfiguration('editor', document).get('emptySelectionClipboard');
  const { Automatic, PasteAs } = vscode.DocumentPasteTriggerKind;
  const copied = ' \tlog("$1");  ';
  const formatted = unit.repeat(2) + 'log("$1");  ';
  let data = new vscode.DataTransfer();
  const setText = value => data.set('text/plain', new vscode.DataTransferItem(value));
  const mark = fromEmpty => data.set('vscode-editor-data',
    new vscode.DataTransferItem(JSON.stringify({ version: 1, isFromEmptySelection: fromEmpty })));
  const paste = async (column, expected, triggerKind = Automatic, end = column) => {
    const range = new vscode.Selection(2, column, 2, end);
    editor.selection = range;
    const [edit] = await provider.provideDocumentPasteEdits(document, [range], data, { triggerKind }, token);
    assert.ok(await vscode.workspace.applyEdit(edit.additionalEdit));
    assert.equal(document.getText(), [lines[0], lines[1], ...expected, ...lines.slice(3)].join(eol));
    const caretColumn = expected[1] === target ? column : unit.length * 2;
    const caret = new vscode.Selection(3, caretColumn, 3, caretColumn);
    for (let i = 0; i < 50 && !editor.selection.isEqual(caret); i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(editor.selection.isEqual(caret), 'expected paste caret at column ' + caretColumn);
    await vscode.commands.executeCommand('undo');
    assert.equal(document.getText(), original, 'undo restores the complete target line');
  };
  mark(true);
  setText(copied + fromEol);
  const ordinary = [formatted, unit.repeat(2) + target.slice(2)];
  if (!enabled) {
    await paste(2, ordinary);
    return;
  }
  for (const column of [0, 1, 2, 4, 6, target.length]) await paste(column, [formatted, target]);
  await paste(2, ordinary, PasteAs);
  await paste(2, [formatted, unit.repeat(2) + target.slice(5)], Automatic, 5);
  mark(false);
  await paste(2, ordinary);
  data = new vscode.DataTransfer();
  setText(copied + fromEol);
  provider.prepareDocumentPaste(document, [document.lineAt(0).range], data, token);
  await paste(6, [formatted, target]);
  setText(fromEol);
  await paste(4, [unit.repeat(2), target]);
  setText('     }' + fromEol);
  await paste(2, [unit + '}', target]);
}

async function testSwitchToPlainText(token, insertSpaces) {
  const eol = insertSpaces ? '\n' : '\r\n';
  const copiedEol = insertSpaces ? '\r\n' : '\n';
  const unit = insertSpaces ? '    ' : '\t';
  const target = '  \t target();  ';
  const original = ['void f() {', unit + 'if (ok) {', target, unit + '}', '}'];
  const document = await vscode.workspace.openTextDocument({ content: original.join(eol), language: 'cpp' });
  const editor = await vscode.window.showTextDocument(document);
  editor.options = { insertSpaces, tabSize: 4, indentSize: 4 };
  if (!vscode.workspace.getConfiguration('editor', document).get('emptySelectionClipboard')) return;
  const command = vscode.commands.executeCommand;
  const expected = body => [...original.slice(0, 2), body, ...original.slice(2)].join(eol);
  for (const [column, copied] of [[0, '\tlog();'], [2, ' \t call();'], [7, ' \tlog("$1");  '],
    [target.length, 'work();'], [6, '']]) {
    const caret = new vscode.Selection(2, column, 2, column);
    editor.selection = caret;
    const data = new vscode.DataTransfer();
    const text = copied + copiedEol;
    data.set('text/plain', new vscode.DataTransferItem(text));
    data.set('vscode-editor-data', new vscode.DataTransferItem(JSON.stringify({ isFromEmptySelection: true })));
    const [edit] = await provider.provideDocumentPasteEdits(document, [caret], data,
      { triggerKind: vscode.DocumentPasteTriggerKind.Automatic }, token);
    assert.ok(await vscode.workspace.applyEdit(edit.additionalEdit));
    assert.equal(document.getText(), expected(unit.repeat(2) + copied.trimStart()));

    // Replay the post-paste menu's undo and built-in Insert Plain Text
    // snippet. VS Code can normalize the tabs on both sides of the newline.
    await command('undo');
    assert.equal(document.getText(), original.join(eol));
    const plain = new vscode.WorkspaceEdit();
    const snippet = new vscode.SnippetString().appendText(text).appendTabstop(0);
    plain.set(document.uri, [vscode.SnippetTextEdit.insert(caret.start, snippet)]);
    assert.ok(await vscode.workspace.applyEdit(plain));
    const finalCaret = new vscode.Selection(3, column, 3, column);
    for (let i = 0; i < 80; i++) {
      if (document.getText() === expected(copied) && editor.selection.isEqual(finalCaret)) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(document.getText(), expected(copied), 'plain whole line at column ' + column);
    assert.ok(editor.selection.isEqual(finalCaret), 'plain paste keeps the original column ' + column);
    await command('undo');
    if (document.lineCount === original.length + 1) await command('undo');
    assert.equal(document.getText(), original.join(eol));
  }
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

async function testCppRegressions(token, insertSpaces) {
  const unit = insertSpaces ? '  ' : '\t';
  const eol = insertSpaces ? '\r\n' : '\n';
  const command = vscode.commands.executeCommand;
  const show = async lines => {
    const document = await vscode.workspace.openTextDocument({ content: lines.join(eol), language: 'cpp' });
    const editor = await vscode.window.showTextDocument(document);
    editor.options = { insertSpaces, tabSize: 4, indentSize: 2 };
    return editor;
  };
  const header = unit + 'if (ok) ';
  const body = ['void f() {', header + 'a();', unit + 'b(); // last', '}'];
  const wrap = await show(body);
  wrap.selection = new vscode.Selection(2, body[2].length, 1, header.length);
  await command('smartIndent.wrapBraces');
  assert.equal(wrap.document.getText(), [body[0], header + '{a();', unit.repeat(2) + 'b(); // last',
    unit + '}', '}'].join(eol));
  assert.ok(wrap.selection.active.isEqual(new vscode.Position(3, unit.length + 1)));
  await command('undo');
  assert.equal(wrap.document.getText(), body.join(eol));

  const start = unit.repeat(2) + 'return Point{';
  const lines = ['Point f() {', header.trimEnd(), start + '};', '}'];
  const enter = await show(lines);
  enter.selection = new vscode.Selection(2, start.length, 2, start.length);
  await command('smartIndent.newLine');
  assert.equal(enter.document.getText(), [lines[0], lines[1], start, unit.repeat(3),
    unit.repeat(2) + '};', '}'].join(eol));
  await command('undo');
  assert.equal(enter.document.getText(), lines.join(eol));

  const paste = await show(['struct C {', unit + 'old', '};']);
  const data = new vscode.DataTransfer();
  const source = ' \tpublic: int x;\n  private: int y;\nvoid f() {\nif (a)\nif (b)\nreturn {};\nelse\nrun();\n}';
  data.set('text/plain', new vscode.DataTransferItem(source));
  paste.selection = new vscode.Selection(1, unit.length, 1, unit.length + 3);
  const [edit] = await provider.provideDocumentPasteEdits(paste.document, [paste.selection], data, {}, token);
  assert.ok(await vscode.workspace.applyEdit(edit.additionalEdit));
  const expected = ['struct C {', 'public: int x;', 'private: int y;', unit + 'void f() {',
    unit.repeat(2) + 'if (a)', unit.repeat(3) + 'if (b)', unit.repeat(4) + 'return {};',
    unit.repeat(3) + 'else', unit.repeat(4) + 'run();', unit + '}', '};'].join(eol);
  assert.equal(paste.document.getText(), expected);
  await command('undo');
  assert.equal(paste.document.getText(), ['struct C {', unit + 'old', '};'].join(eol));
  await command('redo');
  assert.equal(paste.document.getText(), expected);
}

async function testAccessLabels(insertSpaces) {
  const unit = insertSpaces ? '    ' : '\t';
  const eol = insertSpaces ? '\n' : '\r\n';
  const lines = ['struct{', unit + 'private', unit + 'class Inner', unit + '{',
    unit.repeat(2) + 'public // members', unit.repeat(2) + 'protected', unit + '};', unit + 'public', '};'];
  const original = lines.join(eol);
  const doc = await vscode.workspace.openTextDocument({ content: original, language: 'cpp' });
  const editor = await vscode.window.showTextDocument(doc);
  editor.options = { insertSpaces, tabSize: 4, indentSize: 4 };
  const command = vscode.commands.executeCommand;
  for (const [line, label, indent] of [
    [1, 'private', ''], [4, 'public', unit], [5, 'protected', unit], [7, 'public', '']
  ]) {
    const column = lines[line].indexOf(label) + label.length;
    const tail = lines[line].slice(column);
    editor.selection = new vscode.Selection(line, column, line, column);
    await command('type', { text: ':' });
    const expected = indent + label + ':';
    // VS Code can notify the host about the text before the updated caret.
    const caret = new vscode.Selection(line, expected.length, line, expected.length);
    for (let i = 0; i < 50; i++) {
      if (doc.lineAt(line).text === expected + tail && editor.selection.isEqual(caret)) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(doc.lineAt(line).text, expected + tail);
    assert.ok(editor.selection.isEqual(caret),
      'Expected caret after ' + label + ': at ' + [line, expected.length] + ', got ' + JSON.stringify(editor.selection));
    if (!tail) {
      await command('smartIndent.newLine');
      assert.equal(doc.lineAt(line + 1).text, indent + unit);
      await command('undo');
    }
    await command('undo');
    assert.equal(doc.getText(), original, 'undo colon and indentation together');
    await command('redo');
    assert.equal(doc.lineAt(line).text, expected + tail);
    await command('undo');
  }
}

async function testAccessLabelGuards() {
  const lines = ['class C {', '    void f() {', '        private', '    }',
    '    /*', '      public', '    */', '    const char *s = R"tag(', '  private', ')tag";', '};'];
  const doc = await vscode.workspace.openTextDocument({ content: lines.join('\n'), language: 'cpp' });
  const editor = await vscode.window.showTextDocument(doc);
  for (const line of [2, 5, 8]) {
    const column = lines[line].length;
    editor.selection = new vscode.Selection(line, column, line, column);
    await vscode.commands.executeCommand('type', { text: ':' });
    lines[line] += ':';
  }
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(doc.getText().replace(/\r\n/g, '\n'), lines.join('\n'));
}

async function testExternalDrop(token, insertSpaces) {
  const original = 'void f() {\n    \tright();\n}';
  const doc = await vscode.workspace.openTextDocument({ content: original, language: 'cpp' });
  const editor = await vscode.window.showTextDocument(doc);
  editor.options = { insertSpaces, tabSize: 4, indentSize: 4 };
  const position = new vscode.Position(1, 4);
  const data = new vscode.DataTransfer();
  const provide = () => provider.provideDocumentDropEdits(doc, position, data, token);
  assert.equal(await provide(), undefined);
  data.set('text/plain', new vscode.DataTransferItem('\t if (a) {\r\n\t \r\n   use("$1");\r\n  }'));
  const [edit] = await provide();
  assert.ok(edit instanceof vscode.DocumentDropEdit);
  assert.ok(await vscode.workspace.applyEdit(edit.additionalEdit));
  const unit = insertSpaces ? '    ' : '\t';
  assert.equal(doc.getText().replace(/\r\n/g, '\n'), ['void f() {', unit + 'if (a) {',
    unit.repeat(2), unit.repeat(2) + 'use("$1");', unit + '}\tright();', '}'].join('\n'));
  await vscode.commands.executeCommand('undo');
  assert.equal(doc.getText().replace(/\r\n/g, '\n'), original);
  data.set('text/uri-list', new vscode.DataTransferItem('file:///file.cpp'));
  assert.equal(await provide(), undefined);
}

// Use real editor operations and synthesize the destination selection that
// Monaco's drag command normally supplies along with the document change.
async function testInternalDrop(copy, down, insertSpaces) {
  const unit = insertSpaces ? '    ' : '\t';
  const eol = insertSpaces ? '\n' : '\r\n';
  const block = ['\t\t if (x) {', '   run();', '\t}'].join(eol);
  const before = 'void f() {' + eol + unit + 'if (ok) {' + eol + '  ';
  const after = eol + unit + '}' + eol + '}';
  const original = down ? block + eol + before + after : before + after + eol + block;
  const doc = await vscode.workspace.openTextDocument({ content: original, language: 'cpp' });
  const editor = await vscode.window.showTextDocument(doc);
  editor.options = { insertSpaces, tabSize: 4, indentSize: 4 };
  const from = original.indexOf(block);
  const to = original.indexOf(before) + before.length;
  const source = new vscode.Selection(doc.positionAt(from + block.length), doc.positionAt(from));
  editor.selection = source;
  const resultingOffset = down && !copy ? to - block.length : to;
  const wait = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
  // Exercise both a quick release and a stationary selection with time to warm.
  await wait(down ? 120 : 20);
  const events = [];
  const subscription = vscode.workspace.onDidChangeTextDocument(event => {
    if (event.document === doc && event.contentChanges.length) events.push(event.contentChanges);
  });
  assert.ok(await editor.edit(b => {
    if (!copy) b.delete(source);
    b.insert(doc.positionAt(to), block);
  }));
  editor.selection = new vscode.Selection(doc.positionAt(resultingOffset),
    doc.positionAt(resultingOffset + block.length));
  const formatted = [unit.repeat(2) + 'if (x) {', unit.repeat(3) + 'run();',
    unit.repeat(2) + '}'].join(eol);
  const result = before.slice(0, -2) + formatted + after;
  const expected = down ? (copy ? block : '') + eol + result : result + eol + (copy ? block : '');
  for (let n = 0; n < 40 && doc.getText() !== expected; n++) await wait();
  subscription.dispose();
  assert.equal(doc.getText(), expected);
  assert.equal(events.length, 2, 'one native drop and one correction');
  for (const edit of events[1]) {
    assert.equal(edit.range.isSingleLine, true);
    assert.match(edit.text, /^[ \t]*$/);
  }
  await wait();
  assert.equal(doc.getText(editor.selection), formatted);
  await vscode.commands.executeCommand('undo');
  assert.equal(doc.getText(), expected.replace(formatted, '  ' + block));
  await vscode.commands.executeCommand('undo');
  assert.equal(doc.getText(), original);
  await vscode.commands.executeCommand('redo');
  await vscode.commands.executeCommand('redo');
  await wait();
  assert.equal(doc.getText(), expected);
}

async function testPasteSelector(token) {
  const editor = () => vscode.workspace.getConfiguration('editor');
  const smart = () => vscode.workspace.getConfiguration('smartIndent');
  const selector = 'pasteAs.showPasteSelector';
  const preferences = editor().get('pasteAs.preferences');
  const dropSelector = editor().get('dropIntoEditor.showDropSelector');
  assert.equal(smart().get('showPasteSelector'), false);
  assert.equal(editor().get(selector), 'never');
  assert.equal(editor().inspect(selector).globalValue, undefined);

  const toggle = async value => {
    await smart().update('showPasteSelector', value, vscode.ConfigurationTarget.Global);
    const expected = value ? 'afterPaste' : 'never';
    for (let i = 0; i < 150 && editor().get(selector) !== expected; i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(editor().get(selector), expected);
    assert.equal(editor().get('pasteAs.enabled'), true);
    assert.deepEqual(editor().get('pasteAs.preferences'), preferences);
    assert.equal(editor().get('dropIntoEditor.showDropSelector'), dropSelector);
  };
  try {
    await toggle(true);
    for (const spaces of [true, false]) await testSwitchToPlainText(token, spaces);
    await toggle(false);
    await testIndentedLineCopy(token, true);
    await toggle(true);
  } finally {
    await toggle(undefined);
  }
  assert.equal(editor().inspect(selector).globalValue, undefined);
}

// Run inside an isolated VS Code extension host without touching the system clipboard.
async function run() {
  await extension.activate();
  assert.equal(vscode.workspace.getConfiguration('editor').get('pasteAs.preferences')[0], 'text.relativeIndent');
  assert.equal(extension.packageJSON.displayName, vscode.env.language === 'zh-cn' ? '智能缩进' : 'Smart Indent');
  for (const insertSpaces of [true, false]) await testAccessLabels(insertSpaces);
  await testAccessLabelGuards();
  for (const insertSpaces of [true, false]) await testEditing(insertSpaces);
  const tokenSource = new vscode.CancellationTokenSource();
  const token = tokenSource.token;
  for (const spaces of [false, true]) {
    await testCppRegressions(token, spaces);
    await testExternalDrop(token, spaces);
    for (const down of [false, true]) {
      for (const copy of [false, true]) await testInternalDrop(copy, down, spaces);
    }
  }
  await testLineCopy(token);
  for (const spaces of [true, false]) await testIndentedLineCopy(token, spaces);
  await testPasteSelector(token);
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
      ['x  \t  ', 3, '  a\nb', 'x  a\n        b'],
      ['a =  + b;', 4, ' \t   item', 'a = item'],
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
