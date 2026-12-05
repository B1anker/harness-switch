import { parse as parseTomlText, stringify as stringifyTomlValue } from 'smol-toml';
import { isPlainObject, type JsonObject, parseTomlObject, stringifyToml } from './serialize';
import {
  encodePath,
  isPrefix,
  samePath,
  scanToml,
  type TomlIndex,
  type TomlItem,
  type TomlPair,
  type TomlTable,
} from './toml-scan';
import { formatPath, inlineValue, nest, sameValue } from './toml-value';

/** `settle` orders edits that share a position; see `applyEdits`. */
type Edit = { start: number; end: number; text: string; settle?: number };
type Change = { path: string[]; remove: boolean };
type Lines = { lineStart: number; lineEnd: number };

/**
 * Returns text that parses to `value`, built from `text` so that every line whose
 * meaning did not change is still there: comments, blank lines, indentation, the order
 * of the tables, a date written the way its author wrote it.
 *
 * `stringifyToml` regenerates the whole document from the parsed value, which is right
 * for a file this manager owns and wrong for one the user also edits by hand. Codex's
 * `config.toml` and Kimi's carry MCP servers with notes attached to them, and a switch
 * that erases those notes is a switch the user undoes.
 *
 * Only lines whose value actually differs are touched, and the result is kept only if
 * it parses back to exactly `value`. A layout the line editor cannot express — a key
 * under an array of tables, a table turned into a scalar — falls back to the full
 * rewrite, so the worst case is what would have been written anyway.
 */
export function rewriteToml(text: string | undefined, value: JsonObject): string {
  if (text === undefined || !text.trim()) {
    return stringifyToml(value);
  }
  const patched = patchText(text, parseTomlObject(text), value);
  return patched !== undefined && parsesTo(patched, value) ? patched : stringifyToml(value);
}

function patchText(text: string, before: JsonObject, after: JsonObject): string | undefined {
  let index: TomlIndex;
  try {
    index = scanToml(text);
  } catch {
    return undefined;
  }
  const edits: Edit[] = [];
  try {
    for (const change of diff(before, after)) {
      if (!plan(text, index, after, change, edits)) {
        // Half a patch is worse than none: every change is planned or the document is
        // rewritten whole.
        return undefined;
      }
    }
  } catch {
    return undefined;
  }
  tidyRemovals(text, edits);
  return applyEdits(text, edits);
}

/** The guarantee the caller relies on: the patched text means exactly `value`. */
function parsesTo(text: string, value: unknown): boolean {
  try {
    return sameValue(parseTomlText(text), value);
  } catch {
    return false;
  }
}

/**
 * The paths at which `after` differs from `before`. A changed subtree is one change at
 * its root, never one per leaf, so a table that only lost one key keeps its other lines.
 */
function diff(before: unknown, after: unknown, path: string[] = [], changes: Change[] = []) {
  if (!isPlainObject(before) || !isPlainObject(after)) {
    return changes;
  }
  for (const [key, left] of Object.entries(before)) {
    const right = after[key];
    // An `undefined` member is how a caller spells "gone"; the serializer skips it too.
    if (right === undefined) {
      changes.push({ path: [...path, key], remove: true });
      continue;
    }
    if (isPlainObject(left) && isPlainObject(right)) {
      diff(left, right, [...path, key], changes);
      continue;
    }
    if (!sameValue(left, right)) {
      changes.push({ path: [...path, key], remove: false });
    }
  }
  for (const [key, right] of Object.entries(after)) {
    if (right !== undefined && !Object.hasOwn(before, key)) {
      changes.push({ path: [...path, key], remove: false });
    }
  }
  return changes;
}

/**
 * Expresses one change as text edits. Returns false when the layout offers no line to
 * edit for it, which voids the whole patch rather than part of it.
 */
