import type { HarnessSummary } from '@seaveyon/harness-switch-shared';
import { useMemo } from 'react';
import {
  ConfigurationFlow,
  type FlowEdge,
  type FlowNode,
  flowEdge,
  flowNode,
} from '@/components/configuration-flow';
import { useTranslation } from '@/lib/i18n';

type Route = { provider: string; model: string; sourceLabel?: string };

export function SwitchFlow({
  current,
  candidate,
  harness,
}: {
  current: Route;
  candidate: Route;
  harness: HarnessSummary;
}) {
  const { t } = useTranslation();
  const nodes = useMemo<FlowNode[]>(
    () => [
      flowNode('current-source', 24, 36, {
        label: current.sourceLabel ?? t('workspace.configuration'),
        value: current.provider,
        kind: 'source',
        lane: 'current',
      }),
      flowNode('current-model', 260, 36, {
        label: t('favorites.modelPicker'),
        value: current.model,
        kind: 'model',
        lane: 'current',
      }),
      flowNode('new-source', 24, 146, {
        label: candidate.sourceLabel ?? t('templates.tag'),
        value: candidate.provider,
        kind: 'source',
        lane: 'next',
      }),
      flowNode('new-model', 260, 146, {
        label: t('favorites.modelPicker'),
        value: candidate.model,
        kind: 'model',
        lane: 'next',
      }),
      flowNode('tool', 606, 91, {
        dual: true,
        label: t('workspace.tool'),
        value: harness.label,
        kind: 'tool',
        harnessId: harness.id,
      }),
    ],
    [
      current.provider,
      current.model,
      current.sourceLabel,
      candidate.provider,
      candidate.model,
      candidate.sourceLabel,
      harness.id,
      harness.label,
      t,
    ],
  );
  const edges: FlowEdge[] = [
    flowEdge('current-source', 'current-model', undefined, false, 'straight'),
    flowEdge('current-model', 'tool', 'current'),
    flowEdge('new-source', 'new-model', undefined, true, 'straight'),
    flowEdge('new-model', 'tool', 'new', true),
  ];

  return (
    <ConfigurationFlow nodes={nodes} edges={edges} height={232}>
      <span className="switch-flow-label switch-flow-label-current">
        {t('workspace.currentChain')}
      </span>
      <span className="switch-flow-label switch-flow-label-new">
        {t('workspace.candidateChain')}
        <span>{t('workspace.appliesAfterConfirm')}</span>
      </span>
    </ConfigurationFlow>
  );
}
