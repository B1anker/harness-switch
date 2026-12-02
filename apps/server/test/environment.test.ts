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
