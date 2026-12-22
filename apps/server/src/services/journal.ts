import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import {
  ERROR_CODES,
  FALLBACK_LANGUAGE,
  type HarnessId,
  harnessIdSchema,
  type MessageParams,
  OPERATION_NOTE_CODES,
  type OperationFile,
  type OperationKind,
  type OperationMetadataKey,
  type OperationNoteCode,
  type OperationReceipt,
  type OperationState,
} from '@seaveyon/harness-switch-shared';
import { z } from 'zod';
import { HttpError } from '../common/errors';
import { localizeMessage } from '../common/localize';
import { createDecorator, inject } from '../di';
import { IBackupService } from './backup';
import { IEnvironmentService } from './environment';
import { IFileService } from './files';
import { ILogService } from './log';
import { IUserService } from './users';

const RECEIPT = 'receipt.json';
const METADATA_PREFIX = 'meta-';

const METADATA_KEYS = [
  'profiles',
  'active',
  'vault',
  'favorites',
  'toolModels',
] as const satisfies readonly OperationMetadataKey[];

const OPERATION_KINDS = [
  'favorite-capture',
  'favorite-apply',
  'activate',
  'activate-official',
  'revoke',
  'reapply',
  'import',
  'sync',
] as const satisfies readonly OperationKind[];

const OPERATION_STATES = [
  'prepared',
  'applying',
  'metadata-committed',
  'committed',
  'rolled-back',
  'degraded',
] as const satisfies readonly OperationState[];

/**
 * A receipt as it sits on disk.
 *
 * These are written mid-transaction and survive crashes, so a torn or hand-edited one
 * is expected. Anything the recovery pass needs to reason about — the state machine,
 * the files to restore — must be right or the receipt is skipped entirely; the purely
 * descriptive fields fall back instead, so one bad timestamp cannot hide an operation
 * that still has a rollback owing.
 */
const receiptSchema = z.object({
  metadataGuardVersion: z.literal(1).optional(),
  favoriteResult: z
    .object({
      status: z.enum(['applied', 'unchanged', 'failed', 'skipped']),
      code: z.string().optional(),
    })
    .optional(),
  favoriteRequest: z
    .object({
      version: z.literal(1),
      requestId: z.uuid(),
      planId: z.uuid(),
      item: z.number().int().min(0).max(500),
      approvalHash: z.string().length(64),
      targets: z
        .array(z.object({ harness: harnessIdSchema, profile: z.string().max(120) }))
        .max(500)
        .optional(),
    })
    .optional(),
  state: z.enum(OPERATION_STATES),
  kind: z.enum(OPERATION_KINDS),
  harness: harnessIdSchema,
  profile: z.string(),
  user: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().optional().catch(undefined),
  backupId: z.string().nullable().catch(null),
  files: z.array(
    z.object({
      key: z.string(),
      path: z.string(),
      existed: z.boolean().catch(false),
    }),
  ),
  metadata: z.array(z.enum(METADATA_KEYS)),
  undoable: z.boolean().catch(false),
  note: z.string().optional().catch(undefined),
  noteCode: z.string().optional().catch(undefined),
  noteData: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
    .optional()
    .catch(undefined),
});

/** What an operation intends to change, declared before any of it happens. */
export type JournalPlan = {
  favoriteResult?: OperationReceipt['favoriteResult'];
  favoriteRequest?: OperationReceipt['favoriteRequest'];
  kind: OperationKind;
  harness: HarnessId;
  profile: string;
  backupId: string | null;
  files: OperationFile[];
  /** Store files the operation also rewrites, so an undo puts them back together. */
  metadata: OperationMetadataKey[];
};

/** Drives one record through the state machine; every call persists immediately. */
export type OperationHandle = {
  readonly id: string;
  applying(): void;
  metadataCommitted(): void;
  committed(): void;
  /** The in-process rollback already put everything back. */
  rolledBack(code?: string): void;
  /** Something could not be put back and needs a human. */
  degraded(noteCode: OperationNoteCode, noteData?: MessageParams): void;
};

