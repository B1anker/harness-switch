import type { HarnessId } from '@seaveyon/harness-switch-shared';
import { shellEnvironmentRequestSchema } from '@seaveyon/harness-switch-shared';
import { Hono } from 'hono';
import type { InstantiationService } from '../../di';
import { IDoctorService } from '../../services/doctor';
import { readJsonBody } from '../validate';

export function createDoctorRoutes(services: InstantiationService): Hono {
  const app = new Hono();
  const doctor = services.get(IDoctorService);

  app.get('/', async (c) => {
    const probe = c.req.query('probe') === '1';
    // `completion` implies `probe`; the service applies that rule, so both flags travel
    // as the caller sent them.
    const completion = c.req.query('completion') === '1';
    return c.json(await doctor.run({ probe, completion, harness: harnessFilter(c) }));
  });

  app.get('/shell', (c) => c.json({ items: doctor.shellNames(harnessFilter(c)) }));

  /**
   * The CLI sees the shell a tool is started from; the daemon does not. It sends a
   * digest of each name it was asked about and found set — the schema leaves it no way
   * to send the value — and gets the findings back in the shape of the rest of a report.
   */
  app.post('/shell', async (c) => {
    const body = await readJsonBody(c, shellEnvironmentRequestSchema);
    return c.json({ items: doctor.shellEnvironment(body.shell, harnessFilter(c)) });
  });

  return app;
}

function harnessFilter(c: {
  req: { query: (name: string) => string | undefined };
}): HarnessId | undefined {
  const harness = c.req.query('harness');
  return harness && harness.length > 0 ? (harness as HarnessId) : undefined;
}
