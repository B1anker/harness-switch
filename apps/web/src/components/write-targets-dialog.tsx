import type { HarnessSummary, TargetFileInspection } from '@seaveyon/harness-switch-shared';
import { useEffect, useId, useState } from 'react';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { TabList, TabPanel } from '@/components/ui/tabs';
import { useTranslation } from '@/lib/i18n';
import { errorLine, lineText, type MessageLine, specText } from '@/lib/messages';
import { useAppStore } from '@/stores/app-store';

function statusBadgeClasses(status: TargetFileInspection['status']): string {
  switch (status) {
    case 'present':
      return 'border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
    case 'invalid':
      return 'border-transparent bg-destructive/15 text-destructive';
    default:
      return '';
  }
}

export function WriteTargetsDialog({
  harness,
  initialKey,
  open,
  onOpenChange,
}: {
  harness: HarnessSummary;
  initialKey?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const idPrefix = useId();
  const inspectTargets = useAppStore((state) => state.inspectTargets);
  const [selectedKey, setSelectedKey] = useState(initialKey ?? harness.targets[0]?.key ?? '');
  const [inspected, setInspected] = useState<TargetFileInspection[] | null>(null);
  const [error, setError] = useState<MessageLine | null>(null);

  useEffect(() => {
    if (initialKey) {
      setSelectedKey(initialKey);
    }
  }, [initialKey]);

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    setInspected(null);
    setError(null);
    void inspectTargets(harness.id)
      .then((items) => {
        if (!cancelled) {
          setInspected(items);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(errorLine(cause));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, harness.id, inspectTargets]);

  const targets = inspected ?? harness.targets;
  const active = targets.find((target) => target.key === selectedKey) ?? targets[0];
  const activeInspected = inspected?.find((target) => target.key === active?.key);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent side="right" className="overflow-hidden p-0 sm:max-w-3xl">
        <DialogHeader className="shrink-0 border-b bg-muted/35 px-6 py-4 pr-14 text-left">
          <DialogTitle>{t('harness.targetPreviewTitle', { harness: harness.label })}</DialogTitle>
          <DialogDescription>{t('harness.targetPreviewHint')}</DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden px-6 py-4">
          {targets.length > 0 && active ? (
            <div className="flex min-h-0 flex-1 flex-col gap-3">
              {targets.length > 1 ? (
                <TabList
                  label={t('harness.writeTargets')}
                  idPrefix={idPrefix}
                  items={targets.map((target) => ({ id: target.key, target }))}
                  value={active.key}
                  onChange={setSelectedKey}
                  className="flex shrink-0 gap-1.5 overflow-x-auto pb-1"
                  tabClassName="gap-2 rounded-lg px-3 py-1.5 text-xs font-medium"
                >
                  {({ target }) => {
                    const detail = inspected?.find((item) => item.key === target.key);
                    return (
                      <>
                        <span className="font-mono">
                          {specText(t, target.labelCode, target.label)}
                        </span>
                        {detail ? (
                          <Badge
                            variant="secondary"
                            className={`px-1.5 py-0 text-[11px] ${statusBadgeClasses(detail.status)}`}
                          >
                            {t(`harness.targetStatus.${detail.status}`)}
                          </Badge>
                        ) : null}
                      </>
                    );
                  }}
                </TabList>
              ) : null}

              <TabPanel
                idPrefix={idPrefix}
                value={active.key}
                className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border"
              >
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3.5 py-2.5">
                  <p className="min-w-0 break-all font-mono text-xs">{active.path}</p>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Badge
                      variant="outline"
                      className="px-1.5 py-0 font-mono text-[10px] uppercase"
                    >
                      {active.format}
                    </Badge>
                    {activeInspected ? (
                      <Badge
                        variant="secondary"
                        className={statusBadgeClasses(activeInspected.status)}
                      >
                        {t(`harness.targetStatus.${activeInspected.status}`)}
                      </Badge>
                    ) : null}
                  </div>
                </div>

                <div className="min-h-0 flex-1 overflow-auto bg-card">
                  {error ? (
                    <div className="p-4">
                      <Alert variant="destructive">{lineText(t, error)}</Alert>
                    </div>
                  ) : !activeInspected ? (
                    <p
                      role="status"
                      className="px-4 py-10 text-center text-sm text-muted-foreground"
                    >
                      {t('harness.targetLoading')}
                    </p>
                  ) : activeInspected.status === 'missing' ? (
                    <p className="px-4 py-10 text-center text-sm text-muted-foreground">
                      {t('harness.targetEmpty')}
                    </p>
                  ) : activeInspected.status === 'invalid' ? (
                    <p className="px-4 py-10 text-center text-sm text-muted-foreground">
                      {t('harness.targetInvalid')}
                    </p>
                  ) : !activeInspected.content ? (
                    <p className="px-4 py-10 text-center text-sm text-muted-foreground">
                      {t('harness.targetEmptyFile')}
                    </p>
                  ) : (
                    <pre className="p-4 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
                      {activeInspected.content}
                    </pre>
                  )}
                </div>
              </TabPanel>
            </div>
          ) : (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t('harness.noTargetFile')}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
