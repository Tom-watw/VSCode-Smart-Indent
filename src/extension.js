'use strict';

const vscode = require('vscode');
const { planPaste, reindentCopiedLine, cppLanguages, precedingLines } = require('./indent');
const { documentChanged, stateBefore, planAccessLabel, planNewLine, planWrap } = require('./editing');
const { trackInternalDrops } = require('./drag');
const { trackLinePasteSwitch } = require('./linePaste');

const kind = vscode.DocumentDropOrPasteEditKind.Text.append('relativeIndent');
const lineCopyMime = 'application/vnd.local-tools.smart-indent.line';
let linePasteSwitch;

// configurationDefaults covers a fresh profile. An explicit user list
// (including []) overrides that default, so promote just our entry once
// per activation, preserving the order of the remaining providers.
async function preferSmartPaste() {
  if (!vscode.workspace.getConfiguration('smartIndent').get('enabled', true)) return;
  const editor = vscode.workspace.getConfiguration('editor');
  const key = 'pasteAs.preferences';
  const preferences = editor.inspect(key);
  const current = preferences?.globalValue ?? preferences?.defaultValue;
  if (!Array.isArray(current) || current[0] === kind.value) return;
  const next = [kind.value, ...current.filter(value => value !== kind.value)];
  await editor.update(key, next, vscode.ConfigurationTarget.Global);
}

// The selector belongs to VS Code. The manifest hides it by default without
// writing settings.json. Preserve an existing native preference until the
// user chooses our switch, and never edit workspace or language overrides.
function trackPasteSelector(context) {
  let pending = Promise.resolve();
  function sync(changed) {
    // Read the latest choice after any previous settings write completes.
    pending = pending.then(async () => {
      const config = vscode.workspace.getConfiguration('smartIndent');
      const show = config.inspect('showPasteSelector')?.globalValue;
      if (!changed && (show === undefined || !config.get('enabled', true))) return;
      const editor = vscode.workspace.getConfiguration('editor');
      const key = 'pasteAs.showPasteSelector';
      const current = editor.inspect(key);
      const value = show ? 'afterPaste' : 'never';
      if (!current || (current.globalValue ?? current.defaultValue) === value) return;
      await editor.update(key, current.defaultValue === value ? undefined : value,
        vscode.ConfigurationTarget.Global);
    }).catch(error => console.warn('Smart Indent could not update the paste selector.', error));
    return pending;
  }
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration('smartIndent.showPasteSelector')) sync(true);
  }));
  return sync(false);
}

async function isLineCopy(data) {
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
  return data.get(lineCopyMime) !== undefined;
}

function getOptions(document, config) {
  const active = vscode.window.activeTextEditor;
  const editor = active?.document === document ? active :
    vscode.window.visibleTextEditors.find(item => item.document === document);
  if (!editor) return;
  const { tabSize, indentSize, insertSpaces } = editor.options;
  return { language: document.languageId, tabSize, indentSize, insertSpaces,
    alignToCursor: config.get('alignToCursor', true) };
}

function planInsertion(document, range, text, config, token) {
  const line = document.lineAt(range.start.line);
  const prefix = line.text.slice(0, range.start.character);
  if (/\S/.test(prefix) && !/[\r\n]/.test(text) && !/^[ \t]/.test(text)) return;
  const options = getOptions(document, config);
  if (!options) return;
  const plan = planPaste({
    text, prefix,
    suffix: document.lineAt(range.end.line).text.slice(range.end.character),
    preceding: precedingLines(document, range.start.line, token),
    options
  });
  if (token?.isCancellationRequested || !plan.text) return;
  return {
    target: plan.replacePrefix ? new vscode.Range(line.range.start, range.end) : range,
    text: plan.text
  };
}

function applyInsertion(document, edit, plan) {
  if (!plan) return;
  // The snippet engine would otherwise re-indent the result a second time.
  const snippet = new vscode.SnippetString().appendText(plan.text).appendTabstop(0);
  const replacement = vscode.SnippetTextEdit.replace(plan.target, snippet);
  replacement.keepWhitespace = true;
  edit.additionalEdit = new vscode.WorkspaceEdit();
  edit.additionalEdit.set(document.uri, [replacement]);
  return [edit];
}

async function indentInternalDrop(editor, range, plan) {
  if (!plan?.changes.length) return;
  const { document } = editor;
  const version = document.version;
  const start = new vscode.Position(range.start.line, plan.firstColumn);
  const offset = document.offsetAt(start);
  const applied = await editor.edit(builder => {
    for (const change of plan.changes) {
      const line = range.start.line + change.line;
      builder.replace(new vscode.Range(line, change.start, line, change.end), change.text);
    }
  }, { undoStopBefore: false, undoStopAfter: true });
  if (!applied || editor !== vscode.window.activeTextEditor || document.version !== version + 1 ||
      editor.selections.length !== 1) return;
  const end = document.positionAt(offset + plan.length);
  // Avoid re-sending an unchanged selection to the renderer.
  if (editor.selection.end.isEqual(end) && !editor.selection.start.isEqual(start)) {
    editor.selection = new vscode.Selection(start, end);
  }
}

