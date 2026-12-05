import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import type {
  ExtractProfileProviderResponse,
  ProviderPublic,
} from '@seaveyon/harness-switch-shared';
import { ERROR_CODES } from '@seaveyon/harness-switch-shared';
import { HttpError } from '../src/common/errors';
import { IEnvironmentService } from '../src/services/environment';
import { IFileService } from '../src/services/files';
import { IProfileService } from '../src/services/profiles';
import { createSandbox, createTestApp, type Sandbox, type TestApp } from './support';

/**
 * Deliberately unlike anything a real key looks like: a match can only ever mean the
 * plaintext reached a place it should not have.
 */
const SECRET = 'canary-inline-PLAINTEXT-7f3a';
const BASE_URL = 'https://api.example.com/v1';

let sandbox: Sandbox;

beforeEach(() => {
  sandbox = createSandbox('hsw-extract', { env: (home) => ({ CODEX_HOME: home('.codex') }) });
});

afterEach(() => {
  sandbox.dispose();
});

async function createInlineProfile(context: TestApp, name = 'legacy'): Promise<void> {
  const response = await context.post('/api/harnesses/claude/profiles', {
    name,
    baseUrl: BASE_URL,
    apiKey: SECRET,
    model: 'claude-sonnet-4-5',
  });
  expect(response.status).toBe(201);
}

function extract(context: TestApp, name = 'legacy', body: unknown = {}): Promise<Response> {
  return context.post(
    `/api/harnesses/claude/profiles/${encodeURIComponent(name)}/extract-provider`,
    body,
  );
}

async function codeOf(response: Response): Promise<string> {
  return ((await response.json()) as { code: string }).code;
}

async function storedProfile(name = 'legacy'): Promise<Record<string, unknown>> {
  const raw = await readFile(sandbox.data('profiles.json'), 'utf8');
  expect(raw).not.toContain(SECRET);
  return (JSON.parse(raw) as { claude: Record<string, Record<string, unknown>> }).claude[name]!;
}

async function vaultIds(context: TestApp): Promise<string[]> {
  const listed = await context.json<{ items: ProviderPublic[] }>('/api/providers');
  return listed.items.map((item) => item.id);
}

async function liveToken(): Promise<string | undefined> {
  const settings = JSON.parse(await readFile(sandbox.home('.claude', 'settings.json'), 'utf8')) as {
    env: Record<string, string>;
  };
  return settings.env.ANTHROPIC_AUTH_TOKEN;
}

/**
 * Runs `run` with every console method redirected, so the test reads exactly what the
 * server printed meanwhile. The log service writes through `console`, and so does anything
 * that crashes underneath it.
 */
async function withCapturedOutput<T>(
  run: () => Promise<T>,
): Promise<{ result: T; output: string }> {
  const lines: string[] = [];
  const record = (...args: unknown[]) => {
    const rendered = args.map((arg) => (arg instanceof Error ? (arg.stack ?? '') : String(arg)));
    lines.push(rendered.join(' '));
  };
  const original = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
  };
  Object.assign(console, { log: record, info: record, warn: record, error: record, debug: record });
  try {
    return { result: await run(), output: lines.join('\n') };
  } finally {
    Object.assign(console, original);
  }
}

