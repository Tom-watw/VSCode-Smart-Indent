'use strict';

function leadingWhitespace(line) {
  return /^[ \t]*/.exec(line)[0];
}

function columnAfter(text, tabSize, column = 0) {
  for (const char of text) {
    column += char === '\t' ? tabSize - column % tabSize : 1;
  }
  return column;
}

function makeIndent(width, tabSize, insertSpaces) {
  if (insertSpaces) return ' '.repeat(width);
  return '\t'.repeat(Math.floor(width / tabSize)) + ' '.repeat(width % tabSize);
}

module.exports = { leadingWhitespace, columnAfter, makeIndent };
