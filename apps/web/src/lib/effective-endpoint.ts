import type { HarnessId } from '@seaveyon/harness-switch-shared';

const VERSIONED_PATH = /\/v\d+$/i;

/**
 * Computes the actual HTTP completion endpoint URL the target CLI/app will call for a
 * given `baseUrl` and tool configuration, catching common `/v1/v1` or missing `/v1` typos
 * while the user is still typing.
 */
export function effectiveEndpointUrl(
  harnessId: HarnessId,
  rawBaseUrl: string,
  extras: Record<string, string>,
): string | null {
  const trimmed = rawBaseUrl.trim();
  if (!trimmed) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const originAndPath = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
  const versioned = VERSIONED_PATH.test(parsed.pathname.replace(/\/+$/, ''));

  if (harnessId === 'claude') {
    // Anthropic SDK appends `/v1/messages` verbatim to ANTHROPIC_BASE_URL.
    return `${originAndPath}/v1/messages`;
  }
  if (harnessId === 'claude-desktop') {
    // ClaudeDesktopAdapter strips a trailing `/v1` before writing inferenceGatewayBaseUrl.
    return `${originAndPath.replace(/\/v1$/i, '')}/v1/messages`;
  }
  if (harnessId === 'codex') {
    // Codex appends `/responses` directly onto model_providers.<id>.base_url.
    return `${originAndPath}/responses`;
  }
  if (harnessId === 'kimi') {
    const type = extras.providerType || 'kimi';
    if (type === 'anthropic') {
      return `${originAndPath}${versioned ? '/messages' : '/v1/messages'}`;
    }
    if (type === 'openai_responses') {
      return `${originAndPath}${versioned ? '/responses' : '/v1/responses'}`;
    }
    return `${originAndPath}${versioned ? '/chat/completions' : '/v1/chat/completions'}`;
  }

  const api = extras.api || (harnessId === 'dsh' ? 'openai-responses' : 'openai-completions');
  if (api === 'anthropic-messages') {
    return `${originAndPath}${versioned ? '/messages' : '/v1/messages'}`;
  }
  if (api === 'openai-responses') {
    return `${originAndPath}${versioned ? '/responses' : '/v1/responses'}`;
  }
  return `${originAndPath}${versioned ? '/chat/completions' : '/v1/chat/completions'}`;
}