describe('extract-provider', () => {
  test('requires authentication', async () => {
    const { app } = await createTestApp();
    const response = await app.request('/api/harnesses/claude/profiles/legacy/extract-provider', {
      method: 'POST',
    });
    expect(response.status).toBe(401);
  });

  test('moves an inline credential into the vault and rebinds the profile without the key leaving the server', async () => {
    const context = await createTestApp();
    await createInlineProfile(context);

    const { result: response, output } = await withCapturedOutput(() => extract(context));
    expect(response.status).toBe(200);
    const text = await response.text();
    const body = JSON.parse(text) as ExtractProfileProviderResponse;

    // Nowhere the plaintext may appear: the response, the console, either store on disk.
    expect(text).not.toContain(SECRET);
    expect(output).not.toContain(SECRET);
    const vaultRaw = await readFile(sandbox.data('vault.json'), 'utf8');
    expect(vaultRaw).not.toContain(SECRET);

    expect(body.provider).toMatchObject({
      id: 'legacy',
      name: 'legacy',
      apiKeyConfigured: true,
      endpoints: [{ key: 'main', label: 'main', baseUrl: BASE_URL }],
    });
    expect(body.profile).toMatchObject({
      harness: 'claude',
      name: 'legacy',
      baseUrl: BASE_URL,
      providerId: body.provider.id,
      providerEndpoint: 'main',
    });
    expect(await storedProfile()).toMatchObject({
      provider_id: 'legacy',
      provider_endpoint: 'main',
    });
    // The entry is named after the profile and still resolves to the original credential.
    expect(JSON.parse(vaultRaw).entries.legacy).toBeDefined();
    expect(context.services.get(IProfileService).decrypt('claude', 'legacy').apiKey).toBe(SECRET);
  });

  test('a repeated call reports the existing binding and adds no second entry', async () => {
    const context = await createTestApp();
    await createInlineProfile(context);
    const first = (await (await extract(context)).json()) as ExtractProfileProviderResponse;

    const again = await extract(context);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(first);
    expect(await vaultIds(context)).toEqual(['legacy']);
  });

  test('honours a supplied name and endpoint key, and reads blanks as the defaults', async () => {
    const context = await createTestApp();
    await createInlineProfile(context, 'named');
    await createInlineProfile(context, 'blank');

    const custom = (await (
      await extract(context, 'named', {
        providerName: 'Shared relay',
        endpointKey: 'relay',
      })
    ).json()) as ExtractProfileProviderResponse;
    expect(custom.provider).toMatchObject({
      name: 'Shared relay',
      endpoints: [{ key: 'relay', baseUrl: BASE_URL }],
    });
    expect(custom.profile).toMatchObject({ providerEndpoint: 'relay' });

    const blank = (await (
      await extract(context, 'blank', {
        providerName: '',
        endpointKey: '',
      })
    ).json()) as ExtractProfileProviderResponse;
    expect(blank.provider).toMatchObject({
      name: 'blank',
      endpoints: [{ key: 'main', baseUrl: BASE_URL }],
    });
    expect(blank.profile).toMatchObject({ providerEndpoint: 'main' });
    expect((await vaultIds(context)).toSorted()).toEqual(['blank', 'shared-relay']);
  });

  test('a profile with no credential is refused before anything is written', async () => {
    const context = await createTestApp();
    const services = context.services;
    // The create route never stores a keyless profile, so lay one down the way an older
    // layout or a hand edit would: an empty envelope decrypts to an empty key.
    services.get(IFileService).writeJson(services.get(IEnvironmentService).files.profiles, {
      claude: {
        keyless: { base_url: BASE_URL, api_key: {}, model: '', notes: '', updated_at: '' },
      },
    });

    const response = await extract(context, 'keyless');
    expect(response.status).toBe(400);
    expect(await codeOf(response)).toBe(ERROR_CODES.profileApiKeyRequired);
    expect(await vaultIds(context)).toEqual([]);
  });

  test('an invalid endpoint key is rejected by the request schema', async () => {
    const context = await createTestApp();
    await createInlineProfile(context);

    const response = await extract(context, 'legacy', { endpointKey: 'not/allowed' });
    expect(response.status).toBe(400);
    expect(await codeOf(response)).toBe('validation.endpointKeySlash');
    expect(await vaultIds(context)).toEqual([]);
  });

  test('answers 404 for an unknown profile and an unknown harness', async () => {
    const context = await createTestApp();
    const missingProfile = await extract(context, 'ghost');
    expect(missingProfile.status).toBe(404);
    expect(await codeOf(missingProfile)).toBe(ERROR_CODES.profileNotFound);

    const missingHarness = await context.post(
      '/api/harnesses/not-a-tool/profiles/legacy/extract-provider',
      {},
    );
    expect(missingHarness.status).toBe(404);
    expect(await codeOf(missingHarness)).toBe(ERROR_CODES.harnessNotFound);
  });

  test('the active profile keeps the same credential and address throughout', async () => {
    const context = await createTestApp();
    await createInlineProfile(context);
    expect((await context.post('/api/harnesses/claude/profiles/legacy/activate')).status).toBe(200);
    expect(await liveToken()).toBe(SECRET);

    expect((await extract(context)).status).toBe(200);

    // The rendered file depends on the decrypted values, which this move leaves unchanged,
    // so the live file needs no rewrite and the profile stays the one in force.
    expect(await liveToken()).toBe(SECRET);
    const summary = await context.json<{ active: { name: string } }>('/api/harnesses/claude');
    expect(summary.active.name).toBe('legacy');
    // A profile saved before the move activates afterwards on the vault's copy of the key.
    expect((await context.post('/api/harnesses/claude/profiles/legacy/activate')).status).toBe(200);
    expect(await liveToken()).toBe(SECRET);
  });

  test('a profile whose vault entry was lost can still be moved', async () => {
    const context = await createTestApp();
    const services = context.services;
    await context.post('/api/providers', { name: 'vanished', apiKey: SECRET });
    await context.post('/api/harnesses/claude/profiles', {
      name: 'legacy',
      baseUrl: BASE_URL,
      providerId: 'vanished',
    });
    // Stand in for the entry disappearing underneath a referencing profile.
    services.get(IFileService).writeJson(services.get(IEnvironmentService).files.vault, {
      version: 1,
      entries: {},
    });

    const response = await extract(context);
    expect(response.status).toBe(200);
    const body = (await response.json()) as ExtractProfileProviderResponse;
    expect(body.provider.name).toBe('legacy');
    expect(context.services.get(IProfileService).decrypt('claude', 'legacy').apiKey).toBe(SECRET);
  });

  test('rolls the new entry back when the profile cannot be rebound', async () => {
    const context = await createTestApp();
    await createInlineProfile(context);
    spyOn(context.services.get(IProfileService), 'upsert').mockImplementation(() => {
      throw new HttpError(409, 'refused by the test', {
        code: ERROR_CODES.favoriteProfileDiverged,
      });
    });

    const response = await extract(context);
    expect(response.status).toBe(409);
    expect(await codeOf(response)).toBe(ERROR_CODES.favoriteProfileDiverged);
    // The credential was not left behind in an entry nothing references.
    expect(await vaultIds(context)).toEqual([]);
  });
});
