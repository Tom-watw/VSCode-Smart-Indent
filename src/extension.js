'use strict';

const vscode = require('vscode');
const { reindent } = require('./indent');

const kind = vscode.DocumentDropOrPasteEditKind.Text.append('relativeIndent');

function getOptions(document) {
  const active = vscode.window.activeTextEditor;
  const editor = active?.document === document ? active :
    vscode.window.visibleTextEditors.find(item => item.document === document);
  return editor?.options;
}

const provider = {
  async provideDocumentPasteEdits(document, ranges, data, context, token) {
    if (ranges.length !== 1 || token.isCancellationRequested) return;
    if (context.only && !context.only.contains(kind)) return;
    const config = vscode.workspace.getConfiguration('relativePaste', document);
    if (!config.get('enabled', true)) return;
    const text = await data.get('text/plain')?.asString();
    if (!text || token.isCancellationRequested) return;

    const [range] = ranges;
    const line = document.lineAt(range.start.line);
    const prefix = line.text.slice(0, range.start.character);
    const adjustStart = !/\S/.test(prefix);
    if (!adjustStart && !/[\r\n]/.test(text)) return;

    const options = getOptions(document);
    if (!options) return;
    let contextLines;
    if (adjustStart) {
      let end = line.lineNumber;
      while (end > 0 && document.lineAt(end - 1).isEmptyOrWhitespace) end--;
      contextLines = [];
      for (let i = Math.max(0, end - 250); i < end; i++) {
        contextLines.push(document.lineAt(i).text);
      }
    }
    const adjusted = reindent(text, prefix, {
      language: document.languageId,
      tabSize: options.tabSize,
      indentSize: options.indentSize,
      insertSpaces: options.insertSpaces,
      alignToCursor: config.get('alignToCursor', true)
    }, contextLines);

    // A normal paste edit is re-indented by the snippet engine. Use a literal
    // snippet with keepWhitespace to apply our computed indentation exactly once.
    const snippet = new vscode.SnippetString().appendText(adjusted).appendTabstop(0);
    // Expand only to the left. Everything after the original selection stays literal.
    const target = adjustStart ? new vscode.Range(line.range.start, range.end) : range;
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
      pasteMimeTypes: ['text/plain']
    }
  ));
}

module.exports = { activate, provider };
