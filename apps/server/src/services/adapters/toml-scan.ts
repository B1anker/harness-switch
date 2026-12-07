/**
 * A line-level index of a TOML document: where each key/value and each table header
 * sits in the text. The patcher rewrites those lines in place, so it needs positions,
 * not values.
 */
type TomlBase = {
  /** Absolute key path, every segment decoded. */
  path: string[];
  /** The table whose header the item was written under; empty at the document root. */
  region: string[];
  /** True for an `[[array]]` header, and for a key written directly under one. */
  array: boolean;
  /** The item's whole lines, terminators included. */
  lineStart: number;
  lineEnd: number;
  /** Leading whitespace of the item's first line. */
  indent: string;
};

export type TomlTable = TomlBase & { kind: 'table' };

export type TomlPair = TomlBase & {
  kind: 'pair';
  /** Where the value begins and ends, surrounding whitespace and comment excluded. */
  valueStart: number;
  valueEnd: number;
};

export type TomlItem = TomlTable | TomlPair;

export type TomlIndex = {
  /** Every header and key/value, in document order. */
  items: TomlItem[];
  /** Key/values by encoded path. More than one means an array of tables defines the key. */
  pairs: Map<string, TomlPair[]>;
  /** Headers by encoded path. */
  tables: Map<string, TomlTable>;
};

/** `JSON.stringify` of the path: a key no set of segments can collide with. */
export function encodePath(path: readonly string[]): string {
  return JSON.stringify(path);
}

export function samePath(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((segment, index) => segment === right[index]);
}

/** Whether `path` is `prefix` itself or lies underneath it. */
export function isPrefix(prefix: readonly string[], path: readonly string[]): boolean {
  return prefix.length <= path.length && prefix.every((segment, index) => segment === path[index]);
}

/**
 * Locates every key/value and table header in a TOML document that already parses.
 *
 * Not a second parser: `smol-toml` has accepted the text, so the scan only has to find
 * where things are. It walks the text once and tracks just enough state — strings,
 * comments, bracket depth — never to take the inside of a multi-line value for a key
 * or a header. Anything it does not recognise throws, and the caller then rewrites the
 * whole document instead of patching it.
 */
export function scanToml(text: string): TomlIndex {
  const items: TomlItem[] = [];
  let region: string[] = [];
  let regionIsArray = false;
  let i = 0;
  while (i < text.length) {
    const lineStart = i;
    i = skipSpaces(text, i);
    const indent = text.slice(lineStart, i);
    if (atLineEnd(text, i)) {
      i = afterNewline(text, i);
      continue;
    }
    if (text[i] === '#') {
      i = afterNewline(text, skipComment(text, i));
      continue;
    }
    if (text[i] === '[') {
      const array = text[i + 1] === '[';
      const key = readKey(text, i + (array ? 2 : 1));
      let j = skipSpaces(text, key.end);
      if (text[j] !== ']' || (array && text[j + 1] !== ']')) {
        throw new Error('malformed table header');
      }
      j = skipSpaces(text, j + (array ? 2 : 1));
      if (text[j] === '#') {
        j = skipComment(text, j);
      }
      if (!atLineEnd(text, j)) {
        throw new Error('unexpected text after a table header');
      }
      const lineEnd = afterNewline(text, j);
      items.push({
        kind: 'table',
        path: key.path,
        region: key.path,
        array,
        lineStart,
        lineEnd,
        indent,
      });
      region = key.path;
      regionIsArray = array;
      i = lineEnd;
      continue;
    }
    const key = readKey(text, i);
    let j = skipSpaces(text, key.end);
    if (text[j] !== '=') {
      throw new Error('expected = after a key');
    }
    j = skipSpaces(text, j + 1);
    if (atLineEnd(text, j)) {
      throw new Error('missing value');
    }
    const valueStart = j;
    const valueEnd = skipValue(text, j);
    j = skipSpaces(text, valueEnd);
    if (text[j] === '#') {
      j = skipComment(text, j);
    }
    if (!atLineEnd(text, j)) {
      throw new Error('unexpected text after a value');
    }
    const lineEnd = afterNewline(text, j);
    items.push({
      kind: 'pair',
      path: [...region, ...key.path],
      region,
      array: regionIsArray,
      lineStart,
      lineEnd,
      indent,
      valueStart,
      valueEnd,
    });
    i = lineEnd;
  }

  const pairs = new Map<string, TomlPair[]>();
  const tables = new Map<string, TomlTable>();
  for (const item of items) {
    const encoded = encodePath(item.path);
    if (item.kind === 'table') {
      tables.set(encoded, item);
      continue;
    }
    const group = pairs.get(encoded) ?? [];
    group.push(item);
    pairs.set(encoded, group);
  }
  return { items, pairs, tables };
}

