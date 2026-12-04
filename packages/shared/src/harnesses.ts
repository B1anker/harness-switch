export const HARNESS_IDS = ['claude', 'claude-desktop', 'codex', 'kimi', 'pi', 'dsh'] as const;

export type HarnessId = (typeof HARNESS_IDS)[number];

export const HARNESS_LABELS: Record<HarnessId, string> = {
  claude: 'Claude Code',
  'claude-desktop': 'Claude Desktop',
  codex: 'Codex',
  kimi: 'Kimi Code',
  pi: 'Pi',
  dsh: 'DeepSeek Harness',
};

export function isHarnessId(value: string): value is HarnessId {
  return (HARNESS_IDS as readonly string[]).includes(value);
}