export interface IJournalService {
  setFavoriteResult(id: string, result: NonNullable<OperationReceipt['favoriteResult']>): void;
  readonly _serviceBrand: undefined;
  begin(plan: JournalPlan): OperationHandle;
  list(): OperationReceipt[];
  detail(id: string): OperationReceipt;
  /** Puts the live files and the store back to how they were before the operation. */
  undo(id: string): OperationReceipt;
  /**
   * Finishes whatever a crash left open, for every account this service may manage.
   * Never throws: a service that cannot recover still has to start.
   */
  recoverAll(): void;
}

export const IJournalService = createDecorator<IJournalService>('journalService');

/**
 * A durable record of each operation, so a power cut or SIGKILL in the middle of one
 * does not leave the native files, the store and the active pointer describing three
 * different states. The in-process rollback in LiveWriteService handles a thrown error;
 * this handles the process never getting to run that catch block.
 *
 * Records live in the selected user's own data directory alongside their backups, so on
 * a root-run service the managed account can rewrite them. Nothing read back is used as
 * a destination: metadata is referenced by a fixed key, never by path, and the live
 * files are put back through the backup service, which re-derives its own paths.
 */
@inject(IEnvironmentService, IFileService, IBackupService, IUserService, ILogService)
export class JournalService implements IJournalService {
  declare readonly _serviceBrand: undefined;

  constructor(
    private readonly environment: IEnvironmentService,
    private readonly files: IFileService,
    private readonly backups: IBackupService,
    private readonly users: IUserService,
    private readonly log: ILogService,
  ) {}

  begin(plan: JournalPlan): OperationHandle {
    const id = this.nextId(plan);
    const dir = join(this.environment.journalDir, id);
    this.files.ensureDir(dir);

    // Snapshotted before the operation runs, which is the only moment the previous
    // store content is still available.
    for (const key of plan.metadata) {
      const content = this.files.readOptional(this.environment.files[key]);
      this.files.writeSecure(
        join(dir, `${METADATA_PREFIX}${key}`),
        content === undefined ? '' : content,
      );
      if (content === undefined) {
        this.files.writeSecure(join(dir, `${METADATA_PREFIX}${key}.absent`), '');
      }
    }

    const receipt: OperationReceipt = {
      metadataGuardVersion: plan.metadata.length ? 1 : undefined,
      favoriteResult: plan.favoriteResult,
      favoriteRequest: plan.favoriteRequest,
      id,
      state: 'prepared',
      kind: plan.kind,
      harness: plan.harness,
      profile: plan.profile,
      user: this.environment.currentUser.username,
      startedAt: new Date().toISOString(),
      backupId: plan.backupId,
      files: plan.files,
      metadata: plan.metadata,
      undoable: true,
    };
    this.write(dir, receipt);
    this.rotate(id);

    const advance = (
      state: OperationState,
      noteCode?: OperationNoteCode,
      noteData?: MessageParams,
    ): void => {
      const finished = state !== 'applying';
      this.write(dir, {
        ...receipt,
        state,
        ...(noteCode
          ? {
              noteCode,
              ...(noteData ? { noteData } : {}),
              note: localizeMessage(FALLBACK_LANGUAGE, noteCode, noteData),
            }
          : {}),
        undoable: state !== 'rolled-back',
        ...(finished ? { finishedAt: new Date().toISOString() } : {}),
      });
    };

    return {
      id,
      applying: () => advance('applying'),
      metadataCommitted: () => {
        if (receipt.metadataGuardVersion === 1) {
          this.files.writeJson(
            join(dir, 'metadata-after.json'),
            Object.fromEntries(plan.metadata.map((key) => [key, this.metadataFingerprint(key)])),
          );
        }
        advance('metadata-committed');
      },
      committed: () => advance('committed'),
      rolledBack: (code) => {
        if (receipt.favoriteRequest) {
          receipt.favoriteResult = { status: 'failed', code };
        }
        advance('rolled-back');
      },
      degraded: (noteCode: OperationNoteCode, noteData?: MessageParams) =>
        advance('degraded', noteCode, noteData),
    };
  }

  private metadataFingerprint(key: OperationMetadataKey): string {
    return createHash('sha256')
      .update(JSON.stringify(this.files.readOptional(this.environment.files[key]) ?? null))
      .digest('hex');
  }

