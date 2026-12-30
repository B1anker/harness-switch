import type { HarnessId, HarnessSummary, ProfilePublic } from '@seaveyon/harness-switch-shared';
import { Server } from 'lucide-react';
import { useState } from 'react';
import { DoctorRow, HealthBanner } from '@/components/doctor-panel';
import { HarnessTabs } from '@/components/harness-tabs';
import { OperationsPanel } from '@/components/operations-panel';
import { Button } from '@/components/ui/button';
import { Disclosure } from '@/components/ui/disclosure';
import { TabPanel } from '@/components/ui/tabs';
import { WriteTargetsDialog } from '@/components/write-targets-dialog';
import { useTranslation } from '@/lib/i18n';
import { specText } from '@/lib/messages';
import { useAppStore } from '@/stores/app-store';
import { CurrentConfigurationPath } from './configuration-path';
import { ConfigurationSwitcher } from './configuration-switcher';

export function Workspace({
  selectedHarnessId,
  onSelectHarness,
  onNewProfile,
  onEditProfile,
  onCopyProfile,
  onOpenTemplate,
  onManageTemplates,
  onCreateTemplate,
  onScanLocal,
}: {
  selectedHarnessId: HarnessId;
  onSelectHarness(id: HarnessId): void;
  onNewProfile(harnessId: HarnessId): void;
  onEditProfile(harnessId: HarnessId, profile: ProfilePublic): void;
  onCopyProfile(harnessId: HarnessId, profile: ProfilePublic): void;
  onOpenTemplate(id: string): void;
  onManageTemplates(): void;
  onCreateTemplate(): void;
  onScanLocal?(): void;
}) {
  const { t } = useTranslation();
  const harnesses = useAppStore((state) => state.harnesses);
  const harness = harnesses.find((entry) => entry.id === selectedHarnessId) ?? harnesses[0];

  return (
    <div className="grid xl:grid-cols-[16rem_minmax(0,1fr)]">
      <HarnessTabs harnesses={harnesses} value={harness?.id} onChange={onSelectHarness} />
      <div className="workspace-canvas min-h-[calc(100dvh-56px)] min-w-0">
        {harness ? (
          <TabPanel
            as="main"
            idPrefix="harness"
            value={harness.id}
            className="min-w-0 p-4 sm:p-6 xl:p-8"
          >
            <div className="mx-auto max-w-5xl space-y-5">
              <HealthBanner harness={harness} />
              <CurrentConfigurationPath harness={harness} />
              <ConfigurationSwitcher
                harness={harness}
                onNewProfile={() => onNewProfile(harness.id)}
                onEditProfile={(profile) => onEditProfile(harness.id, profile)}
                onCopyProfile={(copySource) => onCopyProfile(harness.id, copySource)}
                onOpenTemplate={onOpenTemplate}
                onManageTemplates={onManageTemplates}
                onCreateTemplate={onCreateTemplate}
                onScanLocal={onScanLocal}
              />
              <ToolDetails harness={harness} />
            </div>
          </TabPanel>
        ) : (
          <main className="p-6 text-sm text-muted-foreground">{t('workspace.noTools')}</main>
        )}
      </div>
    </div>
  );
}

/**
 * Secondary diagnostics and receipt details for one tool: write targets, env.sh
 * compatibility, Doctor status, and undoable operation receipts. Folded by default so
 * the primary viewport focuses on configuration switching.
 */
function ToolDetails({ harness }: { harness: HarnessSummary }) {
  const { t } = useTranslation();
  const envFile = useAppStore((state) => state.envFile);
  const envPsFile = useAppStore((state) => state.envPsFile);
  const [previewTargetKey, setPreviewTargetKey] = useState<string | null>(null);

  return (
    <section className="workspace-surface px-4 py-2.5 sm:px-5">
      <Disclosure
        title={t('workspace.details')}
        summary={t('workspace.detailsSummary')}
        triggerClassName="-mx-3 w-[calc(100%+1.5rem)] justify-start"
      >
        <div className="grid gap-5 pt-1 text-sm sm:grid-cols-2">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Server className="size-4 text-primary" />
                <h4 className="text-sm font-semibold">{t('harness.writeTargets')}</h4>
              </div>
              {harness.targets.length > 0 ? (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2 text-xs"
                  onClick={() => setPreviewTargetKey(harness.targets[0]!.key)}
                >
                  {t('harness.previewTargets')}
                </Button>
              ) : null}
            </div>
            <div className="mt-2.5 space-y-2">
              {harness.targets.map((target) => (
                <button
                  key={target.key}
                  type="button"
                  onClick={() => setPreviewTargetKey(target.key)}
                  className="block w-full cursor-pointer rounded-lg border bg-muted/20 px-3 py-2 text-left transition-colors hover:border-primary/25 hover:bg-muted/45 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <p className="font-mono text-xs font-medium text-foreground">
                    {specText(t, target.labelCode, target.label)}
                  </p>
                  <p className="mt-0.5 break-all font-mono text-xs leading-relaxed text-muted-foreground">
                    {target.path}
                  </p>
                </button>
              ))}
              <div>
                <p className="text-xs text-muted-foreground">{t('harness.writeMode')}</p>
                <p className="mt-0.5 text-sm">
                  {harness.mode === 'replace'
                    ? t('harness.modeReplace')
                    : t('harness.modeAdditive')}
                </p>
              </div>
            </div>
          </div>
          <div>
            <h4 className="font-mono text-[13px] font-semibold">{t('env.title')}</h4>
            <p className="mt-2.5 leading-relaxed text-muted-foreground">{t('env.intro')}</p>
            {envPsFile ? (
              <>
                <code className="mt-2.5 block rounded-lg border bg-muted/50 px-3.5 py-2.5 font-mono text-xs">
                  . "{envPsFile}"
                </code>
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  {t('env.powershellNote')}
                </p>
              </>
            ) : (
              <code className="mt-2.5 block rounded-lg border bg-muted/50 px-3.5 py-2.5 font-mono text-xs">
                source {envFile || '~/.harness-switch/env.sh'}
              </code>
            )}
            <p className="mt-2.5 leading-relaxed text-muted-foreground">{t('env.note')}</p>
            {harness.envNoteCode ? (
              <p className="mt-2.5 leading-relaxed text-muted-foreground">
                {t(harness.envNoteCode)}
              </p>
            ) : null}
          </div>
        </div>
        <div className="space-y-4 border-t pt-4 pb-1.5">
          <DoctorRow harness={harness} />
          <OperationsPanel harness={harness} />
        </div>
      </Disclosure>
      {previewTargetKey !== null ? (
        <WriteTargetsDialog
          harness={harness}
          initialKey={previewTargetKey}
          open
          onOpenChange={(open) => !open && setPreviewTargetKey(null)}
        />
      ) : null}
    </section>
  );
}
