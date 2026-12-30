import type { LucideIcon } from 'lucide-react';
import { Cloud, FileLock2, FileSearch, Users } from 'lucide-react';
import { useState } from 'react';
import { FilePane } from '@/components/transfer/file-pane';
import { GistPane } from '@/components/transfer/gist-pane';
import { ScanPane } from '@/components/transfer/scan-pane';
import { UserPane } from '@/components/transfer/user-pane';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { TabList, TabPanel } from '@/components/ui/tabs';
import { useTranslation } from '@/lib/i18n';

/**
 * Portable and cross-account migration paths come first; adopting unmanaged CLI native
 * files sits last because it onboards hand-edited external files rather than moving
 * harness-switch bundles between machines.
 */
const SOURCES = [
  { id: 'file', icon: FileLock2 },
  { id: 'gist', icon: Cloud },
  { id: 'user', icon: Users },
  { id: 'scan', icon: FileSearch },
] as const satisfies ReadonlyArray<{ id: string; icon: LucideIcon }>;

export type TransferSourceId = (typeof SOURCES)[number]['id'];

export function ConfigTransferDialog({
  open,
  initialSource = 'file',
  onOpenChange,
}: {
  open: boolean;
  initialSource?: TransferSourceId;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const [source, setSource] = useState<TransferSourceId>(initialSource);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[calc(100dvh-1rem)] max-h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] max-w-4xl flex-col gap-0 overflow-hidden p-0 sm:h-[min(86dvh,33rem)] sm:max-h-[88dvh] sm:w-full">
        <DialogHeader className="shrink-0 border-b bg-muted/40 px-5 py-4 pr-14 text-left sm:px-6">
          <DialogTitle>{t('transfer.title')}</DialogTitle>
          <DialogDescription>{t('transfer.intro')}</DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] sm:grid-cols-[12.5rem_minmax(0,1fr)] sm:grid-rows-[minmax(0,1fr)]">
          <TabList
            label={t('transfer.sourceLabel')}
            idPrefix="transfer"
            orientation="vertical"
            items={SOURCES}
            value={source}
            onChange={setSource}
            className="flex gap-1 overflow-x-auto border-b bg-muted/30 p-2.5 sm:flex-col sm:overflow-x-visible sm:overflow-y-auto sm:border-b-0 sm:border-r"
            tabClassName="gap-2.5 px-3 py-2 text-[13px] sm:w-full"
          >
            {(item) => (
              <>
                <item.icon className="size-4 shrink-0" />
                <span className="whitespace-nowrap font-medium sm:whitespace-normal">
                  {t(`transfer.sources.${item.id}`)}
                </span>
              </>
            )}
          </TabList>

          <TabPanel
            idPrefix="transfer"
            value={source}
            className="min-h-0 overflow-y-auto overscroll-contain px-4 py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:px-6"
          >
            {source === 'file' ? <FilePane onDone={() => onOpenChange(false)} /> : null}
            {source === 'gist' ? <GistPane onDone={() => onOpenChange(false)} /> : null}
            {source === 'user' ? <UserPane onDone={() => onOpenChange(false)} /> : null}
            {source === 'scan' ? <ScanPane /> : null}
          </TabPanel>
        </div>
      </DialogContent>
    </Dialog>
  );
}