const provider = {
  async provideDocumentDropEdits(document, position, data, token) {
    if (token.isCancellationRequested || !data.get('text/plain') || data.get('text/uri-list') ||
        data.get('files') || Array.from(data).some(([, item]) => item.asFile())) return;
    const config = vscode.workspace.getConfiguration('smartIndent', document);
    if (!config.get('enabled', true) || !config.get('indentOnDrop', true)) return;
    const text = await data.get('text/plain').asString();
    if (!text || token.isCancellationRequested) return;
    const plan = planInsertion(document, new vscode.Range(position, position), text, config, token);
    const title = vscode.env.language === 'zh-cn' ? '重新计算缩进并放置' : 'Drop with Smart Indent';
    return applyInsertion(document, new vscode.DocumentDropEdit('', title, kind), plan);
  },

  prepareDocumentPaste(document, ranges, data, token) {
    linePasteSwitch?.clear();
    if (token.isCancellationRequested || ranges.length !== 1) return;
    const [source] = ranges;
    if (!source.isSingleLine || source.start.character !== 0) return;
    if (source.end.character !== document.lineAt(source.start.line).text.length) return;
    // Same-window fallback. Store only a marker, never the copied text.
    data.set(lineCopyMime, new vscode.DataTransferItem('1'));
  },

  async provideDocumentPasteEdits(document, ranges, data, context, token) {
    linePasteSwitch?.clear();
    if (ranges.length !== 1 || token.isCancellationRequested) return;
    if (context.only && !context.only.contains(kind)) return;
    const config = vscode.workspace.getConfiguration('smartIndent', document);
    if (!config.get('enabled', true)) return;
    const text = await data.get('text/plain')?.asString();
    if (!text || token.isCancellationRequested) return;

    const [range] = ranges;
    const editor = vscode.workspace.getConfiguration('editor', document);
    const wholeLine = range.isEmpty && context.triggerKind !== vscode.DocumentPasteTriggerKind.PasteAs &&
      editor.get('emptySelectionClipboard', true) && await isLineCopy(data);
    if (token.isCancellationRequested) return;

    const title = vscode.env.language === 'zh-cn' ? '重新计算缩进并粘贴' : 'Paste with Smart Indent';
    const edit = new vscode.DocumentPasteEdit('', title, kind);
    if (wholeLine) {
      const options = getOptions(document, config);
      if (!options) return;
      const line = range.start.line;
      const adjusted = reindentCopiedLine(text, options, precedingLines(document, line, token));
      // If the indentation already matches, keep VS Code's native paste.
      if (token.isCancellationRequested || adjusted === text) return;
      if (adjusted !== undefined) {
        // A plain insertion above the current line keeps the caret on its
        // original text and column, just like VS Code's pasteOnNewLine.
        edit.additionalEdit = new vscode.WorkspaceEdit();
        edit.additionalEdit.insert(document.uri, new vscode.Position(line, 0), adjusted);
        if (editor.get('pasteAs.showPasteSelector') === 'afterPaste') {
          linePasteSwitch?.prepare(document, range.start, text, adjusted);
        }
        return [edit];
      }
    }

    return applyInsertion(document, edit, planInsertion(document, range, text, config, token));
  }
};

function insert(editor, range, before, after = '') {
  const snippet = new vscode.SnippetString().appendText(before).appendTabstop(0).appendText(after);
  return editor.insertSnippet(snippet, range, {
    undoStopBefore: true, undoStopAfter: true, keepWhitespace: true
  });
}

// Observe the inserted character so this works across keyboard layouts and
// does not intercept normal colons or depend on editor.formatOnType.
function indentAccessLabel({ document, contentChanges, reason }) {
  if (reason != null || contentChanges.length !== 1) return;
  const [change] = contentChanges;
  if (change.text !== ':' || change.rangeLength !== 0 ||
      !['cpp', 'cuda-cpp', 'objective-cpp'].includes(document.languageId)) return;
  const editor = vscode.window.activeTextEditor;
  if (editor?.document !== document || editor.selections.length !== 1) return;
  const config = vscode.workspace.getConfiguration('smartIndent', document);
  if (!config.get('enabled', true) || !config.get('indentAccessLabels', true)) return;
  const { start } = change.range;
  const plan = planAccessLabel(document, start, editor.options);
  if (!plan) return;
  const range = new vscode.Range(start.line, 0, start.line, plan.length);
  editor.edit(builder => builder.replace(range, plan.text),
    { undoStopBefore: false, undoStopAfter: true }).then(undefined, error => {
    console.warn('Smart Indent could not align the access label.', error);
  });
}

function smartEdit(wrap) {
  linePasteSwitch?.clear();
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
  linePasteSwitch = trackLinePasteSwitch(vscode);
  context.subscriptions.push(
    linePasteSwitch,
    vscode.workspace.onDidChangeTextDocument(documentChanged),
    vscode.workspace.onDidChangeTextDocument(indentAccessLabel),
    ...trackInternalDrops(vscode, indentInternalDrop),
    vscode.languages.registerDocumentDropEditProvider('*', provider, {
      providedDropEditKinds: [kind], dropMimeTypes: ['text/plain']
    }),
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
  await preferSmartPaste().catch(error => {
    console.warn('Smart Indent could not set the default paste preference.', error);
  });
  await trackPasteSelector(context);
}

module.exports = { activate, provider };
