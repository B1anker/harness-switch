import { type ReactNode, useEffect, useRef, useState } from 'react';
import { TooltipProvider } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { type FlowEdge, type FlowNode, type FlowNodeData, RouteNode } from './node';

export type { FlowEdge, FlowNode, FlowNodeData } from './node';
export { flowEdge } from './node';

const LOGICAL_MIN_X = 24;
const LOGICAL_MAX_X = 606;
const PAD_X = 20;
const DEFAULT_NODE_HEIGHT = 60;

export function flowNode(id: string, x: number, y: number, data: FlowNodeData): FlowNode {
  return {
    id,
    position: { x, y },
    width: 190,
    height: DEFAULT_NODE_HEIGHT,
    data,
  };
}

type PlacedRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

function layoutNodes(nodes: readonly FlowNode[], containerWidth: number): Map<string, PlacedRect> {
  const effectiveWidth = Math.max(containerWidth, 480);
  const nodeWidth = Math.max(132, Math.min(204, Math.floor(effectiveWidth * 0.25)));
  const span = Math.max(1, effectiveWidth - PAD_X * 2 - nodeWidth);
  const map = new Map<string, PlacedRect>();
  for (const node of nodes) {
    const ratio = Math.min(
      1,
      Math.max(0, (node.position.x - LOGICAL_MIN_X) / (LOGICAL_MAX_X - LOGICAL_MIN_X)),
    );
    map.set(node.id, {
      left: Math.round(PAD_X + ratio * span),
      top: node.position.y,
      width: nodeWidth,
      height: node.height ?? DEFAULT_NODE_HEIGHT,
    });
  }
  return map;
}

function edgePath(edge: FlowEdge, from: PlacedRect, to: PlacedRect): string {
  const x1 = from.left + from.width;
  const y1 = from.top + from.height / 2;
  const x2 = to.left;
  const y2 =
    edge.targetHandle === 'current'
      ? to.top + to.height * 0.32
      : edge.targetHandle === 'new'
        ? to.top + to.height * 0.68
        : to.top + to.height / 2;
  if (edge.type === 'straight' || Math.abs(y1 - y2) < 1) {
    return `M ${x1} ${y1} L ${x2} ${y2}`;
  }
  const dx = Math.max(24, (x2 - x1) * 0.5);
  return `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
}

export function ConfigurationFlow({
  nodes,
  edges,
  height = 140,
  children,
}: {
  nodes: FlowNode[];
  edges: FlowEdge[];
  height?: number;
  children?: ReactNode;
}) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(820);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    let frame = 0;
    const observer = new ResizeObserver(([entry]) => {
      cancelAnimationFrame(frame);
      const nextWidth = Math.floor(entry?.contentRect.width ?? 0);
      frame = requestAnimationFrame(() => {
        if (nextWidth > 0) {
          setWidth((previous) => (previous === nextWidth ? previous : nextWidth));
        }
      });
    });
    observer.observe(canvas);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  const rects = layoutNodes(nodes, width);

  return (
    <TooltipProvider delayDuration={250}>
      <div ref={canvasRef} className="switch-flow-canvas">
        <div className="relative min-w-[30rem]" style={{ height }}>
          {children}
          <svg
            aria-hidden
            className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
          >
            {edges.map((edge) => {
              const from = rects.get(edge.source);
              const to = rects.get(edge.target);
              if (!from || !to) {
                return null;
              }
              return (
                <path
                  key={edge.id}
                  d={edgePath(edge, from, to)}
                  fill="none"
                  className={cn(
                    'flow-edge-path',
                    edge.animated && 'flow-edge-animated',
                    edge.highlighted && 'flow-edge-highlighted',
                  )}
                />
              );
            })}
          </svg>
          {nodes.map((node) => {
            const rect = rects.get(node.id);
            if (!rect) {
              return null;
            }
            return (
              <div
                key={node.id}
                data-id={node.id}
                style={{
                  position: 'absolute',
                  left: rect.left,
                  top: rect.top,
                  width: rect.width,
                  height: rect.height,
                }}
                onClick={() => {
                  if (!node.data.disabled) {
                    node.data.action?.();
                  }
                }}
              >
                <RouteNode data={node.data} />
              </div>
            );
          })}
        </div>
      </div>
    </TooltipProvider>
  );
}
