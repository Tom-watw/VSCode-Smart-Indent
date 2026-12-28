'use strict';

// Tokenize only what indentation needs. Positions are offsets into the line
// without its initial whitespace, so a new indent can be applied afterwards.
class CppLexer {
  block = false;
  doc = false;
  rawEnd = '';
  quote = '';
  continued = false;
  directive = false;
  lineComment = false;

  get keepWhitespace() {
    return this.continued || !!this.rawEnd || !!this.quote;
  }

  get inLiteral() {
    return !!this.rawEnd || !!this.quote;
  }

  read(body, partial = false) {
    const tokens = [];
    this.lineCommentAt = -1;
    const directive = this.directive || (!this.block && !this.rawEnd && !this.quote && body.startsWith('#'));
    const continued = /\\[ \t]*$/.test(body);
    this.continued = continued;
    this.directive = directive && continued;
    if (this.lineComment) {
      this.lineCommentAt = 0;
      this.lineComment = continued;
      return tokens;
    }

    const word = /[_\p{XID_Start}][_\p{XID_Continue}]*|[0-9][\w']*/uy;
    const raw = /(?:u8|[uUL])?R"([^()\s\\]{0,16})\(/y;
    let i = 0;
    while (i < body.length) {
      if (this.rawEnd) {
        const end = body.indexOf(this.rawEnd, i);
        if (end < 0) break;
        i = end + this.rawEnd.length;
        this.rawEnd = '';
      } else if (this.block) {
        const end = body.indexOf('*/', i);
        if (end < 0) break;
        this.block = this.doc = false;
        i = end + 2;
      } else if (this.quote) {
        const ch = body[i++];
        if (ch === '\\') i++;
        else if (ch === this.quote) this.quote = '';
      } else if (body.startsWith('//', i)) {
        this.lineCommentAt = i;
        this.lineComment = continued;
        break;
      } else if (body.startsWith('/*', i)) {
        this.block = true;
        this.doc = body.startsWith('/**', i);
        i += 2;
      } else if (body[i] === '"' || body[i] === "'") {
        tokens.push({ value: 'literal', at: i });
        this.quote = body[i++];
      } else if (/\s/.test(body[i])) {
        i++;
      } else {
        raw.lastIndex = word.lastIndex = i;
        const opening = raw.exec(body);
        if (opening) {
          tokens.push({ value: 'literal', at: i });
          this.rawEnd = ')' + opening[1] + '"';
          i = raw.lastIndex;
          continue;
        }
        const value = word.exec(body)?.[0] ?? (body.startsWith('::', i) ? '::' : body[i]);
        tokens.push({ value, at: i });
        i += value.length;
      }
    }
    if (!continued && !partial) this.quote = '';
    return directive ? [{ value: '#', at: 0 }] : tokens;
  }
}

module.exports = { CppLexer };
