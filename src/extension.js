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
    if (!text || !/[\r\n]/.test(text) || token.isCancellationRequested) return;

    const options = getOptions(document);
    if (!options) return;
    const [range] = ranges;
    const prefix = document.lineAt(range.start.line).text.slice(0, range.start.character);
    const adjusted = reindent(text, prefix, {
      language: document.languageId,
      tabSize: options.tabSize,
      indentSize: options.indentSize,
      insertSpaces: options.insertSpaces,
      alignToCursor: config.get('alignToCursor', false)
    });

    // A normal paste edit is re-indented by the snippet engine. Use a literal
    // snippet with keepWhitespace to apply our computed indentation exactly once.
    const snippet = new vscode.SnippetString().appendText(adjusted).appendTabstop(0);
    const replacement = vscode.SnippetTextEdit.replace(range, snippet);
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
