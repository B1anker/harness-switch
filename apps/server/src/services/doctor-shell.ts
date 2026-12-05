import { createHash } from 'node:crypto';
import type { ActivePublic, DoctorCheck, HarnessId } from '@seaveyon/harness-switch-shared';
import { DOCTOR_CODES } from '@seaveyon/harness-switch-shared';
import type { HarnessAdapter } from './adapters/types';

/**
 * The environment half of doctor: what the shell a tool is started from exports,
 * against what the active configuration wrote. Pure functions — `DoctorService` gathers
 * the state of one harness, and these decide what to make of it.
 *
 * It is the top reason a switch looks like it did nothing: a terminal that still
 * exports an old `ANTHROPIC_BASE_URL`, or a Codex `env_key` profile whose variable the
 * shell never set. Only the CLI sees that terminal, so it reports what it finds and
 * the comparison happens here, next to the values it is compared with.
 */
export type ShellState = {
  harness: HarnessId;
  adapter: HarnessAdapter;
  active: ActivePublic | null;
  /** What the active profile writes into env.sh; empty for the official route. */
  expected: Record<string, string>;
  /** Environment variables without which the active profile cannot authenticate. */
  required: string[];
};

/**
 * Every name a shell should be asked about, in a stable order. The adapter's own list
 * is only half of it: a Codex profile in `env_key` mode reads whichever variable its
 * config names, so the other half follows the active profile.
 */
export function shellNames(state: ShellState): string[] {
  return [...new Set([...state.adapter.envVarNames, ...Object.keys(state.expected)])];
}

/**
 * Findings for the digests a CLI found in its shell. With nothing active there is
 * nothing a shell could override, so that is no finding at all rather than an empty one.
 *
 * Every finding is a warning at most. The shell doctor runs in is often not the one the
 * tool is started from — a cron job, an IDE's integrated terminal — so none of this
 * claims more than "check this before blaming the switch".
 */
export function shellChecks(
  state: ShellState,
  shell: Readonly<Record<string, string>>,
): DoctorCheck[] {
  const { harness, active, expected, required } = state;
  if (!active) {
    return [];
  }
  const profile = active.name;
  const checks: DoctorCheck[] = [];
  for (const name of shellNames(state)) {
    const id = `${harness}.shellEnv.${name}`;
    if (!Object.hasOwn(shell, name)) {
      if (required.includes(name)) {
        checks.push({
          id,
          status: 'warn',
          code: DOCTOR_CODES.shellEnvMissing,
          data: { name, profile },
        });
      }
      continue;
    }
    if (!Object.hasOwn(expected, name)) {
      checks.push({ id, status: 'warn', code: DOCTOR_CODES.shellEnvUnmanaged, data: { name } });
      continue;
    }
    // One digest against another: the shell's value never reaches this process, and
    // the written one never leaves it in a finding.
    const agrees = shell[name] === digest(expected[name]);
    checks.push({
      id,
      status: agrees ? 'ok' : 'warn',
      code: agrees ? DOCTOR_CODES.shellEnvMatches : DOCTOR_CODES.shellEnvDiffers,
      data: { name, profile },
    });
  }
  return checks;
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
