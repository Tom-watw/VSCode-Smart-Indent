'use strict';

const vscode = require('vscode');
const { planPaste, cppLanguages } = require('./indent');

const kind = vscode.DocumentDropOrPasteEditKind.Text.append('relativeIndent');
const lineCopyMime = 'application/vnd.local-tools.relative-paste.line';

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
    const config = vscode.workspace.getConfiguration('relativePaste', document);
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

function activate(context) {
  context.subscriptions.push(vscode.languages.registerDocumentPasteEditProvider(
    '*', provider, {
      providedPasteEditKinds: [kind],
      copyMimeTypes: [lineCopyMime],
      pasteMimeTypes: ['text/plain', lineCopyMime]
    }
  ));
}

module.exports = { activate, provider };
