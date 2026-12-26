'use strict';

const { leadingWhitespace } = require('./columns');
const { formatBlock } = require('./cpp');
const { scanBefore, stateBefore } = require('./editing');
const { cppLanguages, planPaste, precedingLines } = require('./indent');

// A move joins the two ends of the source range. Calculate the syntax below
// it as it will be AFTER that join. A Ctrl-copy retains the original context.
function withoutSource(document, { start, end }) {
  const joined = document.lineAt(start.line).text.slice(0, start.character) +
    document.lineAt(end.line).text.slice(end.character);
  return {
    languageId: document.languageId,
    lineAt(line) {
      if (line === start.line) return { text: joined, isEmptyOrWhitespace: !/\S/.test(joined) };
      return document.lineAt(line < start.line ? line : line + end.line - start.line);
    }
  };
}

// Only ever edit the leading spaces/tabs that differ. The editor keeps its
// text, decorations and selection markers on the unaffected code.
function indentEdits(text, prefix, plan) {
  const from = text.split(/\r\n|\n|\r/);
  const to = plan.text.split(/\r\n|\n|\r/);
  if (!plan.text || from.length !== to.length) return;
  if (plan.replacePrefix) from[0] = prefix + from[0];
  const firstColumn = plan.replacePrefix ? 0 : prefix.length;
  const changes = [];
  for (let i = 0; i < from.length; i++) {
    if (from[i] === to[i]) continue;
    const oldIndent = leadingWhitespace(from[i]);
    const newIndent = leadingWhitespace(to[i]);
    if (from[i].slice(oldIndent.length) !== to[i].slice(newIndent.length)) return;
    let same = 0;
    while (same < oldIndent.length && oldIndent[same] === newIndent[same]) same++;
    const column = i === 0 ? firstColumn : 0;
    changes.push({ line: i, start: column + same, end: column + oldIndent.length,
      text: newIndent.slice(same) });
  }
  return { firstColumn, length: plan.text.length, changes };
}

function styleKey(options) {
  return [options.language, options.tabSize, options.indentSize,
    options.insertSpaces, options.alignToCursor].join('/');
}

// One short-lived plan per selection. Columns are in the original document,
// so either direction of drag can use the insertion event's original range.
class DropPlan {
  rows = new Map();

  constructor(text, options) {
    this.text = text;
    this.style = styleKey(options);
    this.options = options;
  }

  *prepare(document, source, visibleRanges) {
    this.rows.clear();
    if (!visibleRanges.length) return;
    const { start, end } = source;
    const cpp = cppLanguages.has(this.options.language);
    const removed = withoutSource(document, source);
    const visible = new Set();
    for (const range of visibleRanges) {
      for (let n = range.start.line; n <= range.end.line && visible.size < 200; n++) {
        if (n >= start.line && n <= end.line) n = end.line;
        else visible.add(n);
      }
    }
    if (!visible.size) return;
    const first = cpp ? Math.min(start.line, ...visible) : Math.min(...visible);
    const last = Math.max(...visible);
    const original = cpp ? (yield* scanBefore(document, first, this.options)) : undefined;
    let moved;
    // Bound speculation for large selections; the syntax checkpoints alone
    // still avoid parsing the entire document at drop time.
    let budget = Math.min(512, Math.floor(512000 / Math.max(1, this.text.length)),
      Math.floor(8192 / (end.line - start.line + 1)));
    for (let n = first; n <= last; n++) {
      if (!cpp && !visible.has(n)) continue;
      if (cpp && n === start.line) {
        moved = original.fork();
        moved.line(removed.lineAt(n).text, false);
      }
      const line = document.lineAt(n).text;
      if (visible.has(n)) {
        const copy = { state: original?.fork(), layouts: new Map() };
        const move = n < start.line ? copy : { state: moved?.fork(), layouts: new Map() };
        this.rows.set(n, { copy, move });
        const columns = new Set([leadingWhitespace(line).length, 0, line.length]);
        for (const column of columns) {
          if (budget <= 0 || line.length > 16384) break;
          for (const row of move === copy ? [copy] : [move, copy]) {
            const prefix = line.slice(0, column);
            const suffix = line.slice(column);
            const afterRemoval = row !== copy;
            const preceding = cpp ? undefined : precedingLines(afterRemoval ? removed : document,
              afterRemoval ? n - (end.line - start.line) : n);
            row.layouts.set(column, this.layout(row, prefix, suffix, preceding));
            budget--;
            yield;
          }
        }
      }
      if (cpp) {
        original.line(line, false);
        if (n > end.line) moved.line(line, false);
      }
      if (n % 64 === 0) yield;
    }
  }

  layout(row, prefix, suffix, preceding) {
    if (/\S/.test(prefix) && !/[\r\n]/.test(this.text) && !/^[ \t]/.test(this.text)) return;
    const result = row.state ? formatBlock(row.state.fork(), this.text, prefix, suffix, true) :
      planPaste({ text: this.text, prefix, suffix, options: this.options, preceding });
    return indentEdits(this.text, prefix, result);
  }

  resolve(document, range, position, copy, options) {
    const sameStyle = this.style === styleKey(options);
    const cached = sameStyle && this.rows.get(position.line);
    const row = cached && (copy ? cached.copy : cached.move);
    if (row && row.layouts.has(position.character)) return row.layouts.get(position.character);
    const prefix = document.lineAt(range.start.line).text.slice(0, range.start.character);
    const suffix = document.lineAt(range.end.line).text.slice(range.end.character);
    const current = sameStyle ? this : new DropPlan(this.text, options);
    const state = row?.state ?? (cppLanguages.has(options.language)
      ? stateBefore(document, range.start.line, options) : undefined);
    return current.layout({ state }, prefix, suffix, precedingLines(document, range.start.line));
  }
}

module.exports = { DropPlan, indentEdits };
