import { describe, expect, test } from 'bun:test';
import { parse as parseToml } from 'smol-toml';
import { stringifyToml } from '../src/services/adapters/serialize';
import { rewriteToml } from '../src/services/adapters/toml-patch';

type Config = Record<string, unknown>;

/** What every caller does: parse the live file, change a few values, hand it back. */
function edit(text: string, mutate: (config: Config) => void): string {
  const config = parseToml(text) as Config;
  mutate(config);
  return rewriteToml(text, config);
}

function providers(config: Config): Config {
  return config.model_providers as Config;
}

/** A Codex-shaped config with a note in every place a user leaves one. */
const CONFIG = [
  '# Codex config',
  'model = "gpt-5"   # inline note',
  'approve_policy = "on-request"',
  '',
  '[mcp_servers.fs]  # filesystem access',
  'command = "npx"',
  '',
  '  [mcp_servers.fs.env]',
  '  HOME_DIR = "/tmp"',
  '',
  '[model_providers.old]',
  'name = "Old"   # old relay',
  'base_url = "https://old.example.com/v1"',
  'wire_api = "responses"',
  '',
].join('\n');

const RELAY = { name: 'Relay', base_url: 'https://relay.example.com/v1', wire_api: 'responses' };

describe('rewriteToml', () => {
  test('rewrites a value in place and leaves every other byte alone', () => {
    const out = edit(CONFIG, (config) => {
      config.model = 'gpt-5-codex';
    });

    // One assertion covering the lot: the note above the table, the one on the header,
    // the indented sub-table, the blank lines, and the comment on the changed line.
    expect(out).toBe(
      CONFIG.replace('model = "gpt-5"   # inline note', 'model = "gpt-5-codex"   # inline note'),
    );
  });

  test('adds a key after the last key of the table it belongs to', () => {
    const out = edit(CONFIG, (config) => {
      (providers(config).old as Config).env_key = 'RELAY_KEY';
    });

    expect(out).toBe(
      CONFIG.replace('wire_api = "responses"\n', 'wire_api = "responses"\nenv_key = "RELAY_KEY"\n'),
    );
  });

  test('places a new table after the last table that shares its parent', () => {
    const out = edit(CONFIG, (config) => {
      providers(config).relay = RELAY;
    });

    // Beside its sibling, one blank line apart, rather than at the end of the file.
    expect(out).toBe(
      `${CONFIG}\n[model_providers.relay]\nname = "Relay"\nbase_url = "https://relay.example.com/v1"\nwire_api = "responses"\n`,
    );
  });

  test('removes a key', () => {
    const out = edit(CONFIG, (config) => {
      delete config.approve_policy;
    });

    expect(out).toBe(CONFIG.replace('approve_policy = "on-request"\n', ''));
  });

  test('removing the only sub-table leaves the emptied parent as a bare header', () => {
    // The caller asked for an empty `model_providers`, not for none at all, and TOML
    // only has a table while something declares it.
    const out = edit(CONFIG, (config) => {
      delete providers(config).old;
    });

    expect(out).toBe(
      CONFIG.replace('[model_providers.old]', '[model_providers]').replace(
        'name = "Old"   # old relay\nbase_url = "https://old.example.com/v1"\nwire_api = "responses"\n',
        '',
      ),
    );
  });

  test('removes a whole table and the blank line that separated it, keeping the rest', () => {
    // The official route: every managed line goes, the MCP server's notes stay.
    const out = edit(CONFIG, (config) => {
      delete config.model_providers;
      delete config.model;
      delete config.approve_policy;
    });

    expect(out).toBe(
      '# Codex config\n\n[mcp_servers.fs]  # filesystem access\ncommand = "npx"\n\n  [mcp_servers.fs.env]\n  HOME_DIR = "/tmp"\n\n',
    );
  });

  test('keeps the blank line between two tables it emptied', () => {
    // Kimi's revoke: each table loses its only entry and is left as a bare header.
    const out = edit(
      'default_model = "relay"\n\n[providers.relay]\ntype = "openai_legacy"\n\n[models.relay]\nprovider = "relay"\n',
      (config) => {
        delete config.default_model;
        delete (config.providers as Config).relay;
        delete (config.models as Config).relay;
      },
    );

    expect(out).toBe('[providers]\n\n[models]\n');
  });

  test('changes nothing on a second pass, so drift stays in sync', () => {
    const addRelay = (config: Config) => {
      providers(config).relay = RELAY;
    };
    const once = edit(CONFIG, addRelay);

    expect(edit(once, addRelay)).toBe(once);
  });

  test('rewrites a value inside an inline table on its own line', () => {
    const out = edit(
      'model_providers = { old = { name = "Old" } }  # inline\nmodel = "gpt-5"\n',
      (config) => {
        providers(config).relay = { name: 'Relay' };
      },
    );

    expect(out).toBe(
      'model_providers = { old = { name = "Old" }, relay = { name = "Relay" } }  # inline\nmodel = "gpt-5"\n',
    );
  });

  test('adds a dotted key only beside the keys that opened the table', () => {
    const out = edit('[t]\np.q = 1\n', (config) => {
      (config.t as Config).p = { q: 1, r: 2 };
    });

    expect(out).toBe('[t]\np.q = 1\np.r = 2\n');
  });

  test('reads quoted keys, and quotes what it writes', () => {
    const out = edit(
      '[model_providers."my relay"]\nname = "x"\n\n[other]\n"a.b" = 1\n',
      (config) => {
        providers(config)['my relay'] = { name: 'y' };
        (config.other as Config)['a.b'] = 2;
        (config.other as Config)['c d'] = 3;
      },
    );

    expect(out).toBe('[model_providers."my relay"]\nname = "y"\n\n[other]\n"a.b" = 2\n"c d" = 3\n');
  });

  test('matches the indentation of the table it writes into', () => {
    const out = edit(
      '[model_providers.old]\n  name = "Old"\n\n  [model_providers.old.http_headers]\n  X = "y"\n',
      (config) => {
        (providers(config).old as Config).wire_api = 'responses';
      },
    );

    expect(out).toContain('  name = "Old"\n  wire_api = "responses"\n');
  });

  test('puts a root key above the first table when the root had none', () => {
    const out = edit('# top note\n\n[a]\nx = 1\n', (config) => {
      config.model = 'gpt-5';
    });

    expect(out).toBe('# top note\n\nmodel = "gpt-5"\n\n[a]\nx = 1\n');
  });

  test('keeps the comment of a file that had nothing else, whichever order it is asked in', () => {
    const keyThenTable = edit('# my notes\n', (config) => {
      config.model = 'gpt-5';
      config.model_providers = { relay: { name: 'Relay' } };
    });
    const tableThenKey = edit('# my notes\n', (config) => {
      config.model_providers = { relay: { name: 'Relay' } };
      config.model = 'gpt-5';
    });

    // A root key written under a table header would belong to that table, so the two
    // must land the same way round however the plan was ordered.
    expect(keyThenTable).toBe(
      '# my notes\nmodel = "gpt-5"\n\n[model_providers.relay]\nname = "Relay"\n',
    );
    expect(tableThenKey).toBe(keyThenTable);
  });

  test('keeps CRLF line endings, on the lines it adds too', () => {
    const out = edit('model = "gpt-5"\r\n\r\n[a]\r\nname = "Old"\r\n', (config) => {
      config.model = 'gpt-6';
      config.added = { name: 'New' };
    });

    expect(out).toBe(
      'model = "gpt-6"\r\n\r\n[a]\r\nname = "Old"\r\n\r\n[added]\r\nname = "New"\r\n',
    );
  });

  test('is not taken in by key-like text inside multi-line values', () => {
    const text = [
      'prompt = """',
      '[model_providers.fake]',
      'model = "decoy"',
      '"""',
      'steps = [',
      '  "a",  # model = "also decoy"',
      '  "b",',
      ']',
      'model = "gpt-5"',
      '',
      '[model_providers.real]',
      'name = "Real"',
    ].join('\n');
    const out = edit(text, (config) => {
      config.model = 'gpt-6';
      (providers(config).real as Config).base_url = 'https://y';
    });

    // The file ended without a newline; the line added after its last one brings its
    // own, as every inserted line does.
    expect(out).toBe(
      text
        .replace('model = "gpt-5"\n', 'model = "gpt-6"\n')
        .replace('name = "Real"', 'name = "Real"\nbase_url = "https://y"\n'),
    );
  });

  test('leaves a date in the form it was written', () => {
    // The serializer would print `07:32:00.000Z`; a value nothing changed should not move.
    const out = edit('d = 1979-05-27T07:32:00Z\nmodel = "gpt-5"\n', (config) => {
      config.model = 'gpt-6';
    });

    expect(out).toBe('d = 1979-05-27T07:32:00Z\nmodel = "gpt-6"\n');
  });

  test('skips an undefined member, as the serializer does', () => {
    const out = edit('limit = nan\nmodel = "gpt-5"\n', (config) => {
      config.model = 'gpt-6';
      config.gone = undefined;
    });

    expect(out).toBe('limit = nan\nmodel = "gpt-6"\n');
  });
});

