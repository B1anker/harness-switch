import type { DailyUsage, HarnessId } from '@seaveyon/harness-switch-shared';
import { HARNESS_LABELS } from '@seaveyon/harness-switch-shared';
import { formatUsd } from '@/lib/format-usage';
import { useTranslation } from '@/lib/i18n';

const COLORS: Partial<Record<HarnessId, string>> = {
  claude: '#d4774c',
  codex: '#5b7fd6',
  kimi: '#8b67c9',
  pi: '#2d9d83',
};

export function CostTrendChart({ daily }: { daily: DailyUsage[] }) {
  const { t } = useTranslation();
  const width = 960;
  const height = 240;
  const margin = { left: 58, right: 16, top: 16, bottom: 34 };
  const innerWidth = width - margin.left - margin.right;
  const innerHeight = height - margin.top - margin.bottom;
  const maximum = Math.max(...daily.map((day) => day.costUsd), 0);
  const harnesses = [...new Set(daily.flatMap((day) => day.byHarness.map((item) => item.harness)))];
  const step = innerWidth / Math.max(1, daily.length);
  const barWidth = Math.max(2, step * 0.68);

  return (
    <section className="workspace-surface p-5" aria-labelledby="cost-trend-title">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 id="cost-trend-title" className="text-sm font-semibold">
            {t('insights.trendTitle')}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">{t('insights.trendHint')}</p>
        </div>
        <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
          {harnesses.map((harness) => (
            <span key={harness} className="flex items-center gap-1.5">
              <span
                className="size-2 rounded-full"
                style={{ backgroundColor: COLORS[harness] ?? '#94a3b8' }}
              />
              {HARNESS_LABELS[harness]}
            </span>
          ))}
        </div>
      </div>
      {maximum > 0 ? (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="mt-5 h-56 w-full"
          role="img"
          aria-label={t('insights.trendTitle')}
        >
          {[0, 0.5, 1].map((ratio) => {
            const y = margin.top + innerHeight * (1 - ratio);
            return (
              <g key={ratio}>
                <line
                  x1={margin.left}
                  x2={width - margin.right}
                  y1={y}
                  y2={y}
                  className="stroke-border"
                  strokeDasharray={ratio === 0 ? undefined : '3 4'}
                />
                <text
                  x={margin.left - 8}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-muted-foreground text-[10px]"
                >
                  {formatUsd(maximum * ratio)}
                </text>
              </g>
            );
          })}
          {daily.map((day, dayIndex) => {
            const x = margin.left + step * dayIndex + (step - barWidth) / 2;
            let stacked = 0;
            return (
              <g key={day.date}>
                {day.byHarness.map((item) => {
                  const segmentHeight = (item.costUsd / maximum) * innerHeight;
                  const y = margin.top + innerHeight - stacked - segmentHeight;
                  stacked += segmentHeight;
                  return (
                    <rect
                      key={item.harness}
                      x={x}
                      y={y}
                      width={barWidth}
                      height={segmentHeight}
                      rx={Math.min(1.5, barWidth / 4)}
                      fill={COLORS[item.harness] ?? '#94a3b8'}
                    >
                      <title>{`${day.date} · ${HARNESS_LABELS[item.harness]} · ${formatUsd(item.costUsd, item.estimated, !item.costComplete)}`}</title>
                    </rect>
                  );
                })}
                {dayIndex === 0 ||
                dayIndex === daily.length - 1 ||
                dayIndex === Math.floor(daily.length / 2) ? (
                  <text
                    x={x + barWidth / 2}
                    y={height - 10}
                    textAnchor="middle"
                    className="fill-muted-foreground text-[10px]"
                  >
                    {day.date.slice(5)}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      ) : (
        <div className="mt-5 flex h-48 items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
          {t('insights.noPricedUsage')}
        </div>
      )}
    </section>
  );
}
