import { z } from 'zod';
import type { HarnessId } from './harnesses';

export type RunnableHarnessId = Extract<HarnessId, 'claude' | 'codex' | 'kimi' | 'pi'>;

/** Replaced by the local CLI after it creates or selects the launch directory. */
export const RUN_DIRECTORY_TOKEN = '__HSW_RUN_DIRECTORY__';

export type RunPlanFile = {
  /** Path beneath RunPlan.directory. Never an absolute native-config path. */
  relativePath: string;
  /** May contain credentials; never print or log it. */
  content: string;
};

export type RunPlanLink = {
  relativePath: string;
  target: string;
  kind: 'file' | 'directory';
  /** Create a missing shared directory before linking it. */
  ensureTarget?: boolean;
};

/**
 * Everything the terminal needs to launch a child without changing live native config.
 * This is a credentialed local-CLI response, not a public profile projection.
 */
export type RunPlan = {
  harness: RunnableHarnessId;
  profile: string;
  directory: string;
  /** Shared-session homes persist; one-shot config homes are removed, native logs remain. */
  persistent: boolean;
  command: string;
  args: string[];
  /** May contain credentials for native env-key authentication. */
  env: Record<string, string>;
  /** Inherited variables that must not leak into the selected profile's child process. */
  unsetEnv: string[];
  files: RunPlanFile[];
  links: RunPlanLink[];
};

const launchFileName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);

/** Runtime boundary for the credentialed plan returned to the local CLI. */
export const runPlanSchema: z.ZodType<RunPlan> = z.object({
  harness: z.enum(['claude', 'codex', 'kimi', 'pi']),
  profile: z.string().min(1),
  directory: z.string().min(1),
  persistent: z.boolean(),
  command: z.enum(['claude', 'codex', 'kimi', 'pi']),
  args: z.array(z.string()),
  env: z.record(z.string(), z.string()),
  unsetEnv: z.array(z.string()).default([]),
  files: z.array(z.object({ relativePath: launchFileName, content: z.string() })),
  links: z.array(
    z.object({
      relativePath: launchFileName,
      target: z.string().min(1),
      kind: z.enum(['file', 'directory']),
      ensureTarget: z.boolean().optional(),
    }),
  ),
});
