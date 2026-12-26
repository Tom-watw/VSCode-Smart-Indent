'use strict';

const vscode = require('vscode');
const { planPaste, cppLanguages } = require('./indent');
const { documentChanged, stateBefore, planNewLine, planWrap } = require('./editing');

const kind = vscode.DocumentDropOrPasteEditKind.Text.append('relativeIndent');
const lineCopyMime = 'application/vnd.local-tools.smart-indent.line';

async function isLineCopy(data, text) {
  // VS Code exposes this metadata on editor copies, including across windows.
  const editorData = data.get('vscode-editor-data');
  if (editorData) {
    try {
      const metadata = JSON.parse(await editorData.asString());
      if (typeof metadata?.isFromEmptySelection === 'boolean') {
        return metadata.isFromEmptySelection;
      }
    } catch {
      // Some clipboard providers omit or rewrite the editor metadata.
    }
  }

  // The copy range excludes the newline VS Code adds for an empty selection.
  // A manual selection including the newline would span two source lines.
  return data.get(lineCopyMime) !== undefined && /^[^\r\n]*(?:\r\n|\r|\n)$/.test(text);
}

function getOptions(document) {
  const active = vscode.window.activeTextEditor;
  const editor = active?.document === document ? active :
    vscode.window.visibleTextEditors.find(item => item.document === document);
  return editor?.options;
}

function* precedingLines(document, end, token) {
  // C++ blocks, raw strings and preprocessor continuations may start anywhere.
  let start = 0;
  if (!cppLanguages.has(document.languageId)) {
    while (end > 0 && document.lineAt(end - 1).isEmptyOrWhitespace) end--;
    start = Math.max(0, end - 250);
  }
  for (let line = start; line < end && !token.isCancellationRequested; line++) {
    yield document.lineAt(line).text;
  }
}

const provider = {
  prepareDocumentPaste(document, ranges, data, token) {
    if (token.isCancellationRequested || ranges.length !== 1) return;
    const [source] = ranges;
    if (!source.isSingleLine || source.start.character !== 0) return;
    if (source.end.character !== document.lineAt(source.start.line).text.length) return;
    // Same-window fallback. Store only a marker, never the copied text.
    data.set(lineCopyMime, new vscode.DataTransferItem('1'));
  },

  async provideDocumentPasteEdits(document, ranges, data, context, token) {
    if (ranges.length !== 1 || token.isCancellationRequested) return;
    if (context.only && !context.only.contains(kind)) return;
    const config = vscode.workspace.getConfiguration('smartIndent', document);
    if (!config.get('enabled', true)) return;
    const text = await data.get('text/plain')?.asString();
    if (!text || token.isCancellationRequested) return;

    // Returning no edit lets VS Code apply its native pasteOnNewLine behavior.
    if (context.triggerKind !== vscode.DocumentPasteTriggerKind.PasteAs &&
        vscode.workspace.getConfiguration('editor', document).get('emptySelectionClipboard', true) &&
        await isLineCopy(data, text)) return;
    if (token.isCancellationRequested) return;

    const [range] = ranges;
    const line = document.lineAt(range.start.line);
    const prefix = line.text.slice(0, range.start.character);
    if (/\S/.test(prefix) && !/[\r\n]/.test(text)) return;

    const options = getOptions(document);
    if (!options) return;
    const plan = planPaste({
      text, prefix,
      suffix: document.lineAt(range.end.line).text.slice(range.end.character),
      preceding: precedingLines(document, range.start.line, token),
      options: {
        language: document.languageId,
        tabSize: options.tabSize,
        indentSize: options.indentSize,
        insertSpaces: options.insertSpaces,
        alignToCursor: config.get('alignToCursor', true)
      }
    });
    if (token.isCancellationRequested) return;

    // A normal paste edit is re-indented by the snippet engine. Use a literal
    // snippet with keepWhitespace to apply our computed indentation exactly once.
    const snippet = new vscode.SnippetString().appendText(plan.text).appendTabstop(0);
    // Expand only to the left. Everything after the original selection stays literal.
    const target = plan.replacePrefix ? new vscode.Range(line.range.start, range.end) : range;
    const replacement = vscode.SnippetTextEdit.replace(target, snippet);
    replacement.keepWhitespace = true;
    const edit = new vscode.DocumentPasteEdit('', '重新计算缩进并粘贴', kind);
    edit.additionalEdit = new vscode.WorkspaceEdit();
    edit.additionalEdit.set(document.uri, [replacement]);
    return [edit];
  }
};

