'use strict';

// Behavioral reference: RedPanda-CPP v3.5, QSynEdit, CppSyntaxer and CppFormatter.
// The stack stores source columns instead of references to mutable editor lines.
const { CppLexer } = require('./cppLexer');
const { columnAfter, leadingWhitespace, makeIndent } = require('./columns');

const withCondition = new Set(['if', 'for', 'while', 'switch', 'catch']);
const controls = new Set([...withCondition, 'do', 'else', 'try']);
const simpleLabels = new Set(['default', 'public', 'protected', 'private']);
const matching = new Map([['}', '{'], [')', '('], [']', '[']]);

function startsLabel(tokens) {
  const first = tokens[0]?.value;
  if (simpleLabels.has(first)) return tokens[1]?.value === ':';
  return first === 'case' && tokens.some(({ value }) => value === ':');
}

class CppIndent {
  lexer = new CppLexer();
  stack = [];
  alternatives = [];
  docColumn = 0;

  constructor({ tabSize, indentSize, insertSpaces }) {
    this.tabSize = tabSize;
    this.spaces = insertSpaces;
    this.step = insertSpaces && Number.isInteger(indentSize) && indentSize > 0 ? indentSize : tabSize;
  }

  fork() {
    // Frames and alternative lists are replaced, never mutated in place.
    const copy = Object.assign(Object.create(CppIndent.prototype), this);
    copy.lexer = Object.assign(new CppLexer(), this.lexer);
    copy.stack = this.stack.slice();
    return copy;
  }

  // A label belongs to the enclosing block. It does not close that block.
  desired(tokens, body, inDoc) {
    const first = tokens[0]?.value;
    const top = this.stack.at(-1);
    if (first === '#') return 0;
    if (inDoc) return this.docColumn + (body.startsWith('*') ? 1 : 2);
    if (top?.kind === '(') return top.align;
    if (first === '}' || startsLabel(tokens)) {
      return this.stack.findLast(frame => frame.kind === '{')?.width ?? 0;
    }
    if (first === ']' && top?.kind === '[') return top.width;
    if (first === '{' && top?.kind === 'statement' && top.stage !== 'body') return top.width;
    if (top?.stage === 'tail' && (!first || first === 'while')) return top.width;
    if (first === 'else' && this.alternatives.length) return this.alternatives[0].width;
    return top ? top.width + this.step : 0;
  }

  // Completing an unbraced nested statement can leave several possible
  // "else" clauses. The closest unfinished "if" gets the first one.
  finishStatements() {
    const alternatives = [];
    while (this.stack.at(-1)?.kind === 'statement') {
      const frame = this.stack.pop();
      // The terminating "while (...);" still belongs to this do statement.
      // Keep any enclosing unbraced statements until that semicolon.
      if (frame.keyword === 'do') {
        this.stack.push({ ...frame, stage: 'tail' });
        this.completedWidth = frame.width;
        break;
      }
      this.completedWidth = frame.returnWidth;
      if (frame.keyword === 'if') alternatives.push(frame);
      if (frame.outer) alternatives.push(...frame.outer);
    }
    return alternatives;
  }

  // The opening brace can be several lines below the class keyword, e.g.
  // after a base list. Keep the declaration column until we reach its body.
  // Like stack frames, pending headers are shared across forks and immutable.
  trackClassHead(value, previous, width) {
    const head = this.classHead;
    if (head && this.stack.length > head.depth) return;
    if (value === 'struct' || value === 'class') {
      if (previous !== 'enum' && !head?.angles) {
        this.classHead = { width, depth: this.stack.length, angles: 0 };
      }
      return;
    }
    if (!head) return;
    if (value === '<' || (value === '>' && head.angles)) {
      this.classHead = { ...head, angles: head.angles + (value === '<' ? 1 : -1) };
    } else if (value === '{' || value === '}' || value === ';') {
      this.classHead = undefined;
      if (value === '{' && !head.angles) return head.width;
    } else if (!head.angles) {
      // Exclude template parameters, forward declarations and functions
      // using an elaborated type such as "struct Result make()".
      if (value === ':') this.classHead = { ...head, bases: true };
      if (value === '>' || value === ')' || value === '=' || value === '*' || value === '&' ||
          (value === ',' && !head.bases) ||
          (value === '(' && !['alignas', '__attribute__', '__declspec', 'decltype'].includes(previous))) {
        this.classHead = undefined;
      }
    }
  }

