import { stringify as stringifyTomlValue } from 'smol-toml';
import { isPlainObject, type JsonObject } from './serialize';

/**
 * How a parsed TOML value is written on a single line, and when two of them are the
 * same value. The document patcher needs both: a line it rewrites holds one value, and
 * whether a line needs rewriting at all is a comparison of values.
 */

/**
 * Structural equality with key order ignored, since TOML attaches no meaning to it.
 * Dates compare by their serialized form: two equal dates are never the same object,
 * and what tells them apart is not among their own properties.
 */
export function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  // `Date` rather than the parser's own subclass: the value may have been parsed by
  // another copy of the module, and an equal date must not read as a difference.
  if (left instanceof Date || right instanceof Date) {
    return left instanceof Date && right instanceof Date && scalarText(left) === scalarText(right);
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameValue(item, right[index]))
    );
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const keys = liveKeys(left);
    const other = liveKeys(right);
    return (
      keys.length === other.length &&
      keys.every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]))
    );
  }
  // `nan` is a legal TOML float, and the only value that is not equal to itself.
  return Number.isNaN(left) && Number.isNaN(right);
}

function liveKeys(value: JsonObject): string[] {
  return Object.keys(value).filter((key) => value[key] !== undefined);
}

/** `{ a: { b: value } }` for the path `[a, b]`: the shape the serializer prints with headers. */
export function nest(path: readonly string[], value: unknown): Record<string, unknown> {
  let node: Record<string, unknown> = { [path[path.length - 1]!]: value };
  for (const segment of path.slice(0, -1).toReversed()) {
    node = { [segment]: node };
  }
  return node;
}

/**
 * A value on one line, as it has to appear to the right of an `=` rewritten in place.
 * Scalars and arrays of them go through the serializer; a table becomes an inline
 * table, the only form of table that fits on that line.
 */
export function inlineValue(value: unknown): string {
  if (Array.isArray(value)) {
    return value.length === 0 ? '[]' : `[ ${value.map(inlineValue).join(', ')} ]`;
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    if (entries.length === 0) {
      return '{}';
    }
    return `{ ${entries.map(([key, item]) => `${formatKey(key)} = ${inlineValue(item)}`).join(', ')} }`;
  }
  return scalarText(value);
}

function scalarText(value: unknown): string {
  return stringifyTomlValue({ v: value }).slice(4, -1);
}

export function formatPath(path: readonly string[]): string {
  return path.map(formatKey).join('.');
}

/** Bare where TOML allows it; a basic string, which JSON quoting is a subset of, otherwise. */
function formatKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}
