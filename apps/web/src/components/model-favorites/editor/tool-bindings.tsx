import {
  type FavoriteInput,
  favoriteEffortSchema,
  HARNESS_EFFORT_RULES,
  type HarnessId,
  resolveConnectionForHarness,
  resolveFavorite,
} from '@seaveyon/harness-switch-shared';
import { type Dispatch, type SetStateAction, useState } from 'react';
import { Button } from '@/components/ui/button';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { TabList, TabPanel } from '@/components/ui/tabs';
import { useTranslation } from '@/lib/i18n';
import { useAppStore } from '@/stores/app-store';
import { FavoriteSelect } from '../fields';
import { modelGroups } from './model-groups';
import { ModelSelectionGroups } from './model-selection-groups';
import { ToolConnectionPicker } from './tool-connection-picker';

export function ToolBindings({
  draft,
  setDraft,
}: {
  draft: FavoriteInput;
  setDraft: Dispatch<SetStateAction<FavoriteInput>>;
}) {
  const { t } = useTranslation();
  const providers = useAppStore((state) => state.providers);
  const [tool, setTool] = useState<HarnessId>('claude');
  const binding = draft.toolBindings?.[tool] ?? {};
  const claudeTiers = tool === 'claude' && binding.mode === 'tiers';
  const multi = !claudeTiers;
  const requiredProtocol =
    tool === 'claude' || tool === 'claude-desktop'
      ? 'anthropic-messages'
      : tool === 'codex'
        ? 'openai-responses'
        : undefined;
  const groups = modelGroups(draft.connections).filter(
    ([connection]) =>
      connection &&
      (!requiredProtocol ||
        Boolean(
          resolveConnectionForHarness(
            connection,
            tool,
            providers?.find((provider) => provider.id === connection.providerId),
          ).protocol,
        )),
  );
  const templateDefault = draft.connections.find(
    (connection) => connection.id === draft.defaultConnectionId,
  );
  const inheritedGroup =
    templateDefault &&
    groups.find((group) => group.some((entry) => entry.id === templateDefault.id));
  const groupId =
    binding.connectionId ?? inheritedGroup?.[0]?.groupId ?? inheritedGroup?.[0]?.id ?? '';
  const group = groups.find(([first]) => (first?.groupId ?? first?.id) === groupId) ?? [];
  const candidates = (multi ? groups.flat() : group).filter((entry) => entry.requestModelId);
  const options = candidates.map((entry) => ({
    value: entry.id,
    label:
      multi && groups.length > 1
        ? `${entry.label} / ${entry.requestModelId}`
        : entry.requestModelId,
  }));
  const defaultId = binding.defaultModelId ?? draft.defaultConnectionId;
  const defaultModel = candidates.find((entry) => entry.id === defaultId);
  const facts = defaultModel ? resolveFavorite(draft, defaultModel).facts : undefined;
  const supportedEfforts =
    facts?.reasoningSupported === false ? [] : facts?.supportedReasoningEfforts;
  const selectedIds = binding.modelIds ?? candidates.map((entry) => entry.id);
  const change = (patch: Partial<typeof binding>) =>
    setDraft((current) => ({
      ...current,
      toolBindings: {
        ...current.toolBindings,
        [tool]: {
          ...current.toolBindings?.[tool],
          ...(multi ? { connectionId: undefined } : {}),
          ...patch,
        },
      },
    }));
  return (
    <section className="space-y-4" aria-label={t('favorites.scheme.toolSettings')}>
      <div className="flex items-baseline gap-2">
        <h3 className="text-sm font-semibold">{t('favorites.scheme.toolSettings')}</h3>
        <p className="min-w-0 truncate text-xs text-muted-foreground">
          {t('favorites.scheme.toolHint')}
        </p>
      </div>
      <TabList
        idPrefix="template-tools"
        label={t('favorites.scheme.toolSettings')}
        items={(['claude', 'claude-desktop', 'codex', 'kimi', 'dsh', 'pi'] as const).map((id) => ({
          id,
        }))}
        value={tool}
        onChange={(id) => setTool(id as HarnessId)}
        className="flex flex-wrap gap-0.5 border-b"
        tabClassName="-mb-px rounded-none border-b-2 border-transparent px-2.5 py-2 text-xs font-medium aria-selected:border-primary aria-selected:bg-transparent aria-selected:text-foreground aria-selected:shadow-none aria-selected:ring-0 hover:bg-transparent"
      >
        {(item) => t(`favorites.scheme.tools.${item.id}`)}
      </TabList>
      <TabPanel idPrefix="template-tools" value={tool} className="space-y-5">
        {!multi || (!groups.length && requiredProtocol) ? (
          <ToolConnectionPicker
            draft={draft}
            setDraft={setDraft}
            tool={tool}
            groupId={groupId}
            onChange={(connectionId) => {
              const selectedGroup =
                groups.find(([first]) => (first?.groupId ?? first?.id) === connectionId) ?? [];
              change({
                connectionId,
                defaultModelId: selectedGroup.some(
                  (entry) => entry.id === draft.defaultConnectionId,
                )
                  ? undefined
                  : selectedGroup.find((entry) => entry.requestModelId)?.id,
                modelIds: undefined,
                tiers: undefined,
              });
            }}
          />
        ) : null}
        {!candidates.length ? (
          groups.length ? (
            <p className="text-sm text-muted-foreground">{t('favorites.scheme.noCompatible')}</p>
          ) : null
        ) : (
          <>
            {tool === 'claude' ? (
              <>
                <RadioGroup
                  value={binding.mode ?? 'default'}
                  onValueChange={(mode) => {
                    if (mode === 'tiers') {
                      const fallbackGroup =
                        groups.find((entry) => entry.some((item) => item.id === defaultId)) ??
                        groups[0];
                      const nextConnectionId =
                        fallbackGroup?.[0]?.groupId ?? fallbackGroup?.[0]?.id;
                      change({
                        mode: 'tiers',
                        connectionId: nextConnectionId,
                      });
                    } else {
                      change({ mode: 'default', connectionId: undefined, tiers: undefined });
                    }
                  }}
                >
                  {(['default', 'tiers'] as const).map((mode) => (
                    <label key={mode} className="flex items-center gap-3 text-sm">
                      <RadioGroupItem value={mode} />
                      {t(`favorites.scheme.${mode}`)}
                    </label>
                  ))}
                </RadioGroup>
                {binding.mode === 'tiers' ? (
                  <div className="space-y-4">
                    {(['opus', 'sonnet', 'haiku'] as const).map((tier) => (
                      <FavoriteSelect
                        key={tier}
                        id={`binding-${tier}`}
                        label={t(`favorites.scheme.tier.${tier}`)}
                        value={binding.tiers?.[tier] ?? ''}
                        placeholder={t('favorites.scheme.chooseModel')}
                        options={options}
                        onChange={(id) => change({ tiers: { ...binding.tiers, [tier]: id } })}
                      />
                    ))}
                    <p className="text-xs text-muted-foreground">
                      {t('favorites.scheme.sameConnection')}
                    </p>
                    <Button
                      variant="link"
                      className="px-0"
                      disabled={!candidates.some((entry) => entry.id === defaultId)}
                      onClick={() =>
                        change({ tiers: { opus: defaultId, sonnet: defaultId, haiku: defaultId } })
                      }
                    >
                      {t('favorites.scheme.allDefault')}
                    </Button>
                  </div>
                ) : (
                  <ModelSelectionGroups
                    connections={candidates}
                    selectedIds={selectedIds}
                    onChange={(modelIds) => change({ modelIds })}
                  />
                )}
              </>
            ) : (
              <ModelSelectionGroups
                connections={candidates}
                selectedIds={selectedIds}
                onChange={(modelIds) => change({ modelIds })}
              />
            )}
            <FavoriteSelect
              id={`binding-${tool}-default`}
              label={t('favorites.scheme.startModel')}
              value={binding.defaultModelId ?? 'inherit'}
              options={[
                { value: 'inherit', label: t('favorites.scheme.followTemplate') },
                ...options.filter((entry) => claudeTiers || selectedIds.includes(entry.value)),
              ]}
              onChange={(value) =>
                change({ defaultModelId: value === 'inherit' ? undefined : value })
              }
              error={
                !candidates.some(
                  (entry) =>
                    entry.id === defaultId && (claudeTiers || selectedIds.includes(entry.id)),
                )
                  ? t('favorites.scheme.defaultIncompatible')
                  : undefined
              }
            />
            {tool === 'codex' || tool === 'dsh' || tool === 'claude-desktop' ? (
              <FavoriteSelect
                id={`binding-${tool}-effort`}
                label={t('favorites.scheme.reasoningEffort')}
                value={binding.reasoningEffort ?? 'inherit'}
                options={[
                  { value: 'inherit', label: t('favorites.scheme.followModel') },
                  ...favoriteEffortSchema.options
                    .filter(
                      (effort) =>
                        supportedEfforts?.includes(effort) || effort === binding.reasoningEffort,
                    )
                    .filter(
                      (effort) =>
                        tool !== 'codex' ||
                        ['minimal', 'low', 'medium', 'high', 'xhigh'].includes(effort),
                    )
                    .filter(
                      (effort) =>
                        tool !== 'claude-desktop' ||
                        HARNESS_EFFORT_RULES['claude-desktop'].accepts.includes(effort),
                    )
                    .map((value) => ({ value, label: value })),
                ]}
                onChange={(value) =>
                  change({
                    reasoningEffort:
                      value === 'inherit' ? undefined : favoriteEffortSchema.parse(value),
                  })
                }
              />
            ) : null}
          </>
        )}
      </TabPanel>
    </section>
  );
}