  setFavoriteResult(id: string, result: NonNullable<OperationReceipt['favoriteResult']>): void {
    const { dir, receipt } = this.require(id);
    if (receipt.favoriteRequest) {
      this.write(dir, { ...receipt, favoriteResult: result });
    }
  }

  list(): OperationReceipt[] {
    return this.load()
      .map(({ receipt }) => this.withUndoable(receipt))
      .toSorted((left, right) => right.id.localeCompare(left.id));
  }

  detail(id: string): OperationReceipt {
    return this.withUndoable(this.require(id).receipt);
  }

  undo(id: string): OperationReceipt {
    const { dir, receipt } = this.require(id);
    if (receipt.state === 'rolled-back') {
      throw new HttpError(409, ERROR_CODES.operationAlreadyUndone, {
        code: ERROR_CODES.operationAlreadyUndone,
      });
    }
    if (receipt.state === 'applying' || receipt.state === 'prepared') {
      throw new HttpError(409, ERROR_CODES.operationIncomplete, {
        code: ERROR_CODES.operationIncomplete,
      });
    }
    if (receipt.metadataGuardVersion === 1) {
      const after = z
        .partialRecord(z.enum(METADATA_KEYS), z.string())
        .safeParse(this.files.readJson(join(dir, 'metadata-after.json'), null));
      if (
        !after.success ||
        receipt.metadata.some((key) => after.data[key] !== this.metadataFingerprint(key))
      ) {
        throw new HttpError(409, ERROR_CODES.favoriteUndoConflict, {
          code: ERROR_CODES.favoriteUndoConflict,
        });
      }
    }
    this.revert(dir, receipt);
    const reverted: OperationReceipt = {
      ...receipt,
      state: 'rolled-back',
      undoable: false,
      finishedAt: new Date().toISOString(),
      noteCode: OPERATION_NOTE_CODES.undoneByUser,
      note: localizeMessage(FALLBACK_LANGUAGE, OPERATION_NOTE_CODES.undoneByUser),
    };
    this.write(dir, reverted);
    return reverted;
  }

  recoverAll(): void {
    const accounts = this.manageableUsers();
    for (const user of accounts) {
      try {
        this.environment.runAsUser(user, () => this.recoverCurrentUser());
      } catch (error) {
        this.log.error(`journal recovery failed for ${user.username}`, error);
      }
    }
  }

  /**
   * `prepared` and `applying` may be half applied, so they get rolled back.
   * `metadata-committed` already changed everything it meant to; only the final marker
   * is missing, so it rolls forward rather than undoing a successful switch.
   */
  private recoverCurrentUser(): void {
    for (const { dir, receipt } of this.load(true)) {
      if (receipt.state === 'metadata-committed') {
        this.write(dir, { ...receipt, state: 'committed', finishedAt: new Date().toISOString() });
        this.log.warn(`operation ${receipt.id} was already applied; marked committed`);
        continue;
      }
      if (receipt.state !== 'prepared' && receipt.state !== 'applying') {
        continue;
      }
      try {
        this.revert(dir, receipt);
        this.write(dir, {
          ...receipt,
          state: 'rolled-back',
          undoable: false,
          finishedAt: new Date().toISOString(),
          noteCode: OPERATION_NOTE_CODES.recoveredRollback,
          note: localizeMessage(FALLBACK_LANGUAGE, OPERATION_NOTE_CODES.recoveredRollback),
        });
        this.log.warn(`rolled back unfinished operation ${receipt.id}`);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        this.write(dir, {
          ...receipt,
          state: 'degraded',
          finishedAt: new Date().toISOString(),
          noteCode: OPERATION_NOTE_CODES.recoveredRollbackFailed,
          noteData: { reason },
          note: localizeMessage(FALLBACK_LANGUAGE, OPERATION_NOTE_CODES.recoveredRollbackFailed, {
            reason,
          }),
        });
        this.log.error(`could not roll back operation ${receipt.id}`, error);
      }
    }
  }

