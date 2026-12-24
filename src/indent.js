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

// Ignore delimiters inside comments and quoted strings when counting blocks.
function codeScanner(language) {
  const hashComments = ['python', 'shellscript', 'ruby', 'yaml'].includes(language);
  let blockComment = false;
  let template = false;
  return line => {
    let code = '';
    let quote = template ? '`' : '';
    for (let i = 0; i < line.length; ++i) {
      const char = line[i];
      const next = line[i + 1];
      if (blockComment) {
        if (char === '*' && next === '/') {
          blockComment = false;
          ++i;
        }
      } else if (quote) {
        if (char === '\\') ++i;
        else if (char === quote) quote = '';
      } else if (hashComments ? char === '#' : char === '/' && next === '/') {
        break;
      } else if (!hashComments && char === '/' && next === '*') {
        blockComment = true;
        ++i;
      } else if (char === '"' || char === "'" || char === '`') {
        quote = char;
        code += 'x';
      } else {
        code += char;
      }
    }
    template = quote === '`';
    return code.trim();
  };
}

const voidTag = /^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i;

function markupBlocks(line, html) {
  let result = '';
  for (const [tag, closing, name] of line.matchAll(/<(\/?)([\w.-]+)\b[^>]*>/g)) {
    if (tag.endsWith('/>') || (html && voidTag.test(name))) continue;
    result += closing ? '}' : '{';
  }
  return result;
}

function reindent(text, prefix, options, contextLines) {
  const { tabSize, insertSpaces, language, alignToCursor } = options;
  const step = insertSpaces && Number.isInteger(options.indentSize) && options.indentSize > 0
    ? options.indentSize : tabSize;
  const markup = ['html', 'xml', 'vue', 'svelte'].includes(language);
  const python = language === 'python';
  const scan = codeScanner(language);
  const lines = text.split(/(\r\n|\r|\n)/);
  const base = columnAfter(alignToCursor ? prefix : leadingWhitespace(prefix), tabSize);
  let width = contextLines ? 0 : columnAfter(leadingWhitespace(lines[0]), tabSize, base);
  const blocks = [];
  let pendingStatement = false;

  function processLine(content, existing, first) {
    const code = markup ? markupBlocks(content, language === 'html') : scan(content);
    const closes = /^[}\])]/.test(code) || (python && /^(elif|else|except|finally)\b/.test(code));
    const caseLabel = /^(case\b.*|default)\s*:$/.test(code);
    const parent = blocks.at(-1);
    if (caseLabel && parent?.inCase) width = parent.width + step;

    const singleBody = pendingStatement && !closes && !code.startsWith('{');
    let current = width;
    if (existing) {
      // Use the document's actual columns as anchors. Do not reformat its code.
      current = columnAfter(leadingWhitespace(content), tabSize);
      if (!singleBody && !closes && (code || markup)) width = current;
    } else if (!first && closes) {
      current = parent?.width ?? Math.max(0, width - step);
    } else if (singleBody) {
      current += step;
    }
    // Empty lines inherit the current indentation without consuming a pending statement.
    if (!code) return current;

    // Store the column of each opening line, so a closing delimiter aligns
    // with its opener even when multiple delimiters share a line.
    for (const delimiter of code.match(/[{}()[\]]/g) ?? []) {
      if ('{[('.includes(delimiter)) {
        blocks.push({ width: current, resumeWidth: width });
        width = current + step;
      } else {
        width = blocks.pop()?.resumeWidth ?? (first || existing ? current : Math.max(0, width - step));
      }
    }
    if (python && code.endsWith(':')) {
      width = current + step;
    } else if (caseLabel && !python) {
      if (parent) parent.inCase = true;
      width = current + step;
    }
    pendingStatement = !python && /^(?:(?:else\s+)?(?:if|for|while)\s*\(.*\)|else)$/.test(code);
    return current;
  }

  if (contextLines) {
    for (const line of contextLines) {
      if (line.trim()) processLine(line, true, false);
    }
  }
  for (let i = 0; i < lines.length; i += 2) {
    const keepFirst = i === 0 && !contextLines;
    const content = keepFirst ? prefix + lines[0] : lines[i].replace(/^[ \t]+/, '');
    const current = processLine(content, false, keepFirst);
    if (!keepFirst) lines[i] = makeIndent(current, tabSize, insertSpaces) + content;
  }
  return lines.join('');
}

module.exports = { reindent };