  update(tokens, body, width) {
    let previous;
    let closedParen;
    let offset = 0;
    let column = width;
    for (const { value, at } of tokens) {
      if (value !== 'else') this.alternatives = [];
      const top = this.stack.at(-1);
      const classWidth = this.trackClassHead(value, previous ?? this.previousToken, width);
      // Only a brace directly following the control header opens its block.
      // A later brace can start an initializer or lambda inside the body.
      if (top?.stage === 'ready' && value !== '{' && !body.startsWith('[[', at)) {
        this.stack[this.stack.length - 1] = { ...top, stage: 'body' };
      }
      if (controls.has(value)) {
        const stage = withCondition.has(value) ? 'condition' : 'ready';
        if ((value === 'if' && previous === 'else' && top?.kind === 'statement') ||
            (value === 'while' && top?.stage === 'tail')) {
          this.stack[this.stack.length - 1] = { ...top, keyword: value, stage };
        } else {
          const outer = value === 'else' ? this.alternatives.slice(1) : undefined;
          const parent = value === 'else' ? this.alternatives[0] : top;
          const returnWidth = parent?.kind === 'statement' ? parent.returnWidth : width;
          this.stack.push({ kind: 'statement', keyword: value, stage, width, outer, returnWidth });
        }
      } else if (value === ';') {
        // A semicolon inside for (...) has a parenthesis frame on top.
        this.completedWidth = undefined;
        this.alternatives = this.finishStatements();
      } else if (value === '{') {
        const block = top?.kind === 'statement' && top.stage !== 'body';
        const anchor = block ? top.width : closedParen?.width ?? width;
        this.stack.push({ kind: '{', width: classWidth ?? anchor, isClass: classWidth !== undefined,
          after: block ? this.finishStatements() : [] });
      } else if (value === '(' || value === '[') {
        column = columnAfter(body.slice(offset, at + 1), this.tabSize, column);
        offset = at + 1;
        this.stack.push({ kind: value, width, align: column });
      } else if (matching.has(value)) {
        const open = matching.get(value);
        const index = this.stack.findLastIndex(frame => frame.kind === open);
        if (index >= 0) {
          const frame = this.stack[index];
          this.stack.length = index;
          if (value === '}') this.alternatives = frame.after;
          if (value === ')') {
            closedParen = frame;
            const parent = this.stack.at(-1);
            if (parent?.stage === 'condition') {
              this.stack[this.stack.length - 1] = { ...parent, stage: 'ready' };
            }
          }
        }
      }
      if (value !== ')') closedParen = undefined;
      previous = value;
    }
    if (tokens.length) this.previousToken = previous;
  }

  line(input, format, suffix = '', inserting = false) {
    const original = leadingWhitespace(input);
    const body = input.slice(original.length);
    const inDoc = this.lexer.doc;
    const preserve = !format || (inserting ? this.lexer.inLiteral : this.lexer.keepWhitespace);
    const macroBody = this.lexer.directive;
    const tokens = this.lexer.read(body + suffix);
    this.lastToken = tokens.at(-1)?.value;
    this.completedWidth = undefined;
    const width = preserve ? columnAfter(original, this.tabSize) :
      macroBody ? this.step : this.desired(tokens, body, inDoc);
    if (!inDoc && this.lexer.doc) this.docColumn = width;
    if (tokens[0]?.value !== '#') this.update(tokens, body, width);
    return preserve ? input : makeIndent(width, this.tabSize, this.spaces) + body;
  }
}

function formatCpp(text, prefix, suffix, options, preceding) {
  const state = new CppIndent(options);
  for (const line of preceding) state.line(line, false);
  return formatBlock(state, text, prefix, suffix, true);
}

function formatBlock(state, text, prefix, suffix, inserting = false) {
  const parts = text.split(/(\r\n|\r|\n)/);
  const replacePrefix = !/\S/.test(prefix) &&
    !(inserting ? state.lexer.inLiteral : state.lexer.keepWhitespace);
  if (replacePrefix) {
    // Only line() may remove leading indentation. Trailing whitespace can
    // already be part of a raw string literal on the first pasted line.
    parts[0] = state.line(parts[0], true, '', inserting);
  } else {
    // If the target is inline, the document supplies the first column.
    // Check the prefix separately so string data isn't treated as indentation.
    if (inserting && /^[ \t]/.test(parts[0])) {
      const probe = Object.assign(new CppLexer(), state.lexer);
      probe.read(prefix, true);
      if (!probe.inLiteral) parts[0] = parts[0].replace(/^[ \t]+/, '');
    }
    state.line(prefix + parts[0], false);
  }
  for (let i = 2; i < parts.length; i += 2) {
    // Peek at the last line's suffix (e.g. a closing brace) but leave it
    // outside the replacement, so its characters and the caret stay intact.
    parts[i] = state.line(parts[i], true, i === parts.length - 1 ? suffix : '', inserting);
  }
  return { text: parts.join(''), replacePrefix };
}

module.exports = { CppIndent, formatBlock, formatCpp };
