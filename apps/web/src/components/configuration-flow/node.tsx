import type { HarnessId } from '@seaveyon/harness-switch-shared';
import { Box, Network } from 'lucide-react';
import { HarnessIcon } from '@/components/harness-icon';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export type FlowNodeData = {
  dual?: boolean;
  action?: () => void;
  actionLabel?: string;
  disabled?: boolean;
  selected?: boolean;
  label: string;
  value: string;
  kind: 'source' | 'model' | 'tool';
  lane?: 'current' | 'next';
  harnessId?: HarnessId;
};

export type FlowNode = {
  id: string;
  position: { x: number; y: number };
  width?: number;
  height?: number;
  data: FlowNodeData;
};

export type FlowEdge = {
  id: string;
  source: string;
  target: string;
  targetHandle?: 'current' | 'new';
  highlighted?: boolean;
  animated?: boolean;
  type?: 'default' | 'straight';
};

export function flowEdge(
  source: string,
  target: string,
  targetHandle?: 'current' | 'new',
  highlighted = false,
  type: FlowEdge['type'] = 'default',
): FlowEdge {
  return {
    id: `${source}-${target}`,
    source,
    target,
    targetHandle,
    highlighted,
    type,
    animated: true,
  };
}

export function RouteNode({ data }: { data: FlowNodeData }) {
  const model = data.kind === 'model';
  const highlighted = data.lane === 'next' || data.selected;
  return (
    <div
      className={cn('switch-flow-node', highlighted && 'switch-flow-node-next')}
      data-disabled={data.disabled ? 'true' : undefined}
    >
      {data.kind === 'model' ? (
        <span aria-hidden className="switch-flow-port switch-flow-port-left" />
      ) : null}
      {data.kind === 'tool' && data.dual ? (
        <>
          <span
            aria-hidden
            className="switch-flow-port switch-flow-port-left"
            style={{ top: '32%' }}
          />
          <span
            aria-hidden
            className="switch-flow-port switch-flow-port-left"
            style={{ top: '68%' }}
          />
        </>
      ) : null}
      {data.kind === 'tool' && !data.dual ? (
        <span aria-hidden className="switch-flow-port switch-flow-port-left" />
      ) : null}
      {data.action ? (
        <button
          type="button"
          className="switch-flow-hit"
          aria-label={data.actionLabel ?? data.value}
          disabled={data.disabled}
          onClick={(event) => {
            event.stopPropagation();
            if (!data.disabled) {
              data.action?.();
            }
          }}
        />
      ) : null}
      {data.kind === 'source' || data.kind === 'model' ? (
        <span aria-hidden className="switch-flow-port switch-flow-port-right" />
      ) : null}
      {data.kind === 'tool' && data.harnessId ? (
        <HarnessIcon id={data.harnessId} />
      ) : model ? (
        <Box className="size-4 text-primary" />
      ) : (
        <Network className="size-4 text-primary" />
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[11px] leading-tight text-muted-foreground">
          {data.label}
        </span>
        {model ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <strong className="mt-0.5 block truncate font-mono text-xs font-medium">
                {data.value}
              </strong>
            </TooltipTrigger>
            <TooltipContent className="font-mono">{data.value}</TooltipContent>
          </Tooltip>
        ) : (
          <strong className="mt-0.5 block truncate text-[13px] font-medium leading-snug">
            {data.value}
          </strong>
        )}
      </span>
    </div>
  );
}
