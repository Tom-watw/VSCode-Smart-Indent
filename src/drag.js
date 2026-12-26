'use strict';

// Monaco handles drags inside an editor before DocumentDropEditProvider.
// A move deletes the old selection and inserts that exact text elsewhere.
// A modifier-drag only inserts. All offsets in the event are pre-edit offsets.
function matchDrop(source, changes) {
  if (changes.length !== 1 && changes.length !== 2) return;
  const insert = changes.find(c => c.rangeLength === 0 && c.text === source.text);
  if (!insert || !insert.text) return;
  const start = insert.rangeOffset;
  const end = source.start + source.text.length;
  if (start > source.start && start < end) return;
  if (changes.length === 1) return start;
  const remove = changes.find(c => c !== insert);
  if (remove.text !== '' || remove.rangeOffset !== source.start ||
      remove.rangeLength !== source.text.length || start === source.start || start === end) return;
  return start > end ? start - remove.rangeLength : start;
}

function trackInternalDrops(vscode, applyDrop) {
  const { window, workspace } = vscode;
  let source;
  let pending;

  function remember(editor) {
    source = undefined;
    pending = undefined;
    if (!editor || editor.selections.length !== 1 || editor.selection.isEmpty) return;
    const { document, selection } = editor;
    const config = workspace.getConfiguration('smartIndent', document);
    if (!config.get('enabled', true) || !config.get('indentOnDrop', true) ||
        !workspace.getConfiguration('editor', document).get('dragAndDrop', true)) return;
    source = {
      editor, version: document.version, start: document.offsetAt(selection.start),
      text: document.getText(selection)
    };
  }

  function changed({ document, contentChanges, reason }) {
    const editor = window.activeTextEditor;
    if (editor?.document !== document || !contentChanges.length) return;
    const before = source;
    source = undefined;
    pending = undefined;
    if (!before || before.editor !== editor || before.version + 1 !== document.version ||
        reason != null || editor.selections.length !== 1) return;
    const start = matchDrop(before, contentChanges);
    if (start === undefined) return;
    const range = new vscode.Range(document.positionAt(start),
      document.positionAt(start + before.text.length));
    if (document.getText(range) !== before.text) return;
    const candidate = { editor, range, version: document.version };
    pending = candidate;
    // Don't let a later manual selection confirm an unrelated edit.
    setTimeout(() => {
      if (pending === candidate) pending = undefined;
    }, 250);
    // When copying immediately before the source, the new selection has the
    // same coordinates. VS Code may omit the selection notification.
    if (start === before.start) {
      setTimeout(() => {
        if (pending === candidate) selected({ textEditor: editor });
      }, 0);
    }
  }

  function selected({ textEditor: editor, kind }) {
    if (editor !== window.activeTextEditor) return;
    const drop = pending;
    // The editor can report the provisional caret at the deletion (or a
    // shifted source on copy) before publishing the destination selection.
    if (drop && drop.editor === editor && drop.version === editor.document.version &&
        kind == null && !drop.provisional && !drop.range.isEqual(editor.selection)) {
      drop.provisional = true;
      return;
    }
    remember(editor);
    // An actual drag selects exactly the inserted range. Reject ordinary
    // typing, replacements, stale events and undo/redo before doing any edit.
    if (!drop || drop.editor !== editor || drop.version !== editor.document.version ||
        !source || kind === vscode.TextEditorSelectionChangeKind.Keyboard ||
        !drop.range.isEqual(editor.selection)) return;
    applyDrop(editor, drop.range, source.text).catch(error => {
      console.warn('Smart Indent could not indent the dropped text.', error);
    });
  }

  remember(window.activeTextEditor);
  return [
    window.onDidChangeActiveTextEditor(remember),
    window.onDidChangeTextEditorSelection(selected),
    workspace.onDidChangeTextDocument(changed)
  ];
}

module.exports = { matchDrop, trackInternalDrops };
