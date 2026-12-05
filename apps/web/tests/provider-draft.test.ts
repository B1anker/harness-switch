import { expect, test } from '@rstest/core';
import {
  PROVIDER_PRESETS,
  type ProviderPreset,
  type ProviderPublic,
} from '@seaveyon/harness-switch-shared';
import {
  applyPreset,
  draftFromEntry,
  type EndpointDraft,
  emptyProviderDraft,
  primaryEndpoint,
  providerNameFromUrl,
  toCreateRequest,
  toUpdateRequest,
  validateProviderDraft,
} from '@/components/provider-creator/draft';

const preset = (id: string): ProviderPreset => PROVIDER_PRESETS.find((item) => item.id === id)!;
const KIMI = preset('kimi');

test('a derived name is the hostname without the labels every host has', () => {
  expect(providerNameFromUrl('https://api.example.com/v1')).toBe('example.com');
  expect(providerNameFromUrl('https://www.example.co.uk/anthropic')).toBe('example.co.uk');
  expect(providerNameFromUrl('https://open.bigmodel.cn/api/paas/v4')).toBe('bigmodel.cn');
  // An address is already as short as it gets.
  expect(providerNameFromUrl('http://192.168.1.8:8080/v1')).toBe('192.168.1.8');
  expect(providerNameFromUrl('http://localhost:11434/v1')).toBe('localhost');
  // Half of a URL is not one; the name field simply stays empty until it is.
  expect(providerNameFromUrl('h')).toBe('');
  expect(providerNameFromUrl('')).toBe('');
});

test('a preset files every endpoint it declares and binds the one asked for', () => {
  const anthropic = KIMI.endpoints[1]!.baseUrl;
  const filled = applyPreset(emptyProviderDraft(), KIMI, {
    name: 'Kimi',
    preferredBaseUrl: anthropic,
  });
  expect(filled).toMatchObject({ name: 'Kimi', nameOrigin: 'preset', primary: 'anthropic' });
  expect(filled.endpoints.map((endpoint) => endpoint.key)).toEqual(['openai', 'anthropic']);
  // A trailing slash is the same address as far as the choice goes.
  expect(
    applyPreset(emptyProviderDraft(), KIMI, { name: 'Kimi', preferredBaseUrl: `${anthropic}/` })
      .primary,
  ).toBe('anthropic');
  // Without a preference the preset's first endpoint is the one bound.
  expect(applyPreset(emptyProviderDraft(), KIMI, { name: 'Kimi' }).primary).toBe('openai');
});

test('a name the user typed survives a preset, and one a preset gave is replaced', () => {
  const typed = { ...emptyProviderDraft(), name: 'Work account', nameOrigin: 'user' as const };
  expect(applyPreset(typed, KIMI, { name: 'Kimi' })).toMatchObject({
    name: 'Work account',
    nameOrigin: 'user',
  });
  const fromPreset = applyPreset(emptyProviderDraft(), KIMI, { name: 'Kimi' });
  expect(applyPreset(fromPreset, preset('deepseek'), { name: 'DeepSeek' })).toMatchObject({
    name: 'DeepSeek',
    nameOrigin: 'preset',
  });
});

test('an update leaves a blank key out so the stored one is kept', () => {
  const entry: ProviderPublic = {
    id: 'kimi',
    name: 'Kimi',
    apiKeyConfigured: true,
    endpoints: [{ key: 'openai', label: '', baseUrl: 'https://api.moonshot.cn/v1' }],
    updatedAt: '2026-12-05T00:00:00.000Z',
  };
  const draft = draftFromEntry(entry);
  // The server never returns key material, so an edit starts from nothing typed.
  expect(draft.apiKey).toBe('');
  const request = toUpdateRequest(draft);
  expect(request).toEqual({
    name: 'Kimi',
    endpoints: [{ key: 'openai', label: '', baseUrl: 'https://api.moonshot.cn/v1' }],
    notes: undefined,
  });
  expect('apiKey' in request).toBe(false);
  // A key that was typed is sent, trimmed.
  expect(toUpdateRequest({ ...draft, apiKey: ' sk-rotated ' }).apiKey).toBe('sk-rotated');
});

test('a new entry is sent whole and trimmed; it needs a key and a name, an edit needs neither', () => {
  const draft = {
    ...emptyProviderDraft('https://api.example.com/v1'),
    name: ' relay ',
    apiKey: ' ',
  };
  expect(toCreateRequest({ ...draft, apiKey: ' sk-relay ' })).toEqual({
    name: 'relay',
    apiKey: 'sk-relay',
    endpoints: [{ key: 'main', label: '', baseUrl: 'https://api.example.com/v1' }],
    notes: undefined,
  });
  expect(validateProviderDraft(draft, { requireApiKey: true })).toEqual({
    apiKey: { key: 'vault.error.apiKeyRequired' },
    endpoints: {},
  });
  expect(validateProviderDraft(draft, { requireApiKey: false })).toEqual({ endpoints: {} });
  expect(validateProviderDraft({ ...draft, name: '' }, { requireApiKey: false })).toMatchObject({
    name: { key: 'vault.error.nameRequired' },
  });
});

test('the bound endpoint falls back to the first once the chosen one is gone', () => {
  const endpoints: EndpointDraft[] = [
    { key: 'main', baseUrl: 'https://a.example/v1', label: '' },
    { key: 'spare', baseUrl: 'https://b.example/v1', label: '' },
  ];
  const draft = { ...emptyProviderDraft(), endpoints, primary: 'spare' };
  expect(primaryEndpoint(draft)?.key).toBe('spare');
  expect(primaryEndpoint({ ...draft, endpoints: endpoints.slice(0, 1) })?.key).toBe('main');
  expect(primaryEndpoint(emptyProviderDraft())).toBeUndefined();
});
