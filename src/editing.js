'use strict';

const { CppIndent, formatBlock } = require('./cpp');
const { leadingWhitespace, makeIndent } = require('./columns');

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
  let cached = checkpoints.get(document);
  if (!cached || cached.version !== document.version || cached.style !== style || cached.line > line) {
    cached = { version: document.version, style, line: 0, state: new CppIndent(options) };
    checkpoints.set(document, cached);
  }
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

function planWrap(state, prefix, selected, suffix, previous = '') {
  if (state.lexer.keepWhitespace || state.lexer.block) return;
  const whole = !/\S/.test(prefix) && !/\S/.test(suffix);
  const header = (prefix.trim() || previous.trim()).replace(/\/\/.*$/, '').trimEnd();
  const declaration = /^(?:typedef\s+)?(?:struct|class|enum|union)\b/.test(header) &&
    !/[;{}]/.test(header) && !header.endsWith(')');
  const terminate = (declaration || /(^|[^=!<>])=$/.test(header)) && !suffix.trim();
  const inner = whole ? '\n' + selected + '\n' : selected;
  return formatBlock(state, '{' + inner + (terminate ? '};' : '}'), prefix, suffix);
}

module.exports = { documentChanged, stateBefore, scanBefore, planNewLine, planWrap };
