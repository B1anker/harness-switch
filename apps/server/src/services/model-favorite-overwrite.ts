import type { HarnessId } from '@seaveyon/harness-switch-shared';
import {
  connectionProtocols,
  ERROR_CODES,
  FAVORITE_PROTOCOL_SUPPORT,
  type FavoriteConnection,
  type FavoriteInput,
  type OverwriteAffected,
  type OverwriteRemap,
  pickProtocolForHarness,
  syncConnectionProtocols,
} from '@seaveyon/harness-switch-shared';

/** A profile still linked to the template, as the overwrite resolution consumes it. */
export type OverwriteReference = {
  harness: HarnessId;
  name: string;
  link: { connectionId: string; collectionOverrides?: unknown };
};

export type OverwriteProblem = { code: string };

export type OverwriteResolution = {
  /** Draft with the auto-absorbed protocol copies folded in; chosen remaps absorb nothing. */
  resolved: FavoriteInput;
  affected: OverwriteAffected[];
  /** The complete decision set: auto entries plus the accepted explicit ones. */
  remaps: OverwriteRemap[];
  problems: OverwriteProblem[];
};

/**
 * Resolve which linked configurations the draft strands and where each one goes.
 *
 * Auto mapping stays the deterministic equivalent replacement: same account, same
 * endpoint, same model — and only when exactly one such candidate exists, because the
 * schema permits several connections that differ only in protocol combination. An
 * explicit choice may cross accounts and endpoints but must be protocol-compatible on
 * its own merits; it never absorbs the removed row's protocols, so the projection
 * cannot silently slide onto a different protocol than the user picked.
 */
export function resolveOverwriteRemaps({
  current,
  draft,
  refs,
  remaps,
}: {
  current: { connections: FavoriteConnection[] };
  draft: FavoriteInput;
  refs: OverwriteReference[];
  remaps: OverwriteRemap[];
}): OverwriteResolution {
  const problems: OverwriteProblem[] = [];
  const affected: OverwriteAffected[] = [];
  const resolvedRemaps: OverwriteRemap[] = [];
  const absorbed = new Map<string, FavoriteConnection>();
  const usedExplicit = new Set(
    remaps.map((remap) => `${remap.harness}/${remap.profile}/${remap.fromConnectionId}`),
  );
  for (const ref of refs) {
    if (draft.connections.some((connection) => connection.id === ref.link.connectionId)) {
      continue;
    }
    const previous = current.connections.find(
      (connection) => connection.id === ref.link.connectionId,
    );
    const fallback = ref.link as unknown as {
      providerId?: string;
      providerEndpoint?: string;
      requestModelId?: string;
    };
    const old = {
      providerId: previous?.providerId ?? fallback.providerId ?? '',
      endpointKey: previous?.endpointKey ?? fallback.providerEndpoint ?? '',
      requestModelId: previous?.requestModelId ?? fallback.requestModelId ?? '',
    };
    const explicit = remaps.find(
      (remap) =>
        remap.harness === ref.harness &&
        remap.profile === ref.name &&
        remap.fromConnectionId === ref.link.connectionId,
    );
    usedExplicit.delete(`${ref.harness}/${ref.name}/${ref.link.connectionId}`);
    const sameAccount = draft.connections.filter(
      (connection) =>
        connection.providerId === old.providerId &&
        connection.endpointKey === old.endpointKey &&
        connection.requestModelId === old.requestModelId,
    );
    let target: FavoriteConnection | undefined;
    let resolution: OverwriteAffected['resolution'] = 'none';
    if (explicit) {
      target = draft.connections.find((connection) => connection.id === explicit.connectionId);
      if (!target) {
        problems.push({ code: ERROR_CODES.favoriteEndpointMissing });
        continue;
      }
      if (!pickProtocolForHarness(target, ref.harness)) {
        problems.push({ code: ERROR_CODES.favoriteProtocolUnsupported });
        continue;
      }
      // The server owns the label: picking the one deterministic equivalent behaves as
      // auto (protocols absorb, like the regular save path); any other explicit pick
      // keeps the target's own protocols so the projection cannot slide to another one.
      const isEquivalent = sameAccount.length === 1 && sameAccount[0]!.id === target.id;
      resolution = isEquivalent ? 'auto' : 'chosen';
      if (isEquivalent) {
        target = absorb(target, previous, ref.harness, absorbed);
      }
    } else if (sameAccount.length === 1) {
      target = absorb(sameAccount[0]!, previous, ref.harness, absorbed);
      if (!target || !pickProtocolForHarness(target, ref.harness)) {
        problems.push({ code: ERROR_CODES.favoriteProtocolUnsupported });
        continue;
      }
      resolution = 'auto';
    }
    const collectionManaged = ref.link.collectionOverrides !== undefined;
    affected.push({
      harness: ref.harness,
      profile: ref.name,
      inUse: false,
      collectionManaged,
      from: {
        connectionId: ref.link.connectionId,
        providerId: old.providerId,
        endpointKey: old.endpointKey,
        requestModelId: old.requestModelId,
      },
      resolution,
      ...(target ? { connectionId: target.id } : {}),
    });
    if (!target || resolution === 'none') {
      continue;
    }
    resolvedRemaps.push({
      harness: ref.harness,
      profile: ref.name,
      fromConnectionId: ref.link.connectionId,
      resolution,
      connectionId: target.id,
      overwriteDiverged: explicit?.overwriteDiverged ?? false,
      ignorePreference: explicit?.ignorePreference ?? false,
      allowAuthOverwrite: explicit?.allowAuthOverwrite,
    });
  }
  // A decision without a stranded reference behind it would apply to a set the user
  // never saw previewed.
  if (usedExplicit.size) {
    problems.push({ code: ERROR_CODES.favoritePlanStale });
  }
  return {
    resolved: {
      ...draft,
      connections: draft.connections.map((connection) => absorbed.get(connection.id) ?? connection),
    },
    affected,
    remaps: resolvedRemaps,
    problems,
  };
}

/**
 * The equivalent-collapse protocol merge, mirroring the regular save path: the removed
 * copy's protocols fold onto the survivor so a linked tool keeps a supported protocol.
 * Only called for auto mappings — an explicit channel change keeps its own protocols.
 */
function absorb(
  candidate: FavoriteConnection,
  previous: FavoriteConnection | undefined,
  harness: HarnessId,
  absorbed: Map<string, FavoriteConnection>,
): FavoriteConnection | undefined {
  if (!previous) {
    return candidate;
  }
  const base = absorbed.get(candidate.id) ?? candidate;
  const missingHarnessProtocol = pickProtocolForHarness(base, harness)
    ? []
    : [FAVORITE_PROTOCOL_SUPPORT[harness][0]!];
  const merged = {
    ...base,
    ...syncConnectionProtocols([
      ...connectionProtocols(base),
      ...connectionProtocols(previous),
      ...missingHarnessProtocol,
    ]),
  };
  absorbed.set(merged.id, merged);
  return merged;
}
