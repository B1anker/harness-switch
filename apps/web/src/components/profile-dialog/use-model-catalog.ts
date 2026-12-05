import { useEffect, useRef, useState } from 'react';
import { useProbe } from '@/lib/use-probe';
import { useAppStore } from '@/stores/app-store';

/** A connection whose catalog can be fetched without the user typing anything. */
export type SavedConnection = {
  baseUrl: string;
  providerId: string;
};

/**
 * The model catalog of whatever connection the form points at, and the probe verdict of
 * the last explicit test.
 *
 * Selecting a saved provider fetches its catalog unasked, the way the template editor
 * does, so the model field becomes a dropdown without a click. A typed address is never
 * fetched on its own: that would send a half-typed key with every keystroke. Each
 * connection is asked once per dialog; a failure is silent and leaves the field an input.
 */
export function useModelCatalog(signature: string, saved: SavedConnection | null) {
  const probeDraft = useAppStore((state) => state.probeDraft);
  const probe = useProbe(signature);
  const [catalog, setCatalog] = useState<{ signature: string; models: string[] } | null>(null);
  /** Model ids per connection signature, empty for one that answered with nothing. */
  const seen = useRef(new Map<string, string[]>());
  const latest = useRef(saved);
  latest.current = saved;

  useEffect(() => {
    const target = latest.current;
    if (!target || seen.current.has(signature)) {
      return;
    }
    const controller = new AbortController();
    void probeDraft({ baseUrl: target.baseUrl, providerId: target.providerId }, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) {
          return;
        }
        const models = result.ok ? (result.models ?? []) : [];
        seen.current.set(signature, models);
        setCatalog({ signature, models });
      })
      .catch(() => {
        // A catalog nobody asked for is allowed to fail: the model field stays an input.
      });
    return () => controller.abort();
  }, [signature, probeDraft]);

  return {
    /** Model ids of the current connection's catalog; empty until one arrives. */
    models: catalog?.signature === signature ? catalog.models : [],
    probe,
    /** Records a catalog the caller fetched itself, so the connection is not asked again. */
    remember(fetchedSignature: string, models: string[]): void {
      seen.current.set(fetchedSignature, models);
      setCatalog({ signature: fetchedSignature, models });
    },
  };
}

export type ModelCatalog = ReturnType<typeof useModelCatalog>;
