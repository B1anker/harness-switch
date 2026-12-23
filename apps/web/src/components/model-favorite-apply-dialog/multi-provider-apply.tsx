import {
  catalogKey,
  type FavoritePlanRequest,
  favoriteProviderGroups,
  type HarnessId,
  resolveFavoriteForHarness,
} from '@seaveyon/harness-switch-shared';
import { ArrowLeft, Check, FileCode2, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ConfigDiffs } from '@/components/config-diff';
import { resolveCollapsedDefault } from '@/components/model-favorites/editor/model-groups';
import { FavoriteSelect } from '@/components/model-favorites/fields';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Disclosure } from '@/components/ui/disclosure';
import { useTranslation } from '@/lib/i18n';
import { errorLine, lineText } from '@/lib/messages';
import { useAppStore } from '@/stores/app-store';
import type { ApplyDialogProps } from './use-apply-workflow';

/**
 * Apply a multi-provider template to a single-endpoint tool (Claude Code, Claude Desktop,
 * Codex) by creating/updating one profile per provider group and activating the chosen
 * startup provider.
 */
export function MultiProviderApply({
  harness,
  favorite,
  onApplied,
  onBusyChange,
  onClose,
}: ApplyDialogProps & {
  harness: HarnessId;
  onBusyChange(busy: boolean): void;
}) {
  const { t } = useTranslation();
  const harnessSummary = useAppStore((state) =>
    state.harnesses.find((entry) => entry.id === harness),
  );
  const providers = useAppStore((state) => state.providers);
  const plan = useAppStore((state) => state.favoritePlan);
  const makePlan = useAppStore((state) => state.planFavorite);
  const apply = useAppStore((state) => state.applyFavorite);
  const clear = useAppStore((state) => state.clearFavoritePlan);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [step, setStep] = useState<'choose' | 'review'>('choose');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());

  const binding = favorite.toolBindings?.[harness];
  const groups = favoriteProviderGroups(
    resolveFavoriteForHarness(favorite, harness, providers ?? undefined),
    harness,
  );
  const candidates = groups.flatMap((group) => group.connections);
  const preferredId = binding?.defaultModelId ?? favorite.defaultConnectionId;
  const [defaultId, setDefaultId] = useState(
    resolveCollapsedDefault(preferredId, candidates, favorite.connections) ||
      groups[0]?.defaultConnectionId ||
      '',
  );
  const chosen = candidates.find((entry) => entry.id === defaultId);
  const activeGroup =
    groups.find((group) => group.connections.some((entry) => entry.id === defaultId)) ?? groups[0];

  useEffect(() => {
    clear();
    return clear;
  }, [clear]);

  const buildPlanItems = (): FavoritePlanRequest['items'] => {
    const baseName = favorite.name.replace(/[\\/]/g, '-');
    const usedNames = new Set<string>();
    return groups.map((group) => {
      const existingLinked = harnessSummary?.profiles.find(
        (profile) =>
          profile.modelFavorite?.favoriteId === favorite.id &&
          !profile.toolModelId &&
          !profile.modelFavorite.collectionOverrides &&
          group.connections.some((entry) => entry.id === profile.modelFavorite?.connectionId),
      );
      let profileName = existingLinked?.name;
      if (!profileName) {
        const suffix = group.label.replace(/[\\/]/g, '-').trim();
        const candidate = suffix ? `${baseName} · ${suffix}` : baseName;
        profileName = candidate;
        let index = 2;
        while (usedNames.has(profileName)) {
          profileName = `${candidate} (${index++})`;
        }
      }
      usedNames.add(profileName);
      const sameName = harnessSummary?.profiles.find(
        (profile) => profile.name === profileName && !profile.modelFavorite && !profile.toolModelId,
      );
      const isActive = group.groupId === activeGroup?.groupId;
      return {
        harness,
        connectionId: isActive && chosen ? chosen.id : group.defaultConnectionId,
        profile: profileName,
        existing: Boolean(existingLinked || sameName),
        mode: isActive ? ('activate' as const) : ('save' as const),
        overwriteDiverged: false,
        ignorePreference: false,
      };
    });
  };

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    onBusyChange(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      setError(lineText(t, errorLine(cause)));
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  };

  const review = () =>
    run(async () => {
      const items = buildPlanItems();
      setRequestId(crypto.randomUUID());
      await makePlan({
        favoriteId: favorite.id,
        expectedRevision: favorite.revision,
        items,
      });
      setStep('review');
    });

  const confirm = () =>
    run(async () => {
      if (!plan) {
        return;
      }
      const result = await apply(requestId);
      const failed = result?.items.find((item) => item.status === 'failed');
      if (failed) {
        setError(t(catalogKey(failed.code ?? 'requestFailed')));
        return;
      }
      onApplied?.();
      onClose();
    });

  const back = () => {
    clear();
    setError('');
    setStep('choose');
  };

  const planItems = plan?.items.filter((item) => item.harness === harness) ?? [];
  const blocked = planItems.some((item) => item.projection.blockers.length > 0);
  const nativeFiles = planItems.flatMap((item) => item.nativeFiles);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <fieldset
        disabled={busy}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-6"
      >
        {step === 'choose' ? (
          <>
            <p className="text-sm text-muted-foreground">
              {t('favorites.scheme.collectionApplyHint')}
            </p>
            <Disclosure title={t('favorites.scheme.selectedCount', { count: candidates.length })}>
              {groups.map((group) => (
                <p key={group.groupId} className="break-all font-mono text-sm">
                  {group.label} ({group.connections.map((entry) => entry.requestModelId).join(', ')}
                  )
                </p>
              ))}
            </Disclosure>
            <FavoriteSelect
              id="scheme-apply-default"
              label={t('favorites.scheme.startModel')}
              value={defaultId}
              options={candidates.map((entry) => ({
                value: entry.id,
                label: `${entry.label} / ${entry.requestModelId}`,
              }))}
              onChange={setDefaultId}
              error={chosen ? undefined : t('favorites.scheme.defaultIncompatible')}
            />
          </>
        ) : plan ? (
          <div className="space-y-4 rounded-lg border border-primary/25 bg-primary/[0.04] p-4">
            <div className="space-y-2">
              {planItems.map((item) => (
                <div key={item.profile} className="space-y-1 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{item.profile}</span>
                    <Badge variant={item.mode === 'activate' ? 'default' : 'secondary'}>
                      {t(`favorites.modeLabel.${item.mode}`)}
                    </Badge>
                    <span className="font-mono text-xs text-muted-foreground">
                      {item.projection.projection.model}
                    </span>
                  </div>
                  {item.projection.blockers.map((blocker, index) => (
                    <Alert key={`${blocker.code}-${index}`}>
                      {t(catalogKey(blocker.code), blocker.data)}
                    </Alert>
                  ))}
                  {item.projection.warnings.map((warning, index) => (
                    <Alert key={`${warning.code}-${index}`} variant="warning">
                      {t(catalogKey(warning.code), warning.data)}
                    </Alert>
                  ))}
                </div>
              ))}
            </div>
            {nativeFiles.length ? (
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <FileCode2 className="size-4" />
                  {t('favorites.liveComparison')}
                </div>
                <p className="text-xs text-muted-foreground">{t('favorites.liveComparisonHint')}</p>
                <ConfigDiffs
                  collapseUnchanged
                  intent="apply"
                  files={nativeFiles.map((file) => ({
                    path: file.key,
                    existed: file.before !== null,
                    currentContent: file.before,
                    content: file.after ?? '',
                  }))}
                />
              </div>
            ) : null}
          </div>
        ) : (
          <p role="status">{t('activate.loading')}</p>
        )}
        {error ? <Alert>{error}</Alert> : null}
        <p role="status" className="min-h-5 text-sm">
          {busy ? t(step === 'choose' ? 'toolModels.previewing' : 'toolModels.applying') : ''}
        </p>
      </fieldset>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-card px-6 py-4">
        {step === 'choose' ? (
          <>
            <Button variant="outline" disabled={busy} onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button disabled={busy || !chosen} onClick={() => void review()}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              {t('favorites.reviewChanges')}
            </Button>
          </>
        ) : (
          <>
            <Button variant="outline" disabled={busy} onClick={back}>
              <ArrowLeft />
              {t('favorites.backToSelection')}
            </Button>
            <Button disabled={busy || !plan || blocked} onClick={() => void confirm()}>
              {busy ? <Loader2 className="animate-spin" /> : <Check />}
              {t('favorites.confirmBatchActivate', { count: 1 })}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