function plan(
  text: string,
  index: TomlIndex,
  after: unknown,
  change: Change,
  edits: Edit[],
): boolean {
  const { path } = change;
  // A key under an array of tables belongs to one element among several, and which one
  // a value belongs to is not something a line edit can decide.
  if (
    index.items.some((item) => item.kind === 'table' && item.array && isPrefix(item.path, path))
  ) {
    return false;
  }
  const encoded = encodePath(path);
  const pairs = index.pairs.get(encoded) ?? [];
  if (pairs.length > 1) {
    return false;
  }
  const pair = pairs[0];
  const inline = pair ? undefined : ancestorPair(index, path);

  if (change.remove) {
    if (pair) {
      edits.push(removal(pair));
      return true;
    }
    const header = index.tables.get(encoded);
    if (header) {
      const range = block(index, header);
      edits.push(removal(range));
      keepDeclared(text, index, after, edits, range.lineStart, path);
      return true;
    }
    // No header of its own: the table lives inside an inline table, or is made of
    // dotted keys and sub-table headers written under this path. Nothing is put in
    // its place: a table those lines defined by dotted keys may not be declared by a
    // header afterwards, so an emptied ancestor is left for the full rewrite.
    if (inline) {
      return replaceValue(inline, valueAt(after, inline.path), edits);
    }
    const subHeaders = index.items.filter(
      (item): item is TomlTable =>
        item.kind === 'table' && isPrefix(path, item.path) && item.path.length > path.length,
    );
    const dotted = index.items.filter(
      (item) =>
        item.kind === 'pair' &&
        isPrefix(path, item.path) &&
        item.path.length > path.length &&
        !isPrefix(path, item.region),
    );
    if (subHeaders.length === 0 && dotted.length === 0) {
      return false;
    }
    edits.push(...subHeaders.map((item) => removal(block(index, item))), ...dotted.map(removal));
    return true;
  }

  const value = valueAt(after, path);
  if (value === undefined) {
    return false;
  }
  if (pair) {
    edits.push({ start: pair.valueStart, end: pair.valueEnd, text: inlineValue(value) });
    return true;
  }
  // A header declares this path, yet the value is no longer the table it declared.
  // That is a different document, not a line edit.
  if (index.tables.has(encoded)) {
    return false;
  }
  if (inline) {
    return replaceValue(inline, valueAt(after, inline.path), edits);
  }
  if (isPlainObject(value)) {
    edits.push(tableInsertion(text, index, path, value));
    return true;
  }
  return leafInsertion(text, index, path, value, edits);
}

/** The nearest enclosing key whose value is an inline table, if the path has one. */
function ancestorPair(index: TomlIndex, path: string[]): TomlPair | undefined {
  for (let depth = path.length - 1; depth > 0; depth -= 1) {
    const group = index.pairs.get(encodePath(path.slice(0, depth)));
    if (group && group.length === 1) {
      return group[0];
    }
  }
  return undefined;
}

function valueAt(root: unknown, path: readonly string[]): unknown {
  let node = root;
  for (const segment of path) {
    if (!isPlainObject(node) || !Object.hasOwn(node, segment)) {
      return undefined;
    }
    node = node[segment];
  }
  return node;
}

function replaceValue(pair: TomlPair, value: unknown, edits: Edit[]): boolean {
  if (value === undefined) {
    return false;
  }
  edits.push({ start: pair.valueStart, end: pair.valueEnd, text: inlineValue(value) });
  return true;
}

function removal(range: Lines): Edit {
  return { start: range.lineStart, end: range.lineEnd, text: '' };
}

/** The header's line through the last line of the table it declares, sub-tables included. */
function block(index: TomlIndex, header: TomlTable): Lines {
  let lineEnd = header.lineEnd;
  for (const item of index.items) {
    if (item.lineStart >= header.lineStart && isPrefix(header.path, item.path)) {
      lineEnd = Math.max(lineEnd, item.lineEnd);
    }
  }
  return { lineStart: header.lineStart, lineEnd };
}

/**
 * A table exists in TOML only while something declares it: its own header, a key under
 * it, or a key that holds it inline. Removing the last sub-table of one would take the
 * parent away too, which is not what a caller that merely emptied it asked for, so the
 * parent gets a bare header where the removed block stood.
 *
 * Only called for a removed header block. A parent the block made implicit may be
 * declared explicitly afterwards; one made by dotted keys may not, and that case is
 * left to the full rewrite rather than written in a form TOML forbids.
 */
function keepDeclared(
  text: string,
  index: TomlIndex,
  after: unknown,
  edits: Edit[],
  at: number,
  removedPath: string[],
): void {
  for (let depth = removedPath.length - 1; depth > 0; depth -= 1) {
    const ancestor = removedPath.slice(0, depth);
    // Not a table any more: on its way out too, or changed shape. The change that
    // did that is the one answerable for it.
    if (!isPlainObject(valueAt(after, ancestor))) {
      return;
    }
    if (declared(index, edits, ancestor)) {
      return;
    }
    const header = stringifyTomlValue(nest(ancestor, {})).replace(/\n/g, lineEnding(text));
    edits.push({ start: at, end: at, text: header, settle: 1 });
    return;
  }
}

/** Whether anything not being removed still declares the table. */
function declared(index: TomlIndex, edits: Edit[], table: string[]): boolean {
  return index.items.some((item) => !removed(edits, item) && isPrefix(table, item.path));
}

function removed(edits: Edit[], item: TomlItem): boolean {
  return edits.some(
    (edit) => edit.text === '' && edit.start <= item.lineStart && item.lineStart < edit.end,
  );
}

/**
 * A new key goes after the last key of the table it belongs to, so the notes that
 * introduce the next table stay with that table. A root without any key of its own
 * takes the new one just above its first table, separated by the blank line a reader
 * expects between the two.
 *
 * Returns false for a dotted name whose table the region did not open with dotted
 * keys. TOML does not let a table a header made, implicitly or not, be extended with
 * dotted keys from the table above it, and the editor would rather not write a form
 * it knows is wrong than rely on the parse check to catch it. The rule declines a few
 * layouts TOML would accept; all that costs is a full rewrite.
 */
