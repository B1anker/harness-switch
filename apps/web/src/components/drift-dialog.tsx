import type { DriftStatus, HarnessSummary } from '@seaveyon/harness-switch-shared';
import { useId, useMemo, useState } from 'react';
import { ConfigDiffs } from '@/components/config-diff';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { TabList, TabPanel } from '@/components/ui/tabs';
import { useTranslation } from '@/lib/i18n';
import { errorLineWith, lineText, type MessageLine } from '@/lib/messages';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/stores/app-store';

type DriftDialogProps = {
  harness: HarnessSummary;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** Badge styling: in-sync is calm, drifted/missing/invalid stand out. */
export function driftStatusClasses(status: DriftStatus): string {
  switch (status) {
    case 'in-sync':
      return 'border-emerald-500/25 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
    case 'drifted':
      return 'border-amber-500/25 bg-amber-500/15 text-amber-700 dark:text-amber-300';
    case 'missing':
    case 'invalid':
      return 'border-destructive/25 bg-destructive/15 text-destructive';
    default:
      return '';
  }
}

/**
 * Drift: compares what the active profile would render against what is on disk.
 * Reapplying writes the expected content back (with a backup first); adopting
 * reads the live files back into the profile store instead.
 */
export function DriftDialog({ harness, open, onOpenChange }: DriftDialogProps) {
  const { t } = useTranslation();
  const idPrefix = useId();
  const drift = useAppStore((state) => state.drift);
  const driftLoading = useAppStore((state) => state.driftLoading);
  const reapplyDrift = useAppStore((state) => state.reapplyDrift);
  const adoptDrift = useAppStore((state) => state.adoptDrift);
  const [confirm, setConfirm] = useState<'reapply' | 'adopt' | null>(null);
  const [error, setError] = useState<MessageLine | null>(null);
  const [selectedKey, setSelectedKey] = useState<string>('');

  const report = useMemo(
    () => drift?.find((item) => item.harness === harness.id) ?? null,
    [drift, harness.id],
  );

  const blockedFiles = report?.files.filter((file) => file.status !== 'in-sync') ?? [];
  const active = report?.active === true;
  const activeFile = blockedFiles.find((file) => file.key === selectedKey) ?? blockedFiles[0];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] w-[min(64rem,calc(100vw-2rem))] max-w-5xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 border-b bg-muted/35 px-6 py-4 pr-14 text-left">
          <DialogTitle>{t('drift.dialogTitle', { harness: harness.label })}</DialogTitle>
          <DialogDescription>
            {active ? t('drift.legend') : t('drift.noActiveProfile')}
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-6 py-4">
          {driftLoading && report === null ? (
            <p className="py-8 text-center text-sm text-muted-foreground">{t('drift.checking')}</p>
          ) : null}
          {report === null && !driftLoading ? (
            <p className="py-8 text-center text-sm text-muted-foreground">{t('drift.noData')}</p>
          ) : null}
          {report && !active ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t('drift.nothingToCompare')}
            </p>
          ) : null}
          {report && active ? (
            blockedFiles.length === 0 || !activeFile ? (
              <p className="py-4 text-center text-sm text-muted-foreground">
                {t('drift.allInSync')}
              </p>
            ) : (
              <div className="flex min-h-0 flex-1 flex-col gap-3">
                <TabList
                  label={t('harness.writeTargets')}
                  idPrefix={idPrefix}
                  items={blockedFiles.map((file) => ({ id: file.key, file }))}
                  value={activeFile.key}
                  onChange={setSelectedKey}
                  className="flex shrink-0 gap-1.5 overflow-x-auto pb-1"
                  tabClassName="gap-2 rounded-lg px-3 py-1.5 text-xs font-medium"
                >
                  {({ file }) => (
                    <>
                      <span className="font-mono">{file.label}</span>
                      <Badge
                        variant="outline"
                        className={cn('px-1.5 py-0 text-[11px]', driftStatusClasses(file.status))}
                      >
                        {t(`drift.status.${file.status}`)}
                      </Badge>
                    </>
                  )}
                </TabList>
                <TabPanel
                  idPrefix={idPrefix}
                  value={activeFile.key}
                  className="min-h-0 flex-1 overflow-y-auto"
                >
                  <ConfigDiffs
                    files={[
                      {
                        path: activeFile.path,
                        existed: activeFile.currentContent !== null,
                        content: activeFile.expectedContent,
                        currentContent: activeFile.currentContent,
                      },
                    ]}
                  />
                </TabPanel>
              </div>
            )
          ) : null}
        </div>

        {error ? <p className="px-6 pb-2 text-sm text-destructive">{lineText(t, error)}</p> : null}

        <DialogFooter className="shrink-0 border-t bg-muted/35 px-6 py-3.5">
          <Button
            variant="outline"
            disabled={report === null || !active}
            onClick={() => setConfirm('adopt')}
          >
            {t('drift.adopt')}
          </Button>
          <Button disabled={report === null || !active} onClick={() => setConfirm('reapply')}>
            {t('drift.reapply')}
          </Button>
        </DialogFooter>
      </DialogContent>

      <AlertDialog open={confirm === 'reapply'} onOpenChange={(next) => !next && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('drift.reapplyTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('drift.reapplyBody', { harness: harness.label })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirm(null);
                setError(null);
                void reapplyDrift(harness.id)
                  .then(() => onOpenChange(false))
                  .catch((err: unknown) => {
                    setError(errorLineWith(err, 'drift.reapplyFailed'));
                  });
              }}
            >
              {t('drift.confirmReapply')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirm === 'adopt'} onOpenChange={(next) => !next && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('drift.adoptTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('drift.adoptBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirm(null);
                setError(null);
                void adoptDrift(harness.id)
                  .then(() => onOpenChange(false))
                  .catch((err: unknown) => {
                    setError(errorLineWith(err, 'drift.adoptFailed'));
                  });
              }}
            >
              {t('drift.confirmAdopt')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Dialog>
  );
}
