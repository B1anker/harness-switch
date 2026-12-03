import { describe, expect, test } from 'bun:test';
import { provenanceCommit } from './npm-source-guard';

const COMMIT = '107c8a2c3dbc08fa3a3672283adaba7d6b9cfd7a';

function provenanceBundle(commit: string) {
  const statement = {
    predicate: {
      buildDefinition: {
        resolvedDependencies: [
          {
            uri: `git+https://github.com/B1anker/harness-switch@refs/heads/main`,
            digest: { gitCommit: commit },
          },
        ],
      },
    },
  };
  return {
    predicateType: 'https://slsa.dev/provenance/v1',
    bundle: {
      dsseEnvelope: { payload: Buffer.from(JSON.stringify(statement)).toString('base64') },
    },
  };
}

describe('provenanceCommit', () => {
  test('reads the gitCommit from a provenance attestation', () => {
    expect(provenanceCommit([provenanceBundle(COMMIT)])).toBe(COMMIT);
  });

  test('keeps looking past the npm publish attestation', () => {
    const publishOnly = {
      predicateType: 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1',
      bundle: {},
    };
    expect(provenanceCommit([publishOnly, provenanceBundle(COMMIT)])).toBe(COMMIT);
  });

  test('returns null when no attestation carries provenance', () => {
    expect(
      provenanceCommit([
        { predicateType: 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1' },
      ]),
    ).toBeNull();
    expect(provenanceCommit([])).toBeNull();
    expect(provenanceCommit(undefined)).toBeNull();
    expect(provenanceCommit('attestations')).toBeNull();
  });

  test('returns null when the provenance has no usable gitCommit', () => {
    expect(provenanceCommit([provenanceBundle('deadbeef')])).toBeNull();
    const noDigest = {
      predicateType: 'https://slsa.dev/provenance/v1',
      bundle: {
        dsseEnvelope: {
          payload: Buffer.from(
            JSON.stringify({
              predicate: { buildDefinition: { resolvedDependencies: [{ uri: 'git+https://x' }] } },
            }),
          ).toString('base64'),
        },
      },
    };
    expect(provenanceCommit([noDigest])).toBeNull();
  });

  test('returns null when the payload is not decodable', () => {
    expect(
      provenanceCommit([
        {
          predicateType: 'https://slsa.dev/provenance/v1',
          bundle: { dsseEnvelope: { payload: '!!!not base64!!!' } },
        },
      ]),
    ).toBeNull();
  });
});