function leafInsertion(
  text: string,
  index: TomlIndex,
  path: string[],
  value: unknown,
  edits: Edit[],
): boolean {
  let header: TomlTable | undefined;
  let depth = 0;
  for (let size = path.length - 1; size > 0; size -= 1) {
    const found = index.tables.get(encodePath(path.slice(0, size)));
    if (found) {
      header = found;
      depth = size;
      break;
    }
  }
  const parent = path.slice(0, -1);
  const dottedHere = (item: TomlItem) =>
    item.kind === 'pair' &&
    samePath(item.region, header?.path ?? []) &&
    item.path.length > parent.length &&
    isPrefix(parent, item.path);
  if (path.length - depth > 1 && !index.items.some(dottedHere)) {
    return false;
  }
  const members = index.items.filter(
    (item) => item.kind === 'pair' && samePath(item.region, header?.path ?? []),
  );
  const anchor = members.at(-1) ?? header;
  const newline = lineEnding(text);
  const position = anchor?.lineEnd ?? index.items[0]?.lineStart ?? text.length;
  const line = `${anchor?.indent ?? ''}${formatPath(path.slice(depth))} = ${inlineValue(value)}`;
  const aboveFirstTable = !anchor && index.items[0] !== undefined;
  const prefix = position === text.length && !text.endsWith('\n') ? newline : '';
  edits.push({
    start: position,
    end: position,
    text: `${prefix}${line}${newline}${aboveFirstTable ? newline : ''}`,
  });
  return true;
}

/**
 * A new table is written the way the serializer writes one, placed after the last
 * table sharing its parent so `model_providers` entries stay together, or at the end
 * of a document that has no such neighbour.
 */
function tableInsertion(text: string, index: TomlIndex, path: string[], value: unknown): Edit {
  const newline = lineEnding(text);
  const parent = path.slice(0, -1);
  const under = (item: TomlItem) => isPrefix(parent, item.path) && item.path.length > parent.length;
  const header = parent.length > 0 ? index.tables.get(encodePath(parent)) : undefined;
  const own = index.items.filter(
    (item) => item.kind === 'pair' && header !== undefined && samePath(item.region, header.path),
  );
  const siblings = index.items.filter(under);
  const position =
    siblings.at(-1)?.lineEnd ?? own.at(-1)?.lineEnd ?? header?.lineEnd ?? text.length;
  const lead = position === text.length && !text.endsWith('\n') ? newline : '';
  const table = stringifyTomlValue(nest(path, value)).replace(/\n/g, newline);
  return { start: position, end: position, text: `${lead}${newline}${table}`, settle: 1 };
}

/**
 * Taking a block out must not leave the blank line that separated it on both sides.
 * Only a removal with a blank line above loses the blank line below, and never when
 * something is put in the block's place or another edit is anchored on that line.
 */
function tidyRemovals(text: string, edits: Edit[]): void {
  for (const edit of edits) {
    const replaced = edits.some(
      (other) => other !== edit && other.text !== '' && other.start === edit.start,
    );
    if (edit.text !== '' || replaced || !(edit.start === 0 || blankLineBefore(text, edit.start))) {
      continue;
    }
    const next = blankLineEnd(text, edit.end);
    const taken = edits.some(
      (other) =>
        other !== edit && other.text === '' && other.start >= edit.end && other.start < next,
    );
    if (!taken) {
      edit.end = next;
    }
  }
}

function blankLineBefore(text: string, position: number): boolean {
  const terminator = text[position - 1];
  return (terminator === '\n' || terminator === '\r') && !/[^\r\n]/.test(text[position - 2] ?? '');
}

/** Where the line starting at `position` ends, if that line is blank; `position` otherwise. */
function blankLineEnd(text: string, position: number): number {
  if (text[position] === '\n') {
    return position + 1;
  }
  return text[position] === '\r' && text[position + 1] === '\n' ? position + 2 : position;
}

/**
 * Applied right to left, so earlier offsets stay valid. Edits that share a position
 * are applied in an order that leaves the page reading the way the plan intended: a
 * longer range before a shorter one at its start, so a header put where a block was
 * removed lands in front of what followed the block; a table before a key, so the key
 * cannot end up under the table's header; and the one planned last first, which keeps
 * the planned order on the page. Overlapping edits void the patch.
 */
function applyEdits(text: string, edits: Edit[]): string | undefined {
  const ordered = edits
    .map((edit, order) => ({ edit, order }))
    .toSorted(
      (left, right) =>
        right.edit.start - left.edit.start ||
        right.edit.end - left.edit.end ||
        (right.edit.settle ?? 0) - (left.edit.settle ?? 0) ||
        right.order - left.order,
    );
  let boundary = text.length;
  for (const { edit } of ordered) {
    if (edit.start > boundary || edit.end > boundary) {
      return undefined;
    }
    text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
    boundary = edit.start;
  }
  return text;
}

function lineEnding(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}