describe('rewriteToml fallbacks', () => {
  test('writes an absent or blank file the way the serializer does', () => {
    const value = { a: { b: 1 } };

    expect(rewriteToml(undefined, value)).toBe(stringifyToml(value));
    expect(rewriteToml('  \n', value)).toBe(stringifyToml(value));
  });

  test('rewrites the whole file when a key sits under an array of tables', () => {
    // Which element of the array the value belongs to is not a line edit's to decide.
    const out = edit('[[fruit]]\nname = "apple"\n\nmodel = "gpt-5"\n', (config) => {
      config.fruit = [{ name: 'pear' }];
      config.model = 'gpt-6';
    });

    expect(out).toBe(stringifyToml({ fruit: [{ name: 'pear' }], model: 'gpt-6' }));
  });

  test('rewrites the whole file when a table stops being a table', () => {
    const out = edit('[a]\nx = 1\n', (config) => {
      config.a = 'scalar';
    });

    expect(out).toBe(stringifyToml({ a: 'scalar' }));
  });

  test('rewrites the whole file rather than extend a header-made table with a dotted key', () => {
    // `[a.b.d]` made `a.b` a table without giving it a header of its own, and TOML does
    // not let `[a]` add to it as `b.c = 1`. The editor does not try, so the outcome
    // never depends on the parse check.
    const out = edit('[a.b.d]\nx = 1\n\n[a]\nn = 0\n', (config) => {
      (config.a as Config).b = { d: { x: 1 }, c: 1 };
    });

    expect(out).toBe(stringifyToml({ a: { b: { d: { x: 1 }, c: 1 }, n: 0 } }));
  });
});
