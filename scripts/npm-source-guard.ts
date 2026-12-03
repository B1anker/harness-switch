// Guards the publish step against tagging a version that npm already holds from
// a different commit: the v* tag must always point at the code the published
// tarball was built from. The only durable source-commit record is the SLSA
// provenance npm attaches at publish time (https://docs.npmjs.com/generating-provenance-statements).
// Exit 0 = provenance matches this commit, safe to reuse the published version;
// exit 1 = mismatch or unusable provenance, the run must block loudly.
// This is a guard against mislabeling, not a security boundary: the DSSE
// signature is not verified here, and npm's endpoint is trusted as the record
// of what its own publish flow captured.

const PACKAGE = '@seaveyon/harness-switch';
const PROVENANCE_TYPE = 'https://slsa.dev/provenance/v1';

type AttestationsBody = {
  attestations?: Array<{
    predicateType?: unknown;
    bundle?: { dsseEnvelope?: { payload?: unknown } };
  }>;
};

type ProvenanceStatement = {
  predicate?: {
    buildDefinition?: {
      resolvedDependencies?: Array<{ digest?: { gitCommit?: unknown } }>;
    };
  };
};

// Extracts the gitCommit the SLSA provenance was built from, or null when the
// attestations carry no usable provenance. Pure so the test suite can cover the
// payload shapes npm has produced so far.
export function provenanceCommit(attestations: unknown): string | null {
  if (!Array.isArray(attestations)) {
    return null;
  }
  for (const attestation of attestations) {
    if (attestation?.predicateType !== PROVENANCE_TYPE) {
      continue;
    }
    const payload = attestation?.bundle?.dsseEnvelope?.payload;
    if (typeof payload !== 'string') {
      continue;
    }
    let statement: ProvenanceStatement;
    try {
      statement = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
    } catch {
      continue;
    }
    for (const dependency of statement.predicate?.buildDefinition?.resolvedDependencies ?? []) {
      const commit = dependency?.digest?.gitCommit;
      // GITHUB_SHA is always a full 40-hex sha1 here; anything shorter cannot be
      // compared against it.
      if (typeof commit === 'string' && /^[0-9a-f]{40}$/.test(commit)) {
        return commit;
      }
    }
  }
  return null;
}

// The registry endpoint expects the scope slash percent-encoded but keeps the
// separating @ and the version literal, e.g. @seaveyon%2fharness-switch@0.32.0.
function attestationsUrl(version: string): string {
  const name = encodeURIComponent(PACKAGE).replace(/%40/g, '@');
  return `https://registry.npmjs.org/-/npm/v1/attestations/${name}@${version}`;
}

async function main(): Promise<number> {
  const [version, expected] = process.argv.slice(2);
  if (
    !version ||
    !expected ||
    !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version) ||
    !/^[0-9a-f]{40}$/.test(expected)
  ) {
    console.error('usage: bun scripts/npm-source-guard.ts <version> <expected-40-hex-commit>');
    return 2;
  }

  let response: Response;
  try {
    response = await fetch(attestationsUrl(version));
  } catch (error) {
    console.error(
      `npm-source-guard: cannot reach the npm attestations endpoint for ${version}: ${error}`,
    );
    return 1;
  }
  if (!response.ok) {
    console.error(
      `npm-source-guard: ${version} was not found on npm, or carries no attestations (HTTP ${response.status}); its source commit cannot be confirmed`,
    );
    return 1;
  }

  const body = (await response.json()) as AttestationsBody;
  const commit = provenanceCommit(body.attestations);
  if (!commit) {
    console.error(
      `npm-source-guard: ${version} carries no usable SLSA provenance on npm; its source commit cannot be confirmed`,
    );
    return 1;
  }
  if (commit !== expected) {
    console.error(
      `npm-source-guard: npm ${version} was published from ${commit}, not this commit (${expected}); refusing to tag old code with this version — the v${version} tag belongs on ${commit}`,
    );
    return 1;
  }
  console.log(
    `npm-source-guard: npm ${version} provenance matches this commit (${commit}); reusing the published version`,
  );
  return 0;
}

if (import.meta.main) {
  process.exit(await main());
}