function insert(editor, range, before, after = '') {
  const snippet = new vscode.SnippetString().appendText(before).appendTabstop(0).appendText(after);
  return editor.insertSnippet(snippet, range, {
    undoStopBefore: true, undoStopAfter: true, keepWhitespace: true
  });
}

function smartEdit(wrap) {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return;
  const { document, selection } = editor;
  const native = () => vscode.commands.executeCommand('default:type', { text: wrap ? '{' : '\n' });
  const config = vscode.workspace.getConfiguration('smartIndent', document);
  if (!cppLanguages.has(document.languageId) || editor.selections.length !== 1 ||
      !config.get('enabled') || !config.get(wrap ? 'wrapSelection' : 'indentOnEnter') ||
      (wrap ? selection.isSingleLine : !selection.isEmpty)) return native();

  const { start } = selection;
  const line = document.lineAt(start.line);
  const prefix = line.text.slice(0, start.character);
  const state = stateBefore(document, start.line, editor.options);
  if (!wrap) {
    const plan = planNewLine(state, prefix, line.text.slice(start.character));
    if (!plan) return native();
    const range = new vscode.Range(plan.replacePrefix ? line.range.start : start,
      start.translate(0, plan.skip));
    return insert(editor, range, plan.before, plan.after);
  }

  // A line selection may include the newline and some indentation of the
  // following line. Leave both outside the edit to preserve that line exactly.
  let { end } = selection;
  if (!/\S/.test(prefix) && end.character <= document.lineAt(end.line).firstNonWhitespaceCharacterIndex) {
    end = document.lineAt(end.line - 1).range.end;
  }
  const selected = document.getText(new vscode.Range(start, end));
  const suffix = document.lineAt(end.line).text.slice(end.character);
  let previous = '';
  for (let i = start.line - 1; i >= 0 && !previous.trim(); i--) previous = document.lineAt(i).text;
  const plan = planWrap(state, prefix, selected, suffix, previous);
  if (!plan) return native();
  return insert(editor, new vscode.Range(plan.replacePrefix ? line.range.start : start, end), plan.text);
}

async function activate(context) {
  // The former package can still own Enter, Shift+[ and the paste provider.
  const legacy = !!vscode.extensions.getExtension('local-tools.relative-paste');
  await vscode.commands.executeCommand('setContext', 'smartIndent.legacyActive', legacy);
  if (legacy) {
    const chinese = vscode.env.language === 'zh-cn';
    const manage = chinese ? '查看旧版' : 'Show previous extension';
    vscode.window.showWarningMessage(chinese
      ? '智能缩进已暂停。请禁用旧版 local-tools.relative-paste，然后重新加载窗口。'
      : 'Smart Indent is paused. Disable local-tools.relative-paste and reload the window.',
    manage).then(choice => {
      if (choice === manage) return vscode.commands.executeCommand(
        'workbench.extensions.search', '@id:local-tools.relative-paste');
    });
    return;
  }
  context.subscriptions.push(
    vscode.workspace.onDidChangeTextDocument(documentChanged),
    vscode.commands.registerCommand('smartIndent.newLine', () => smartEdit(false)),
    vscode.commands.registerCommand('smartIndent.wrapBraces', () => smartEdit(true))
  );
  context.subscriptions.push(vscode.languages.registerDocumentPasteEditProvider(
    '*', provider, {
      providedPasteEditKinds: [kind],
      copyMimeTypes: [lineCopyMime],
      pasteMimeTypes: ['text/plain', lineCopyMime]
    }
  ));
}

module.exports = { activate, provider };
