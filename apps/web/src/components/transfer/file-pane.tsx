import type { TransferEnvelope, TransferPreview } from '@seaveyon/harness-switch-shared';
import { Download, FileLock2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import {
  buildImportNotice,
  ImportReview,
  RepairBrokenLinksPrompt,
} from '@/components/import-review';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SegmentedControl } from '@/components/ui/tabs';
import { api, transferPath } from '@/lib/api';
import { useTranslation } from '@/lib/i18n';
import { errorLine, lineText, type MessageLine } from '@/lib/messages';
import { useTransferImport } from '@/lib/use-transfer-import';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/stores/app-store';

const MIN_PASSPHRASE = 8;

/** Both directions of the portable encrypted package. */
type Direction = 'export' | 'import';

/**
 * The `.hsw-backup` source: an AES-256-GCM package encrypted with a passphrase the
 * receiving machine has to know, so it never depends on either machine's local key.
 */
export function FilePane({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const loadHarnesses = useAppStore((state) => state.loadHarnesses);
  const setNotice = useAppStore((state) => state.setNotice);
  const fileInput = useRef<HTMLInputElement>(null);

  const [direction, setDirection] = useState<Direction>('import');
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [exportConfirmation, setExportConfirmation] = useState('');
  const [exporting, setExporting] = useState(false);
  const [legacy, setLegacy] = useState(false);
  const [exportError, setExportError] = useState<MessageLine | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const [envelope, setEnvelope] = useState<TransferEnvelope | null>(null);
  const [fileName, setFileName] = useState('');
  const [importPassphrase, setImportPassphrase] = useState('');
  const [fileError, setFileError] = useState<MessageLine | null>(null);

  const transfer = useTransferImport({
    fetchPreview: (options) =>
      api<TransferPreview>(transferPath.preview, {
        method: 'POST',
        body: JSON.stringify({
          envelope,
          passphrase: importPassphrase,
          conflictPolicy: options.conflictPolicy,
          restoreActive: options.restoreActive,
          ...(options.dropBrokenReferences ? { dropBrokenReferences: true } : {}),
        }),
      }),
    runImport: (options) =>
      api(transferPath.import, {
        method: 'POST',
        body: JSON.stringify({
          envelope,
          passphrase: importPassphrase,
          conflictPolicy: options.conflictPolicy,
          restoreActive: options.restoreActive,
          migrateCodexLoginCache: true,
          ...(options.dropBrokenReferences ? { dropBrokenReferences: true } : {}),
        }),
      }),
    onImported: async (result) => {
      await loadHarnesses();
      setNotice(buildImportNotice(t, result));
      onDone();
    },
  });

  async function exportAll() {
    setExporting(true);
    setExportError(null);
    setMessage(null);
    try {
      const result = await api<TransferEnvelope>(transferPath.export, {
        method: 'POST',
        body: JSON.stringify({
          passphrase: exportPassphrase,
          includeCodexLoginCache: true,
          ...(legacy ? { legacy: true } : {}),
        }),
      });
      downloadEnvelope(result);
      setMessage(t('transfer.exported'));
    } catch (caught) {
      setExportError(errorLine(caught));
    } finally {
      setExporting(false);
    }
  }

  async function readFile(file: File | undefined) {
    transfer.reset();
    setFileError(null);
    setMessage(null);
    if (!file) {
      setEnvelope(null);
      setFileName('');
      return;
    }
    try {
      const parsed = JSON.parse(await file.text()) as TransferEnvelope;
      if (parsed.format !== 'harness-switch-encrypted-export' || parsed.version !== 1) {
        setFileError({ key: 'transfer.notAnExport' });
        setEnvelope(null);
        setFileName('');
        return;
      }
      setEnvelope(parsed);
      setFileName(file.name);
    } catch (caught) {
      setEnvelope(null);
      setFileName('');
      setFileError(errorLine(caught));
    }
  }

  const canExport =
    exportPassphrase.length >= MIN_PASSPHRASE &&
    exportPassphrase === exportConfirmation &&
    !exporting;
  const canPreview =
    envelope !== null && importPassphrase.length >= MIN_PASSPHRASE && transfer.pending === null;
  const error = direction === 'export' ? exportError : (fileError ?? transfer.error);

  return (
    <div className="space-y-5">
      <SegmentedControl
        options={['import', 'export'] as const}
        value={direction}
        onChange={setDirection}
        buttonClassName="py-1.5 text-[13px]"
      >
        {(value) => (
          <>
            {value === 'import' ? (
              <Upload className="size-3.5" />
            ) : (
              <Download className="size-3.5" />
            )}
            {value === 'import' ? t('transfer.importTitle') : t('transfer.exportTitle')}
          </>
        )}
      </SegmentedControl>

      {direction === 'export' ? (
        <div className="space-y-4">
          <p className="text-sm leading-relaxed text-muted-foreground">
            {t('transfer.exportIntro')}
          </p>
          <p className="text-sm text-muted-foreground">{t('favorites.exportVersion')}</p>
          <div className="flex items-center gap-2">
            <Checkbox
              id="legacy-export"
              checked={legacy}
              onCheckedChange={(value) => setLegacy(value === true)}
            />
            <Label htmlFor="legacy-export">{t('favorites.legacyExport')}</Label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="export-passphrase">{t('transfer.passphrase')}</Label>
              <Input
                id="export-passphrase"
                type="password"
                autoComplete="new-password"
                value={exportPassphrase}
                onChange={(event) => setExportPassphrase(event.target.value)}
                placeholder={t('transfer.passphrasePlaceholder', { min: MIN_PASSPHRASE })}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="export-passphrase-confirm">{t('transfer.passphraseConfirm')}</Label>
              <Input
                id="export-passphrase-confirm"
                type="password"
                autoComplete="new-password"
                value={exportConfirmation}
                onChange={(event) => setExportConfirmation(event.target.value)}
                placeholder={t('transfer.passphraseConfirmPlaceholder')}
              />
            </div>
          </div>
          {exportConfirmation && exportPassphrase !== exportConfirmation ? (
            <p className="text-xs text-destructive">{t('transfer.passphraseMismatch')}</p>
          ) : null}
          <Button type="button" onClick={() => void exportAll()} disabled={!canExport}>
            <Download />
            {exporting ? t('transfer.encrypting') : t('transfer.download')}
          </Button>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm leading-relaxed text-muted-foreground">
            {t('transfer.importIntro')}
          </p>

          <input
            ref={fileInput}
            type="file"
            accept=".hsw-backup,application/json"
            className="sr-only"
            onChange={(event) => void readFile(event.target.files?.[0])}
          />
          <button
            type="button"
            className={cn(
              'group flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-7 text-center transition-colors',
              fileName
                ? 'border-emerald-500/40 bg-emerald-500/[0.04]'
                : 'border-input bg-muted/25 hover:border-primary/45 hover:bg-muted/45',
            )}
            onClick={() => fileInput.current?.click()}
          >
            <span
              className={cn(
                'flex size-10 items-center justify-center rounded-lg border bg-card shadow-xs transition-colors',
                fileName
                  ? 'border-emerald-500/30 text-emerald-600 dark:text-emerald-400'
                  : 'text-primary group-hover:border-primary/35',
              )}
            >
              <FileLock2 className="size-4" />
            </span>
            <span className="min-w-0 max-w-full">
              <span className="block truncate text-sm font-medium text-foreground">
                {fileName || t('transfer.pickFile')}
              </span>
              <span className="mt-0.5 block text-xs text-muted-foreground">
                {t('transfer.pickFileHint')}
              </span>
            </span>
          </button>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex-1 space-y-2">
              <Label htmlFor="import-passphrase">{t('transfer.passphrase')}</Label>
              <Input
                id="import-passphrase"
                type="password"
                value={importPassphrase}
                onChange={(event) => {
                  setImportPassphrase(event.target.value);
                  transfer.invalidate();
                }}
                placeholder={t('transfer.importPassphrasePlaceholder')}
              />
            </div>
            <Button type="button" disabled={!canPreview} onClick={() => void transfer.inspect()}>
              {transfer.pending === 'preview' ? t('transfer.inspecting') : t('transfer.inspect')}
            </Button>
          </div>

          {transfer.preview ? (
            <ImportReview
              idPrefix="file"
              preview={transfer.preview}
              conflictPolicy={transfer.conflictPolicy}
              restoreActive={transfer.restoreActive}
              stale={transfer.stale}
              pending={transfer.pending === 'import'}
              canImport={transfer.canImport}
              onPolicyChange={transfer.changePolicy}
              onRestoreActiveChange={transfer.changeRestoreActive}
              onConfirm={() => void transfer.confirm()}
            />
          ) : null}
        </div>
      )}

      {message ? <p className="text-sm text-emerald-600 dark:text-emerald-400">{message}</p> : null}
      {error ? <p className="text-sm text-destructive">{lineText(t, error)}</p> : null}
      {transfer.repairableError ? (
        <RepairBrokenLinksPrompt
          pending={transfer.pending !== null}
          onRepair={() => void transfer.importDroppingBrokenReferences()}
        />
      ) : null}
    </div>
  );
}

function downloadEnvelope(envelope: TransferEnvelope): void {
  const date = new Date().toISOString().slice(0, 10);
  const blob = new Blob([`${JSON.stringify(envelope, null, 2)}\n`], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `harness-switch-${date}.hsw-backup`;
  anchor.click();
  URL.revokeObjectURL(url);
}
