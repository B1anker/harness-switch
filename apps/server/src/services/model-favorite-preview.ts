import type { ConfigFormat } from '@seaveyon/harness-switch-shared';
import { parse as parseTomlText } from 'smol-toml';
import { stringify as stringifyYamlValue } from 'yaml';
import { z } from 'zod';
import {
  isPlainObject,
  parseJsonObject,
  parseTomlObject,
  parseYamlDocument,
  stringifyJson,
  stringifyToml,
} from './adapters/serialize';

const nativeValueSchema = z.json();
type NativeValue = z.infer<typeof nativeValueSchema>;
// Match credential fields, not containers such as env or settings such as max_tokens.
const CREDENTIAL_FIELD =
  /(?:api[_-]?key|(?:^|[_-])(?:key|token|secret|password|passwd|credentials?|authorization|auth|cookie)$|^tokens$|accessToken$|refreshToken$|idToken$|authToken$|bearerToken$|clientSecret$|privateKey$)/i;
// Pi reads custom header values as credentials too, whatever they are called.
const CREDENTIAL_CONTAINER = /^headers?$/i;
const SEALED_VALUE_PREFIX = '__sealed__:v1:';

/**
 * Every secret value in a set of native JSON documents: anything under a credential
 * field, plus every custom header. A preview masks these wherever the same text turns
 * up again, so a key pasted into a URL or a sibling field is hidden as well.
 */
export function nativeSecretValues(contents: readonly (string | undefined)[]): string[] {
  const secrets = new Set<string>();
  const visit = (value: unknown, sensitive: boolean): void => {
    if (Array.isArray(value)) {
      for (const entry of value) {
        visit(entry, sensitive);
      }
    } else if (isPlainObject(value)) {
      for (const [key, entry] of Object.entries(value)) {
        visit(entry, sensitive || CREDENTIAL_FIELD.test(key) || CREDENTIAL_CONTAINER.test(key));
      }
    } else if (sensitive && typeof value === 'string' && value) {
      secrets.add(value);
    }
  };
  for (const content of contents) {
    if (content) {
      try {
        visit(JSON.parse(content) as unknown, false);
      } catch {
        // Unparsable content is refused by the renderer; a preview never shows it.
      }
    }
  }
  return [...secrets];
}

export function favoriteNativePreview(
  format: ConfigFormat,
  content: string | undefined,
  credentials: readonly string[] = [],
  redactAll = false,
): string | null {
  if (content === undefined) {
    return null;
  }
  if (format === 'text') {
    // A text file has no field names to judge by, so only the known values can be masked.
    return credentials.reduce(
      (text, credential) => (credential ? text.replaceAll(credential, '[redacted]') : text),
      redactAll ? '[redacted]' : content,
    );
  }
  const parsed =
    format === 'json'
      ? parseJsonObject(content)
      : format === 'toml'
        ? parseTomlObject(content)
        : format === 'yaml'
          ? parseYamlDocument(content).toJSON()
          : null;
  const value = nativeValueSchema.parse(JSON.parse(JSON.stringify(parsed)));
  return JSON.stringify(redact(value, credentials, redactAll), null, 2);
}

/**
 * Redacts a live target file while keeping its native format (JSON, TOML, YAML, or text).
 * Throws if structured content cannot be parsed, so callers can report it as unreadable
 * without ever echoing raw unparsed text that might contain secrets.
 */
export function redactNativeTarget(
  format: ConfigFormat,
  content: string,
  credentials: readonly string[] = [],
  redactAll = false,
): string {
  if (!content.trim()) {
    return '';
  }
  if (format === 'text') {
    return credentials.reduce(
      (text, credential) => (credential ? text.replaceAll(credential, '[redacted]') : text),
      redactAll ? '[redacted]' : content,
    );
  }
  if (format === 'json') {
    const parsed = JSON.parse(content) as unknown;
    const redacted = redact(nativeValueSchema.parse(parsed), credentials, redactAll);
    return stringifyJson(redacted);
  }
  if (format === 'toml') {
    const parsed = parseTomlText(content) as unknown;
    const value = nativeValueSchema.parse(JSON.parse(JSON.stringify(parsed)));
    const redacted = redact(value, credentials, redactAll);
    return isPlainObject(redacted) ? stringifyToml(redacted) : stringifyJson(redacted);
  }
  const parsed = parseYamlDocument(content).toJSON() as unknown;
  const value = nativeValueSchema.parse(JSON.parse(JSON.stringify(parsed ?? {})));
  return stringifyYamlValue(redact(value, credentials, redactAll));
}

function redact(value: NativeValue, credentials: readonly string[], secret = false): NativeValue {
  if (typeof value === 'string') {
    if (
      secret ||
      value.trimStart().startsWith(SEALED_VALUE_PREFIX) ||
      credentials.some((credential) => credential && value.includes(credential))
    ) {
      return '[redacted]';
    }
    // Public endpoints remain useful; URL-embedded authentication is still a credential.
    try {
      const url = new URL(value);
      if (url.username || url.password) {
        url.username = '[redacted]';
        url.password = '';
      }
      for (const key of url.searchParams.keys()) {
        if (CREDENTIAL_FIELD.test(key)) {
          url.searchParams.set(key, '[redacted]');
        }
      }
      return url.href === new URL(value).href ? value : url.href;
    } catch {
      return value;
    }
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact(item, credentials, secret));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        redact(item, credentials, secret || CREDENTIAL_FIELD.test(key)),
      ]),
    );
  }
  return secret && value !== null ? '[redacted]' : value;
}
