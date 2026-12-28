'use strict';

// The post-paste selector undoes the selected edit, then applies the new
// provider's edit at the original caret. The built-in plain text provider
// inserts a snippet there without the normal whole-line paste metadata.
class LinePasteSwitch {
  phase = 'insert';

  constructor(document, position, copied, adjusted) {
    this.line = position.line;
    this.column = position.character;
    this.original = document.lineAt(this.line).text;
    this.copied = copied.replace(/(?:\r\n|\n|\r)$/, '');
    this.adjusted = adjusted.replace(/(?:\r\n|\n|\r)$/, '');
    this.version = document.version;
  }

  // Only accept consecutive changes to this exact line. Any other edit,
  // including redo, ends the session. A plain Undo alone must stay undone.
  advance(document, change, reason, undoReason, now) {
    const phase = this.phase;
    this.phase = 'done';
    if (document.version !== this.version + 1 || change.range.start.line !== this.line) return;
    this.version = document.version;
    const { start, end } = change.range;
    if (phase === 'undo') {
      if (reason === undoReason && start.character === 0 && end.line === this.line + 1 &&
          end.character === 0 && change.text === '' && document.lineAt(this.line).text === this.original) {
        this.phase = 'plain';
        this.deadline = now + 500;
      }
      return;
    }
    if (reason != null || change.rangeLength !== 0) return;
    const match = /^([^\r\n]*)(\r\n|\n|\r)([ \t]*)$/.exec(change.text);
    if (!match) return;
    const [, body, eol, padding] = match;
    if (phase === 'insert') {
      if (start.character === 0 && body === this.adjusted && !padding) this.phase = 'undo';
      return;
    }
    if (phase !== 'plain' || now > this.deadline || start.character !== this.column) return;
    // Snippet insertion may convert tabs to spaces and indent the second
    // line. Never accept a change to any other part of the copied content.
    if (body.replace(/^[ \t]+/, '') !== this.copied.replace(/^[ \t]+/, '')) return;
    const prefix = this.original.slice(0, this.column);
    if (document.lineAt(this.line).text !== prefix + body ||
        document.lineAt(this.line + 1).text !== padding + this.original.slice(this.column)) return;
    if (prefix + body === this.copied && padding === prefix) return;
    return { line: this.line, endColumn: padding.length, text: this.copied + eol + prefix };
  }
}

function trackLinePasteSwitch(vscode) {
  let pending;
  const clear = () => {
    clearTimeout(pending?.timer);
    pending = undefined;
  };
  const { window, workspace } = vscode;
  const changed = workspace.onDidChangeTextDocument(({ document, contentChanges, reason }) => {
    if (!pending || pending.editor.document !== document || !contentChanges.length) return;
    const { editor, session } = pending;
    if (editor !== window.activeTextEditor || contentChanges.length !== 1 ||
        editor.selections.length !== 1) return clear();
    const repair = session.advance(document, contentChanges[0], reason, vscode.TextDocumentChangeReason.Undo,
      Date.now());
    if (session.phase === 'plain') pending.timer = setTimeout(clear, 500);
    if (session.phase === 'done') clear();
    if (!repair || !workspace.getConfiguration('smartIndent', document).get('enabled', true) ||
        !workspace.getConfiguration('editor', document).get('emptySelectionClipboard', true)) return;

    const range = new vscode.Range(repair.line, 0, repair.line + 1, repair.endColumn);
    const snippet = new vscode.SnippetString().appendText(repair.text).appendTabstop(0);
    editor.insertSnippet(snippet, range, {
      keepWhitespace: true, undoStopBefore: false, undoStopAfter: true
    }).then(undefined, error => console.warn('Smart Indent could not restore whole-line paste.', error));
  });
  const focus = window.onDidChangeActiveTextEditor(clear);
  return {
    clear,
    prepare(document, position, copied, adjusted) {
      const editor = window.activeTextEditor;
      if (editor?.document === document && editor.selections.length === 1) {
        pending = { editor, session: new LinePasteSwitch(document, position, copied, adjusted) };
      }
    },
    dispose() {
      clear();
      changed.dispose();
      focus.dispose();
    }
  };
}

module.exports = { LinePasteSwitch, trackLinePasteSwitch };
