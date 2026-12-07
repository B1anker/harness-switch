import { z } from 'zod';
import type { HarnessId } from './harnesses';
import type { DoctorReport } from './types';

/**
 * The shell check of `doctor`. A tool reads its configuration from the terminal it is
 * started in, and only the CLI runs in such a terminal: the daemon's own environment
 * says nothing about it. So the CLI collects what its shell exports and the service,
 * which knows what the active configuration wrote, decides whether the two agree.
 */

/** What the CLI should look for in its shell, for one harness. */
export type ShellNamesReport = {
  harness: HarnessId;
  /**
   * Empty when nothing is active, and for a harness that never reads its configuration
   * from the environment.
   */
  names: string[];
};

export type ShellNamesResponse = {
  items: ShellNamesReport[];
};

/** The findings, in the shape of the rest of a doctor report. */
export type ShellEnvironmentResponse = {
  items: DoctorReport[];
};

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * What the CLI reports about its shell: for every name it was asked about and found
 * set, the SHA-256 of the value and never the value itself. The service already holds
 * what each name should carry; it only has to learn whether the shell agrees.
 */
export const shellEnvironmentRequestSchema = z.object({
  shell: z.record(z.string().regex(ENV_NAME), z.string().regex(/^[0-9a-f]{64}$/)),
});

export type ShellEnvironmentRequest = z.infer<typeof shellEnvironmentRequestSchema>;
