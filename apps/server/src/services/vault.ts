import type {
  CreateProviderRequest,
  ProviderEndpoint,
  ProviderEndpointRequest,
  ProviderPublic,
  UpdateProviderRequest,
} from '@seaveyon/harness-switch-shared';
import { ERROR_CODES } from '@seaveyon/harness-switch-shared';
import { z } from 'zod';
import { HttpError } from '../common/errors';
import { createDecorator, inject } from '../di';
import { encryptedValueSchema, ICryptoService } from './crypto';
import { IEnvironmentService } from './environment';
import { IFileService } from './files';
import { type ProfileStore, profileStoreSchema } from './profiles';

const providerEndpointSchema = z.object({
  key: z.string(),
  label: z.string(),
  baseUrl: z.string(),
});

export const vaultEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
  api_key: encryptedValueSchema,
  notes: z.string().optional(),
  endpoints: z.array(providerEndpointSchema),
  created_at: z.string(),
  updated_at: z.string(),
  /** Internal provenance used to update a previous cross-user sync without duplicating it. */
  synced_from: z.object({ username: z.string(), provider_id: z.string() }).optional(),
});

export type VaultEntry = z.infer<typeof vaultEntrySchema>;

export type { ProviderEndpoint } from '@seaveyon/harness-switch-shared';

export const vaultStoreSchema = z.object({
  version: z.literal(1),
  entries: z.record(z.string(), vaultEntrySchema),
});

export type VaultStore = z.infer<typeof vaultStoreSchema>;

export type VaultReference = {
  harness: string;
  name: string;
};

export type VaultUpdateResult = {
  provider: ProviderPublic;
  /** Every profile that references this entry, so callers can re-apply the active ones. */
  affected: VaultReference[];
};

export interface IVaultService {
  readonly _serviceBrand: undefined;
  list(): ProviderPublic[];
  get(id: string): ProviderPublic;
  create(input: CreateProviderRequest): ProviderPublic;
  update(id: string, input: UpdateProviderRequest): VaultUpdateResult;
  remove(id: string): void;
  /** Resolves the current plaintext credential. Used by the activation path. */
  decrypt(id: string): string;
  /** Current values to scrub from native previews, including retained providers. */
  credentialsForRedaction(): string[];
  /** Profiles referencing this entry; used for the delete guard and rotation sweep. */
  references(id: string): VaultReference[];
}

export const IVaultService = createDecorator<IVaultService>('vaultService');

const STORE_VERSION = 1 as const;

@inject(IEnvironmentService, IFileService, ICryptoService)
export class VaultService implements IVaultService {
  declare readonly _serviceBrand: undefined;

  constructor(
    private readonly environment: IEnvironmentService,
    private readonly files: IFileService,
    private readonly crypto: ICryptoService,
  ) {}

  list(): ProviderPublic[] {
    return Object.values(this.read().entries).map((entry) => this.toPublic(entry));
  }

  get(id: string): ProviderPublic {
    return this.toPublic(this.require(id));
  }

  create(input: CreateProviderRequest): ProviderPublic {
    const name = String(input.name ?? '').trim();
    if (!name) {
      throw new HttpError(400, 'name is required', { code: ERROR_CODES.providerNameRequired });
    }
    const apiKey = String(input.apiKey ?? '');
    if (!apiKey) {
      throw new HttpError(400, 'apiKey is required', { code: ERROR_CODES.providerApiKeyRequired });
    }
    const endpoints = this.validateEndpoints(input.endpoints);
    const id = this.nextId(name);
    const now = new Date().toISOString();
    const store = this.read();
    store.entries[id] = {
      id,
      name,
      api_key: this.crypto.encrypt(apiKey),
      notes: input.notes?.trim() || undefined,
      endpoints,
      created_at: now,
      updated_at: now,
    };
    this.write(store);
    return this.toPublic(store.entries[id]!);
  }

  update(id: string, input: UpdateProviderRequest): VaultUpdateResult {
    const store = this.read();
    const entry = store.entries[id];
    if (!entry) {
      throw new HttpError(404, 'provider not found', { code: ERROR_CODES.providerNotFound });
    }
    if (input.name !== undefined) {
      const name = String(input.name).trim();
      if (!name) {
        throw new HttpError(400, 'name is required', { code: ERROR_CODES.providerNameRequired });
      }
      entry.name = name;
    }
    if (input.apiKey !== undefined) {
      // An explicit empty apiKey means "keep the current credential" (rotation is
      // triggered by a non-empty value); leaving the field absent also keeps it.
      const apiKey = String(input.apiKey).trim();
      if (apiKey) {
        entry.api_key = this.crypto.encrypt(apiKey);
      }
    }
    if (input.notes !== undefined) {
      entry.notes = input.notes.trim() || undefined;
    }
    if (input.endpoints !== undefined) {
      entry.endpoints = this.validateEndpoints(input.endpoints);
    }
    entry.updated_at = new Date().toISOString();
    this.write(store);

    const affected = this.references(id);
    return { provider: this.toPublic(entry), affected };
  }

