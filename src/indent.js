'use strict';

const { formatCpp } = require('./cpp');
const { reindent } = require('./generic');

const cppLanguages = new Set(['c', 'cpp', 'cuda-cpp', 'objective-c', 'objective-cpp']);

function* precedingLines(document, end, token) {
  // C++ blocks, raw strings and preprocessor continuations may start anywhere.
  let start = 0;
  if (!cppLanguages.has(document.languageId)) {
    while (end > 0 && document.lineAt(end - 1).isEmptyOrWhitespace) end--;
    start = Math.max(0, end - 250);
  }
  for (let line = start; line < end && !token?.isCancellationRequested; line++) {
    yield document.lineAt(line).text;
  }
}

function planPaste({ text, prefix, suffix = '', options, preceding = [] }) {
  if (cppLanguages.has(options.language)) {
    return formatCpp(text, prefix, suffix, options, preceding);
  }
  const replacePrefix = !/\S/.test(prefix);
  return {
    text: reindent(text, prefix, options, replacePrefix ? preceding : undefined),
    replacePrefix
  };
}

function reindentCopiedLine(text, options, preceding) {
  // The final newline separates the copy from the untouched destination.
  // Formatting it as another line would add indentation to that destination.
  const line = /^([^\r\n]*)(\r\n|\n|\r)$/.exec(text);
  if (!line) return;
  const [, body, eol] = line;
  return planPaste({ text: body, prefix: '', options, preceding }).text + eol;
}

module.exports = { planPaste, reindentCopiedLine, cppLanguages, precedingLines };
