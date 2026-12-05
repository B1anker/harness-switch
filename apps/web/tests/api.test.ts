import { expect, test } from '@rstest/core';
import { HARNESS_IDS, harnessPresets } from '@seaveyon/harness-switch-shared';
import {
  auditPath,
  doctorPath,
  driftAdoptPath,
  driftPath,
  driftReapplyPath,
  operationsPath,
  profilePath,
  profilesCollectionPath,
  providerPath,
  providersPath,
} from '@/lib/api';
import { cn } from '@/lib/utils';

test('cn merges tailwind classes', () => {
  expect(cn('px-2', 'px-4')).toBe('px-4');
  expect(cn('text-sm', undefined, 'font-medium')).toBe('text-sm font-medium');
});

test('profilePath encodes profile names', () => {
  expect(profilesCollectionPath('claude')).toBe('/api/harnesses/claude/profiles');
  expect(profilePath('claude', 'openrouter-main')).toBe(
    '/api/harnesses/claude/profiles/openrouter-main',
  );
  expect(profilePath('kimi', 'prod key')).toBe('/api/harnesses/kimi/profiles/prod%20key');
});

test('auditPath builds optional limit query', () => {
  expect(auditPath()).toBe('/api/audit');
  expect(auditPath(50)).toBe('/api/audit?limit=50');
});

test('provider vault, drift and doctor helpers build the api paths', () => {
  expect(providersPath()).toBe('/api/providers');
  expect(providerPath('openrouter')).toBe('/api/providers/openrouter');
  expect(providerPath('prod key')).toBe('/api/providers/prod%20key');
  expect(driftPath()).toBe('/api/drift');
  expect(driftPath('claude')).toBe('/api/drift/claude');
  expect(driftReapplyPath('claude')).toBe('/api/drift/claude/reapply');
  expect(driftAdoptPath('claude')).toBe('/api/drift/claude/adopt');
  expect(doctorPath()).toBe('/api/doctor');
  expect(doctorPath('claude')).toBe('/api/doctor?harness=claude');
  expect(operationsPath()).toBe('/api/operations');
  expect(operationsPath('claude')).toBe('/api/operations?harness=claude');
});

test('every harness has presets derived from shared PROVIDER_PRESETS', () => {
  for (const id of HARNESS_IDS) {
    expect(harnessPresets(id).length).toBeGreaterThan(0);
  }
});
