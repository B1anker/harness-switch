import { createHash } from 'node:crypto';
import type { HarnessId } from '@seaveyon/harness-switch-shared';
import { z } from 'zod';
import { createDecorator, inject } from '../di';
import type { AdapterProfile } from './adapters';
import { IEnvironmentService } from './environment';
import { IFileService } from './files';

/** `active.json`: what is live per harness, materialised so env.sh can be rebuilt offline. */
export const activeEntrySchema = z.object({
  name: z.string(),
  base_url: z.string(),
  api_key: z.string(),
  model: z.string(),
  extras: z.record(z.string(), z.string()).optional(),
  official: z.boolean().optional(),
  /** Stable Harness × template binding identity; names remain display metadata only. */
  tool_model_id: z.uuid().optional(),
  /** Live model item inside the binding, so restarts preserve the selected default. */
  tool_model_item_id: z.uuid().optional(),
});

export type ActiveEntry = z.infer<typeof activeEntrySchema>;
const activeStoreSchema = z.record(z.string(), activeEntrySchema);
export type ActiveStore = z.infer<typeof activeStoreSchema>;

export interface IActivationStore {
  readonly _serviceBrand: undefined;
  read(): ActiveStore;
  get(harness: HarnessId): ActiveEntry | undefined;
  write(store: ActiveStore): void;
  commitFavorite(
    harness: HarnessId,
    profile: AdapterProfile,
    toolModelId?: string,
    toolModelItemId?: string,
  ): void;
  fingerprint(harness: HarnessId): string;
}

export const IActivationStore = createDecorator<IActivationStore>('activationStore');

/** Low-level active-pointer persistence, shared without coupling activation to model rendering. */
@inject(IEnvironmentService, IFileService)
export class ActivationStore implements IActivationStore {
  declare readonly _serviceBrand: undefined;

  constructor(
    private readonly environment: IEnvironmentService,
    private readonly files: IFileService,
  ) {}

  read(): ActiveStore {
    // Strict: a corrupt active store must not be mistaken for "nothing active",
    // or a later switch could write over it and lose the record of what is live.
    return this.files.readStore(this.environment.files.active, activeStoreSchema, {});
  }

  get(harness: HarnessId): ActiveEntry | undefined {
    return this.read()[harness];
  }

  write(store: ActiveStore): void {
    this.files.writeJson(this.environment.files.active, store);
  }

  commitFavorite(
    harness: HarnessId,
    profile: AdapterProfile,
    toolModelId?: string,
    toolModelItemId?: string,
  ): void {
    const active = this.read();
    active[harness] = {
      name: profile.name,
      base_url: profile.baseUrl,
      api_key: profile.apiKey,
      model: profile.model,
      extras: profile.extras,
      official: false,
      ...(toolModelId ? { tool_model_id: toolModelId } : {}),
      ...(toolModelItemId ? { tool_model_item_id: toolModelItemId } : {}),
    };
    this.write(active);
  }

  fingerprint(harness: HarnessId): string {
    return createHash('sha256')
      .update(JSON.stringify(this.get(harness) ?? null))
      .digest('hex');
  }
}