function skipSpaces(text: string, i: number): number {
  while (text[i] === ' ' || text[i] === '\t') {
    i += 1;
  }
  return i;
}

function atLineEnd(text: string, i: number): boolean {
  return i >= text.length || text[i] === '\n' || text[i] === '\r';
}

function skipComment(text: string, i: number): number {
  while (!atLineEnd(text, i)) {
    i += 1;
  }
  return i;
}

/** Index just past the line terminator at `i`, or `i` itself at end of text. */
function afterNewline(text: string, i: number): number {
  if (text[i] === '\r') {
    return text[i + 1] === '\n' ? i + 2 : i + 1;
  }
  return text[i] === '\n' ? i + 1 : i;
}

/**
 * Index just past the string that starts at `i`. A multi-line string carries the scan
 * over line breaks, which is what keeps its content from being read as structure.
 */
function skipString(text: string, i: number): number {
  const quote = text[i];
  if (quote === "'") {
    if (text[i + 1] === "'" && text[i + 2] === "'") {
      const close = text.indexOf("'''", i + 3);
      if (close < 0) {
        throw new Error('unterminated string');
      }
      return close + 3;
    }
    const close = text.indexOf("'", i + 1);
    if (close < 0) {
      throw new Error('unterminated string');
    }
    return close + 1;
  }
  const multiline = text[i + 1] === '"' && text[i + 2] === '"';
  let j = i + (multiline ? 3 : 1);
  for (;;) {
    const char = text[j];
    if (char === undefined) {
      throw new Error('unterminated string');
    }
    if (char === '\\') {
      j += 2;
      continue;
    }
    if (char === '"') {
      let run = j;
      while (text[run] === '"') {
        run += 1;
      }
      // In a multi-line string one or two quotes are content, and a longer run ends
      // the string: its last three are the delimiter, the rest belongs to the content.
      if (!multiline || run - j >= 3) {
        return run;
      }
      j = run;
      continue;
    }
    j += 1;
  }
}

/**
 * End of the value starting at `i`, trailing whitespace excluded. A value runs over
 * several lines inside an array, an inline table or a multi-line string; those inner
 * lines are consumed here rather than read as keys.
 */
function skipValue(text: string, i: number): number {
  let depth = 0;
  let end = i;
  for (;;) {
    const char = text[i];
    if (char === undefined) {
      if (depth !== 0) {
        throw new Error('unterminated value');
      }
      return end;
    }
    if (char === '"' || char === "'") {
      i = skipString(text, i);
      end = i;
      continue;
    }
    if (char === '#') {
      i = skipComment(text, i);
      continue;
    }
    if (char === '\n' || char === '\r') {
      if (depth === 0) {
        return end;
      }
      i = afterNewline(text, i);
      continue;
    }
    if (char === '[' || char === '{') {
      depth += 1;
    }
    if (char === ']' || char === '}') {
      depth -= 1;
      if (depth <= 0) {
        return i + 1;
      }
    }
    if (char !== ' ' && char !== '\t') {
      end = i + 1;
    }
    i += 1;
  }
}

/** Reads a key, dotted or quoted or both, and decodes every segment. */
function readKey(text: string, i: number): { path: string[]; end: number } {
  const path: string[] = [];
  for (;;) {
    i = skipSpaces(text, i);
    const quote = text[i];
    if (quote === '"') {
      let j = i + 1;
      while (text[j] !== '"') {
        if (text[j] === undefined) {
          throw new Error('unterminated key');
        }
        j += text[j] === '\\' ? 2 : 1;
      }
      path.push(decodeBasic(text.slice(i + 1, j)));
      i = j + 1;
    } else if (quote === "'") {
      const close = text.indexOf("'", i + 1);
      if (close < 0) {
        throw new Error('unterminated key');
      }
      path.push(text.slice(i + 1, close));
      i = close + 1;
    } else {
      const match = /^[A-Za-z0-9_-]+/.exec(text.slice(i, i + 256));
      if (!match) {
        throw new Error('expected a key');
      }
      path.push(match[0]);
      i += match[0].length;
    }
    const after = skipSpaces(text, i);
    if (text[after] === '.') {
      i = after + 1;
      continue;
    }
    return { path, end: after };
  }
}

function decodeBasic(raw: string): string {
  const simple: Record<string, string> = {
    b: '\b',
    t: '\t',
    n: '\n',
    f: '\f',
    r: '\r',
    '"': '"',
    '\\': '\\',
  };
  return raw.replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|.)/gs, (_match, escape: string) => {
    if (escape[0] === 'u' || escape[0] === 'U') {
      return String.fromCodePoint(Number.parseInt(escape.slice(1), 16));
    }
    return simple[escape] ?? escape;
  });
}
