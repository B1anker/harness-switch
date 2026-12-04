import type { HarnessId } from '@seaveyon/harness-switch-shared';
import {
  connectionProtocols,
  ERROR_CODES,
  FAVORITE_PROTOCOL_SUPPORT,
  type FavoriteConnection,
  type FavoriteInput,
  type ModelFavoriteLink,
  type OverwriteAffected,
  type OverwriteReferenceId,
  type OverwriteRemap,
  overwriteReferenceKey,
  pickProtocolForHarness,
  syncConnectionProtocols,
} from '@seaveyon/harness-switch-shared';

export type OverwriteReference = OverwriteReferenceId & {
  connectionId: string;
  collectionId?: string;
  link?: ModelFavoriteLink;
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
  const unused = new Map(remaps.map((remap) => [overwriteReferenceKey(remap), remap]));
  if (unused.size !== remaps.length) {
    problems.push({ code: ERROR_CODES.favoritePlanStale });
  }
  for (const ref of refs) {
    const retained = draft.connections.find((connection) => connection.id === ref.connectionId);
    if (retained && pickProtocolForHarness(retained, ref.harness)) {
      continue;
    }
    const previous = current.connections.find((connection) => connection.id === ref.connectionId);
    const old = {
      providerId: previous?.providerId ?? ref.link?.baseline.providerId ?? '',
      endpointKey: previous?.endpointKey ?? ref.link?.baseline.providerEndpoint ?? '',
      requestModelId: previous?.requestModelId ?? ref.link?.baseline.model ?? '',
    };
    const key = overwriteReferenceKey(ref);
    const explicit = unused.get(key);
    unused.delete(key);
    if (explicit && explicit.fromConnectionId !== ref.connectionId) {
      problems.push({ code: ERROR_CODES.favoritePlanStale });
      continue;
    }
    const sameAccount = draft.connections.filter(
      (connection) =>
        connection.id !== ref.connectionId &&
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
      // The server owns the label: picking the one deterministic equivalent behaves as
      // auto (protocols absorb, like the regular save path); any other explicit pick
      // keeps the target's own protocols so the projection cannot slide to another one.
      const isEquivalent = sameAccount.length === 1 && sameAccount[0]!.id === target.id;
      resolution = isEquivalent ? 'auto' : 'chosen';
      if (isEquivalent) {
        target = absorb(target, previous, ref.harness, absorbed);
      }
      if (!pickProtocolForHarness(target, ref.harness)) {
        problems.push({ code: ERROR_CODES.favoriteProtocolUnsupported });
        continue;
      }
    } else if (sameAccount.length === 1) {
      target = absorb(sameAccount[0]!, previous, ref.harness, absorbed);
      if (!target || !pickProtocolForHarness(target, ref.harness)) {
        problems.push({ code: ERROR_CODES.favoriteProtocolUnsupported });
        continue;
      }
      resolution = 'auto';
    }
    const identity = ref.profile === undefined ? { itemId: ref.itemId } : { profile: ref.profile };
    affected.push({
      harness: ref.harness,
      ...identity,
      inUse: false,
      collectionManaged: ref.itemId !== undefined || ref.link?.collectionOverrides !== undefined,
      ...(ref.collectionId ? { collectionId: ref.collectionId } : {}),
      from: {
        connectionId: ref.connectionId,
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
      ...identity,
      fromConnectionId: ref.connectionId,
      resolution,
      connectionId: target.id,
      overwriteDiverged: explicit?.overwriteDiverged ?? false,
      ignorePreference: explicit?.ignorePreference ?? false,
      allowAuthOverwrite: explicit?.allowAuthOverwrite,
    });
  }
  const referenced = new Set(refs.map((ref) => ref.connectionId));
  for (const previous of current.connections) {
    if (
      referenced.has(previous.id) ||
      draft.connections.some((connection) => connection.id === previous.id)
    ) {
      continue;
    }
    const survivors = draft.connections.filter(
      (connection) =>
        connection.providerId === previous.providerId &&
        connection.endpointKey === previous.endpointKey &&
        connection.requestModelId === previous.requestModelId,
    );
    if (survivors.length === 1) {
      absorb(survivors[0]!, previous, undefined, absorbed);
    }
  }
  // A decision without a stranded reference behind it would apply to a set the user
  // never saw previewed.
  if (unused.size) {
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
 * Only auto mappings and unreferenced copies absorb; an explicit channel change keeps its own protocols.
 */
function absorb(
  candidate: FavoriteConnection,
  previous: FavoriteConnection | undefined,
  harness: HarnessId | undefined,
  absorbed: Map<string, FavoriteConnection>,
): FavoriteConnection {
  if (!previous) {
    return candidate;
  }
  const base = absorbed.get(candidate.id) ?? candidate;
  const missingHarnessProtocol =
    !harness || pickProtocolForHarness(base, harness)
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
