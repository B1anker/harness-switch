import { ERROR_CODES } from '@seaveyon/harness-switch-shared';
import { isMap, isSeq, parseDocument, YAMLSeq } from 'yaml';
import { HttpError } from '../../common/errors';
import { tryParseYamlDocument } from './serialize';

/** The entries whose config this adapter writes. */
export const MANAGED_ENTRIES = ['llm-pi-ai', 'llm-deepseek', 'agent-default-model'] as const;

/**
 * The managed entries that a DSH home patch (`$DSH_HOME/cordis.patch.yml`) overrides.
 * That layer ranks above every profile, so for these the profile file says one thing
 * while DSH runs another, and nothing written below it can change that.
 */
export function homePatchOverrides(text: string | undefined): string[] {
  const contents = tryParseYamlDocument(text)?.contents;
  if (!isSeq(contents)) {
    return [];
  }
  return contents.items.flatMap((item) => {
    if (!isMap(item) || item.has('insert') || !item.has('config')) {
      return [];
    }
    const id = item.get('id');
    return typeof id === 'string' && (MANAGED_ENTRIES as readonly string[]).includes(id)
      ? [id]
      : [];
  });
}

/**
 * The slice of the yaml Document API the DSH adapter navigates by. Every path starts with
 * a settings namespace (`llm-pi-ai`, `llm-deepseek`, `agent-default-model`); the legacy
 * object-root document satisfies it directly.
 */
export type SettingsDocument = {
  getIn(path: readonly unknown[]): unknown;
  setIn(path: readonly unknown[], value: unknown): void;
  deleteIn(path: readonly unknown[]): void;
  toString(): string;
};

/**
 * DSH 0.2 composes a profile from `cordis.patch.yml`: a top-level array of loader rows
 * `{ id, name?, config? }`, where a row's `config` replaces the one beneath it whole. This
 * projects the namespace paths onto the rows the adapter owns and leaves every other row,
 * comment and `!!js` expression as the user wrote it.
 *
 * A row names no plugin on purpose: the entry itself comes from DSH's bundle, and a stale
 * `name` would make the loader skip the whole row.
 */
export class PatchSettingsDocument implements SettingsDocument {
  private readonly rows: YAMLSeq;

  constructor(
    private readonly document: ReturnType<typeof parseDocument>,
    path: string,
  ) {
    if (document.contents === null) {
      document.contents = new YAMLSeq();
    }
    if (!isSeq(document.contents)) {
      throw new HttpError(400, `${path} is not a DSH profile patch: expected a YAML array`, {
        code: ERROR_CODES.nativeConfigInvalid,
        params: { path, format: 'yaml' },
      });
    }
    this.rows = document.contents;
  }

  getIn([namespace, ...path]: readonly unknown[]): unknown {
    const index = this.row(namespace);
    return index < 0 ? undefined : this.document.getIn([index, 'config', ...path]);
  }

  setIn([namespace, ...path]: readonly unknown[], value: unknown): void {
    const index = this.ensureRow(namespace);
    this.document.setIn([index, 'config', ...path], value);
  }

  deleteIn([namespace, ...path]: readonly unknown[]): void {
    const index = this.row(namespace);
    if (index < 0) {
      return;
    }
    // Without a path the whole namespace goes, which hands the entry back to DSH's layers.
    if (path.length === 0) {
      this.document.delete(index);
      return;
    }
    this.document.deleteIn([index, 'config', ...path]);
  }

  toString(): string {
    return this.document.toString();
  }

  /** A row that inserts into a group may carry the same id; it is not a config override. */
  private row(namespace: unknown): number {
    return this.rows.items.findIndex(
      (item) => isMap(item) && !item.has('insert') && item.get('id') === namespace,
    );
  }

  private ensureRow(namespace: unknown): number {
    const existing = this.row(namespace);
    if (existing >= 0) {
      return existing;
    }
    this.rows.add(this.document.createNode({ id: namespace }));
    return this.rows.items.length - 1;
  }
}