  /** Restores the native files from the backup, then the store files from the record. */
  private revert(dir: string, receipt: OperationReceipt): void {
    if (receipt.backupId) {
      if (!this.backups.exists(receipt.backupId)) {
        throw new HttpError(409, ERROR_CODES.operationBackupMissing, {
          code: ERROR_CODES.operationBackupMissing,
          params: { id: receipt.id, backupId: receipt.backupId },
        });
      }
      this.backups.restore(receipt.backupId);
    }
    for (const key of receipt.metadata) {
      if (!METADATA_KEYS.includes(key)) {
        throw new HttpError(400, ERROR_CODES.operationStorageUnknown, {
          code: ERROR_CODES.operationStorageUnknown,
          params: { key },
        });
      }
      // The destination comes from the environment, never from the record.
      const destination = this.environment.files[key];
      if (this.files.exists(join(dir, `${METADATA_PREFIX}${key}.absent`))) {
        this.files.remove(destination);
        continue;
      }
      const snapshot = this.files.readRegularOptional(join(dir, `${METADATA_PREFIX}${key}`));
      if (snapshot === undefined) {
        throw new HttpError(500, ERROR_CODES.operationSnapshotMissing, {
          code: ERROR_CODES.operationSnapshotMissing,
          params: { id: receipt.id, key },
        });
      }
      this.files.writeSecure(destination, snapshot);
    }
  }

  private withUndoable(receipt: OperationReceipt): OperationReceipt {
    if (!receipt.undoable) {
      return receipt;
    }
    const undoable =
      receipt.state !== 'rolled-back' &&
      (!receipt.backupId || this.backups.exists(receipt.backupId));
    return undoable === receipt.undoable ? receipt : { ...receipt, undoable };
  }

  private manageableUsers(): Array<{
    username: string;
    uid: number;
    gid: number;
    homeDir: string;
  }> {
    try {
      return this.users.list();
    } catch (error) {
      this.log.error('could not enumerate users for journal recovery', error);
      return [this.environment.defaultUser];
    }
  }

  private require(id: string): { dir: string; receipt: OperationReceipt } {
    if (id !== basename(id) || id === '.' || id === '..' || id.includes('\\')) {
      throw new HttpError(400, 'invalid operation id', { code: ERROR_CODES.operationInvalidId });
    }
    const dir = join(this.environment.journalDir, id);
    const receipt = this.parse(id, this.files.readJson<unknown>(join(dir, RECEIPT), null));
    if (!receipt) {
      throw new HttpError(404, 'operation not found', { code: ERROR_CODES.operationNotFound });
    }
    return { dir, receipt };
  }

  private load(unfinishedOnly = false): Array<{ dir: string; receipt: OperationReceipt }> {
    const found: Array<{ dir: string; receipt: OperationReceipt }> = [];
    for (const id of this.files.listDirectories(this.environment.journalDir)) {
      const dir = join(this.environment.journalDir, id);
      const receipt = this.parse(id, this.files.readJson<unknown>(join(dir, RECEIPT), null));
      if (!receipt) {
        this.log.error(`ignoring unreadable operation record in ${id}`);
        continue;
      }
      if (unfinishedOnly && isFinished(receipt.state)) {
        continue;
      }
      found.push({ dir, receipt });
    }
    return found;
  }

  private write(dir: string, receipt: OperationReceipt): void {
    this.files.writeJson(join(dir, RECEIPT), receipt);
  }

  /** The directory name is the id; the recorded one is only advisory. */
  private parse(id: string, value: unknown): OperationReceipt | null {
    const parsed = receiptSchema.safeParse(value);
    return parsed.success ? { id, ...parsed.data } : null;
  }

  private nextId(plan: JournalPlan): string {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const slug = `${plan.kind}-${plan.harness}`.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 60);
    const base = `${stamp}-${slug}`;
    let candidate = base;
    let suffix = 1;
    while (this.files.exists(join(this.environment.journalDir, candidate))) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    return candidate;
  }

  /** `keep` protects the record being written from being rotated away by its own write. */
  private rotate(keep: string): void {
    const names = this.files.listDirectories(this.environment.journalDir).toSorted();
    let excess = names.length - this.environment.journalRetainCount;
    for (const name of names) {
      if (excess <= 0) {
        break;
      }
      if (name === keep) {
        continue;
      }
      this.files.remove(join(this.environment.journalDir, name));
      excess -= 1;
    }
  }
}

function isFinished(state: OperationState): boolean {
  return state === 'committed' || state === 'rolled-back' || state === 'degraded';
}
