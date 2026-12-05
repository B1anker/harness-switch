import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DshAdapter } from '../src/services/adapters/dsh';
import { EnvironmentService } from '../src/services/environment';
import { createSandbox, type Sandbox } from './support';

let sandbox: Sandbox;
beforeEach(() => {
  sandbox = createSandbox('hsw-environment');
});
afterEach(() => sandbox.dispose());

test('a default sandbox ignores inherited native config locations and restores their values', () => {
  const inherited = {
    CLAUDE_DESKTOP_3P_HOME: sandbox.root('claude-desktop'),
    CODEX_HOME: sandbox.root('codex'),
    CODEX_SQLITE_HOME: sandbox.root('codex-sqlite'),
    KIMI_CODE_HOME: sandbox.root('kimi'),
    PI_CODING_AGENT_DIR: sandbox.root('pi'),
    DSH_HOME: sandbox.root('dsh'),
    DSH_PROFILE: 'custom',
  };
  for (const [name, value] of Object.entries(inherited)) {
    sandbox.setEnv(name, value);
  }

  const isolated = createSandbox('hsw-isolated');
  try {
    const environment = new EnvironmentService();
    const expectedClaudeDesktop =
      process.platform === 'darwin'
        ? isolated.home('Library', 'Application Support', 'Claude-3p')
        : process.platform === 'win32'
          ? isolated.home('AppData', 'Local', 'Claude-3p')
          : isolated.home('.config', 'Claude-3p');
    expect(environment.harnessHomes).toEqual({
      claude: isolated.home('.claude'),
      claudeDesktop: expectedClaudeDesktop,
      codex: isolated.home('.codex'),
      codexSqlite: isolated.home('.codex'),
      kimiCode: isolated.home('.kimi-code'),
      piAgent: isolated.home('.pi', 'agent'),
      dsh: isolated.home('.dsh'),
    });
    expect(environment.dshProfile).toBe('desktop');
  } finally {
    isolated.dispose();
  }

  for (const [name, value] of Object.entries(inherited)) {
    expect(process.env[name]).toBe(value);
  }
});

describe('dsh profile', () => {
  test('is the desktop profile unless DSH_PROFILE names another', () => {
    expect(new EnvironmentService().dshProfile).toBe('desktop');

    // Surrounding whitespace from a shell assignment is not part of the name.
    sandbox.setEnv('DSH_PROFILE', ' web ');
    expect(new EnvironmentService().dshProfile).toBe('web');
  });

  test('falls back on a value that would not be a profile directory', () => {
    for (const unsafe of ['../other', 'a/b', '', '.', 'node_modules']) {
      sandbox.setEnv('DSH_PROFILE', unsafe);
      expect(new EnvironmentService().dshProfile).toBe('desktop');
    }
  });

  test('decides which profile the DSH adapter manages', () => {
    sandbox.setEnv('DSH_PROFILE', 'web');
    const web = sandbox.home('.dsh', 'profiles', 'web');
    mkdirSync(web, { recursive: true });
    writeFileSync(join(web, 'package.json'), '{"name":"dsh-profile-web"}\n');

    const adapter = new DshAdapter(new EnvironmentService());
    const settings = adapter.targets().find((target) => target.key === 'settings');
    expect(settings?.path).toBe(join(web, 'cordis.patch.yml'));
  });
});