  remove(id: string): void {
    const store = this.read();
    if (!store.entries[id]) {
      throw new HttpError(404, 'provider not found', { code: ERROR_CODES.providerNotFound });
    }
    const references = this.references(id);
    if (references.length > 0) {
      throw new HttpError(
        409,
        `Provider 正被 ${references.length} 个配置引用，请先移除这些引用再删除`,
        { code: ERROR_CODES.providerInUse, params: { count: references.length } },
      );
    }
    delete store.entries[id];
    this.write(store);
  }

  decrypt(id: string): string {
    const entry = this.require(id);
    const plain = this.crypto.decrypt(entry.api_key);
    if (!plain) {
      throw new HttpError(500, `provider ${id} 的凭据无法解密`, {
        code: ERROR_CODES.providerCredentialUnreadable,
        params: { id },
      });
    }
    return plain;
  }

  credentialsForRedaction(): string[] {
    return Object.values(this.read().entries)
      .map((entry) => this.crypto.decrypt(entry.api_key))
      .filter(Boolean);
  }

  references(id: string): VaultReference[] {
    const store = this.readProfileStore();
    const found: VaultReference[] = [];
    for (const [harness, profiles] of Object.entries(store)) {
      for (const [name, profile] of Object.entries(profiles)) {
        if (profile.provider_id === id) {
          found.push({ harness, name });
        }
      }
    }
    return found;
  }

  /** Resolves the vault entry by id, throwing a 404 when it is missing. */
  private require(id: string): VaultEntry {
    const entry = this.read().entries[id];
    if (!entry) {
      throw new HttpError(404, 'provider not found', { code: ERROR_CODES.providerNotFound });
    }
    return entry;
  }

  private read(): VaultStore {
    // Strict: a corrupt vault must never be mistaken for an empty one, or a later
    // write would overwrite the user's encrypted credentials.
    return this.files.readStore(this.environment.files.vault, vaultStoreSchema, {
      version: STORE_VERSION,
      entries: {},
    });
  }

  private readProfileStore(): ProfileStore {
    return this.files.readStore(this.environment.files.profiles, profileStoreSchema, {});
  }

  private write(store: VaultStore): void {
    this.files.writeJson(this.environment.files.vault, store);
  }

  private toPublic(entry: VaultEntry): ProviderPublic {
    return {
      id: entry.id,
      name: entry.name,
      notes: entry.notes,
      endpoints: entry.endpoints,
      apiKeyConfigured: true,
      updatedAt: entry.updated_at,
    };
  }

  /**
   * Also reached from the CLI, which does not pass through the HTTP schema, so the
   * checks stay here rather than moving wholesale into the request validator.
   */
  private validateEndpoints(endpoints: ProviderEndpointRequest[] | undefined): ProviderEndpoint[] {
    if (endpoints === undefined) {
      return [];
    }
    if (!Array.isArray(endpoints)) {
      throw new HttpError(400, 'endpoints must be an array', {
        code: ERROR_CODES.providerEndpointsInvalid,
      });
    }
    const seen = new Set<string>();
    return endpoints.map((endpoint) => {
      const key = String(endpoint?.key ?? '').trim();
      if (!key) {
        throw new HttpError(400, 'endpoint key is required', {
          code: ERROR_CODES.providerEndpointKeyRequired,
        });
      }
      if (key.includes('/') || key.includes('\\') || key.length > 60) {
        throw new HttpError(400, 'endpoint key contains invalid characters', {
          code: ERROR_CODES.providerEndpointKeyInvalid,
        });
      }
      if (seen.has(key)) {
        throw new HttpError(400, `duplicate endpoint ${key}`, {
          code: ERROR_CODES.providerEndpointKeyDuplicate,
          params: { key },
        });
      }
      seen.add(key);
      const baseUrl = String(endpoint.baseUrl ?? '').trim();
      if (!baseUrl) {
        throw new HttpError(400, `endpoint ${key} requires a baseUrl`, {
          code: ERROR_CODES.providerEndpointUrlRequired,
          params: { key },
        });
      }
      return { key, label: endpoint.label?.trim() || key, baseUrl };
    });
  }

  private nextId(name: string): string {
    const base = name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);
    const slug = base || `provider-${Date.now().toString(36)}`;
    const store = this.read();
    let candidate = slug;
    let suffix = 1;
    while (store.entries[candidate]) {
      candidate = `${slug}-${suffix}`;
      suffix += 1;
    }
    return candidate;
  }
}
