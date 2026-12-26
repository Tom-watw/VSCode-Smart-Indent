'use strict';

const { DropPlan } = require('./dropPlan');

function dropOptions(editor, alignToCursor) {
  const { tabSize, indentSize, insertSpaces } = editor.options;
  return { tabSize, indentSize, insertSpaces, language: editor.document.languageId, alignToCursor };
}

// Yield between chunks so speculative work doesn't hold up a quick drop.
function warm(source) {
  clearTimeout(source.timer);
  const { editor, plan, selection, version } = source;
  const { document, visibleRanges } = editor;
  if (!visibleRanges?.length) return;
  const work = plan.prepare(document, selection, visibleRanges);
  function run() {
    if (document.isClosed || document.version !== version) return;
    const until = performance.now() + 3;
    do {
      if (work.next().done) return;
    } while (performance.now() < until);
    source.timer = setTimeout(run, 1);
  }
  source.timer = setTimeout(run, 40);
}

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

  function clear() {
    clearTimeout(source?.timer);
    source = undefined;
    pending = undefined;
  }

  function remember(editor) {
    clear();
    if (!editor || editor.selections.length !== 1 || editor.selection.isEmpty) return;
    const { document, selection } = editor;
    const config = workspace.getConfiguration('smartIndent', document);
    if (!config.get('enabled', true) || !config.get('indentOnDrop', true) ||
        !workspace.getConfiguration('editor', document).get('dragAndDrop', true)) return;
    const text = document.getText(selection);
    const options = dropOptions(editor, config.get('alignToCursor', true));
    source = { editor, selection, version: document.version, start: document.offsetAt(selection.start),
      text, plan: new DropPlan(text, options) };
    warm(source);
  }

  function changed({ document, contentChanges, reason }) {
    const editor = window.activeTextEditor;
    if (editor?.document !== document || !contentChanges.length) return;
    const before = source;
    clear();
    if (!before || before.editor !== editor || before.version + 1 !== document.version ||
        reason != null || editor.selections.length !== 1) return;
    const start = matchDrop(before, contentChanges);
    if (start === undefined) return;
    const range = new vscode.Range(document.positionAt(start),
      document.positionAt(start + before.text.length));
    if (document.getText(range) !== before.text) return;
    const position = contentChanges.find(c => c.rangeLength === 0).range.start;
    const options = dropOptions(editor, before.plan.options.alignToCursor);
    const edits = before.plan.resolve(document, range, position, contentChanges.length === 1, options);
    const candidate = { editor, range, version: document.version, edits };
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
    // An actual drag selects exactly the inserted range. Reject ordinary
    // typing, replacements, stale events and undo/redo before doing any edit.
    if (!drop || drop.editor !== editor || drop.version !== editor.document.version ||
        editor.selections.length !== 1 || kind === vscode.TextEditorSelectionChangeKind.Keyboard ||
        !drop.range.isEqual(editor.selection)) return remember(editor);
    pending = undefined;
    // Submit before doing any work to prepare the next selection.
    applyDrop(editor, drop.range, drop.edits).catch(error => {
      console.warn('Smart Indent could not indent the dropped text.', error);
    });
    remember(editor);
  }

  remember(window.activeTextEditor);
  const subscriptions = [
    { dispose: clear },
    window.onDidChangeActiveTextEditor(remember),
    window.onDidChangeTextEditorSelection(selected),
    window.onDidChangeTextEditorVisibleRanges(({ textEditor }) => {
      if (source?.editor === textEditor) warm(source);
    }),
    workspace.onDidChangeTextDocument(changed)
  ];
  subscriptions.push(workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration('smartIndent') || event.affectsConfiguration('editor.dragAndDrop')) {
      remember(window.activeTextEditor);
    }
  }));
  return subscriptions;
}

module.exports = { matchDrop, trackInternalDrops };
