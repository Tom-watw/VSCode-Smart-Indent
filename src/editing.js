'use strict';

const { CppIndent, formatBlock } = require('./cpp');
const { columnAfter, leadingWhitespace, makeIndent } = require('./columns');

// Keep one checkpoint per document, immediately before the last edit line.
// Typing on that line leaves the parsed prefix valid, including after Enter.
const checkpoints = new WeakMap();

function documentChanged({ document, contentChanges }) {
  const cached = checkpoints.get(document);
  if (!cached) return;
  if (contentChanges.some(change => change.range.start.line < cached.line)) {
    checkpoints.delete(document);
  } else {
    cached.version = document.version;
  }
}

function* scanBefore(document, line, options) {
  const style = [options.tabSize, options.indentSize, options.insertSpaces].join('/');
  const previous = checkpoints.get(document);
  const reuse = previous && previous.version === document.version &&
    previous.style === style && previous.line <= line;
  if (reuse && previous.line === line) return previous.state.fork();
  // A visible-range scan may be suspended at yield. A second reader must
  // never advance that scan's cursor or syntax beyond its requested line.
  const cached = reuse ? { ...previous, state: previous.state.fork() } :
    { version: document.version, style, line: 0, state: new CppIndent(options) };
  checkpoints.set(document, cached);
  while (cached.line < line) {
    cached.state.line(document.lineAt(cached.line).text, false);
    cached.line++;
    if (cached.line % 64 === 0) yield;
  }
  return cached.state.fork();
}

function stateBefore(document, line, options) {
  const scan = scanBefore(document, line, options);
  let result;
  do { result = scan.next(); } while (!result.done);
  return result.value;
}

function planAccessLabel(document, position, options) {
  const { line, character } = position;
  const text = document.lineAt(line).text;
  if (text[character] !== ':' || text[character + 1] === ':') return;
  const match = /^([ \t]*)(?:public|protected|private)[ \t]*$/.exec(text.slice(0, character));
  if (!match) return;

  const state = stateBefore(document, line, options);
  const block = state.stack.at(-1);
  if (!block?.isClass || state.lexer.block || state.lexer.keepWhitespace) return;
  const indent = match[1];
  if (columnAfter(indent, state.tabSize) === block.width) return;
  return { length: indent.length, text: makeIndent(block.width, state.tabSize, state.spaces) };
}

// Return a literal edit split at the intended caret. Leave the non-whitespace
// part of the right side outside the edit, even for a paired closing brace.
function planNewLine(state, left, right) {
  const corrected = state.line(left, /^\s*else\b/.test(left) && !state.lexer.block);
  if (state.lexer.keepWhitespace || state.lexer.block) return;

  const skip = leadingWhitespace(right).length;
  const rest = right.slice(skip);
  const splitPair = state.lastToken === '{' && left.trimEnd().endsWith('{') && rest.startsWith('}');
  let indent;
  if (!rest && state.lastToken === ';' && state.completedWidth !== undefined) {
    indent = makeIndent(state.completedWidth, state.tabSize, state.spaces);
  } else {
    indent = state.line('', true, splitPair ? '' : rest);
  }
  return {
    replacePrefix: corrected !== left,
    skip,
    before: (corrected !== left ? corrected : '') + '\n' + indent,
    after: splitPair ? '\n' + state.line('', true, rest) : ''
  };
}

// Return the start of a final line comment within the selection. Tokenize
// across lines so URLs, raw strings and backslash continuations are safe.
function trailingComment(state, prefix, selected) {
  if (!selected.includes('//')) return -1;
  const lexer = state.fork().lexer;
  let comment = -1;
  let offset = -prefix.length;
  const rows = (prefix + selected).split(/(\r\n|\n|\r)/);
  for (let i = 0; i < rows.length; i += 2) {
    const continued = lexer.lineComment;
    lexer.read(rows[i]);
    if (!continued) comment = lexer.lineCommentAt < 0 ? -1 : offset + lexer.lineCommentAt;
    offset += rows[i].length + (rows[i + 1]?.length ?? 0);
  }
  return comment;
}

function planWrap(state, prefix, selected, suffix, previous = '') {
  if (state.lexer.keepWhitespace || state.lexer.block) return;
  const whole = !/\S/.test(prefix) && !/\S/.test(suffix);
  const header = (prefix.trim() || previous.trim()).replace(/\/\/.*$/, '').trimEnd();
  const declaration = /^(?:typedef\s+)?(?:struct|class|enum|union)\b/.test(header) &&
    !/[;{}]/.test(header) && !header.endsWith(')');
  const terminate = (declaration || /(^|[^=!<>])=$/.test(header)) && !suffix.trim();
  const close = terminate ? '};' : '}';
  let inner = whole ? '\n' + selected + '\n' : selected;
  const comment = whole ? -1 : trailingComment(state, prefix, selected);
  if (comment >= 0 && suffix.trim()) {
    // Place the brace before the comment, keeping its unselected tail commented.
    let at = comment;
    while (at && (selected[at - 1] === ' ' || selected[at - 1] === '\t')) at--;
    return formatBlock(state, '{' + selected.slice(0, at) + close + selected.slice(at), prefix, suffix);
  }
  if (comment >= 0) inner += '\n';
  // A trailing backslash splices the following line into the comment or macro.
  if (inner.endsWith('\n') && /\\[ \t]*$/.test(selected)) inner += '\n';
  return formatBlock(state, '{' + inner + close, prefix, suffix);
}

module.exports = { documentChanged, stateBefore, scanBefore, planAccessLabel, planNewLine, planWrap };
