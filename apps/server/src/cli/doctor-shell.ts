import { createHash } from 'node:crypto';
import type {
  DoctorReport,
  DoctorResponse,
  ShellEnvironmentResponse,
  ShellNamesResponse,
} from '@seaveyon/harness-switch-shared';
import { CliError } from './args';
import type { CliClient } from './client';

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * The shell half of `doctor`: reports what this terminal exports, so the service can
 * tell whether it outranks the switched configuration.
 *
 * This process is the only one that runs in the terminal a tool is started from, so it
 * is the only one that can see the stale `ANTHROPIC_BASE_URL` or the unset `env_key`
 * variable. The service does the comparing, because it holds what the active
 * configuration wrote — and it learns only digests, never a value: what a shell exports
 * stays in that shell.
 */
export async function shellChecks(client: CliClient, harness: string): Promise<DoctorReport[]> {
  const query = harness ? `?harness=${encodeURIComponent(harness)}` : '';
  let names: string[];
  try {
    const response = (await client.get(`/api/doctor/shell${query}`)) as ShellNamesResponse;
    // One per harness, and empty for every harness that has nothing active.
    names = response.items.flatMap((item) => item.names);
  } catch (error) {
    // A service older than this CLI has no such route. The rest of the report is
    // still worth having, so only that case is let through.
    if (error instanceof CliError && error.status === 404) {
      return [];
    }
    throw error;
  }
  if (names.length === 0) {
    return [];
  }

  const shell: Record<string, string> = {};
  for (const name of names) {
    const found = ENV_NAME.test(name) ? process.env[name] : undefined;
    const value = typeof found === 'string' ? found.trim() : undefined;
    if (value && !Object.hasOwn(shell, name)) {
      shell[name] = createHash('sha256').update(value).digest('hex');
    }
  }
  // Sent even when empty: a name the shell does not export can itself be the finding.
  const checked = (await client.post('/api/doctor/shell', { shell })) as ShellEnvironmentResponse;
  return checked.items;
}

/** The report with each harness's shell findings appended to that harness's own checks. */
export function withShellChecks(report: DoctorResponse, shell: DoctorReport[]): DoctorResponse {
  return {
    ...report,
    items: report.items.map((item) => ({
      ...item,
      checks: [
        ...item.checks,
        ...(shell.find((candidate) => candidate.harness === item.harness)?.checks ?? []),
      ],
    })),
  };
}
