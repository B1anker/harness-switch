import type { HarnessSummary, ProfilePublic } from '@seaveyon/harness-switch-shared';
import { useState } from 'react';
import { useAppStore } from '@/stores/app-store';
import type { ProfileFieldErrors } from './types';
import type { ModelCatalog } from './use-model-catalog';

/** What a probe tests: the connection exactly as the form holds it right now. */
export type ProbeConnection = {
  baseUrl: string;
  /** A typed key, for a draft or an inline profile. */
  apiKey: string;
  /** A vault entry, whose key the server resolves. */
  providerId: string;
  /** Changes whenever the three above do, so a verdict never outlives the values it saw. */
  signature: string;
};

type Options = {
  harness: HarnessSummary;
  profile: ProfilePublic | null;
  catalog: ModelCatalog;
  connection: ProbeConnection;
  model: string;
  /** Raises the error of one field, for the checks that stop a probe before it starts. */
  failField(key: 'baseUrl' | 'apiKey', errorKey: string): void;
  report(error: unknown): void;
};

/**
 * Tests the form's current values without saving. A typed inline key is tested as a
 * draft; with a vault entry selected the key resolves server-side; an edit with no new
 * key tests the stored credential.
 */
export function useProfileProbe({
  harness,
  profile,
  catalog,
  connection,
  model,
  failField,
  report,
}: Options) {
  const probeDraft = useAppStore((state) => state.probeDraft);
  const probeProfile = useAppStore((state) => state.probeProfile);
  const [action, setAction] = useState<'models' | 'completion' | null>(null);

  async function run(completion = false): Promise<void> {
    const url = connection.baseUrl.trim();
    if (!url) {
      failField('baseUrl', 'profile.error.baseUrlRequired');
      return;
    }
    const probedModel = model.trim();
    if (!connection.providerId && !connection.apiKey.trim() && !profile) {
      failField('apiKey', 'profile.error.apiKeyRequired');
      return;
    }
    setAction(completion ? 'completion' : 'models');
    try {
      await catalog.probe.run(async () => {
        const result = await (connection.providerId || connection.apiKey.trim()
          ? probeDraft({
              baseUrl: url,
              ...(connection.providerId
                ? { providerId: connection.providerId }
                : { apiKey: connection.apiKey }),
              ...(completion ? { completion: true } : {}),
              ...(completion && probedModel ? { model: probedModel } : {}),
            })
          : // The saved-profile route caches per profile, so an explicit click here means
            // "test it now": refresh bypasses a cached verdict the user just asked to redo.
            probeProfile(
              harness.id,
              profile?.name ?? '',
              completion
                ? {
                    completion: true,
                    refresh: true,
                    ...(probedModel ? { model: probedModel } : {}),
                  }
                : undefined,
            ));
        if (!completion) {
          catalog.remember(connection.signature, result.ok ? (result.models ?? []) : []);
        }
        return result;
      });
    } catch (err) {
      report(err);
    } finally {
      setAction(null);
    }
  }

  return { run, action, pending: catalog.probe.pending, result: catalog.probe.result };
}

/** The error of one field, with every other field's error left as it is. */
export function fieldError(
  errors: ProfileFieldErrors,
  key: string,
  errorKey: string,
): ProfileFieldErrors {
  return { ...errors, [key]: { key: errorKey } };
}

export type ProfileProbe = ReturnType<typeof useProfileProbe>;
