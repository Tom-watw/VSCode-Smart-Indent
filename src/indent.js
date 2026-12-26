'use strict';

const { formatCpp } = require('./cpp');
const { reindent } = require('./generic');

const cppLanguages = new Set(['c', 'cpp', 'cuda-cpp', 'objective-c', 'objective-cpp']);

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

module.exports = { planPaste, cppLanguages };
