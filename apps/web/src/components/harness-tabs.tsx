import type { HarnessId, HarnessSummary } from '@seaveyon/harness-switch-shared';
import { HarnessIcon } from '@/components/harness-icon';
import { TabList } from '@/components/ui/tabs';
import { useTranslation } from '@/lib/i18n';
import { profileDisplayName, profileGroups } from '@/lib/profile-groups';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/stores/app-store';

export function HarnessTabs({
  harnesses,
  value,
  onChange,
}: {
  harnesses: HarnessSummary[];
  value: HarnessId | undefined;
  onChange: (id: HarnessId) => void;
}) {
  const { t } = useTranslation();
  const favorites = useAppStore((state) => state.favorites);
  const drift = useAppStore((state) => state.drift);
  const doctor = useAppStore((state) => state.doctor);

  return (
    <TabList
      label={t('nav.switchHarness')}
      idPrefix="harness"
      orientation="vertical"
      items={harnesses}
      value={value}
      onChange={onChange}
      className="flex gap-1.5 overflow-x-auto border-b bg-card/50 p-2.5 xl:sticky xl:top-14 xl:h-[calc(100dvh-56px)] xl:flex-col xl:self-start xl:overflow-x-visible xl:overflow-y-auto xl:border-b-0 xl:border-r xl:p-3"
      tabClassName="min-w-[11.5rem] gap-2.5 px-2.5 py-2 xl:min-w-0 xl:w-full"
    >
      {(harness, selected) => {
        const activeLabel = harness.active?.official
          ? t('harness.official')
          : (profileDisplayName(
              harness.profiles.find((profile) => profile.name === harness.active?.name),
              favorites,
            ) ??
            harness.active?.name ??
            null);
        const driftReport = drift?.find((entry) => entry.harness === harness.id);
        const doctorReport = doctor?.find((entry) => entry.harness === harness.id);
        const hasError =
          doctorReport?.checks.some((check) => check.status === 'error') ||
          (driftReport?.active &&
            (driftReport.status === 'invalid' || driftReport.status === 'missing'));
        const hasWarning =
          doctorReport?.checks.some((check) => check.status === 'warn') ||
          (driftReport?.active && driftReport.status === 'drifted') ||
          favorites?.some((fav) =>
            fav.references.some((ref) => ref.harness === harness.id && ref.needsUpdate),
          );
        const dotColor = hasError
          ? 'bg-destructive'
          : hasWarning
            ? 'bg-amber-500'
            : activeLabel !== null
              ? 'bg-emerald-500'
              : 'bg-muted-foreground/30';

        return (
          <>
            <span
              className={cn(
                'relative flex size-8 shrink-0 items-center justify-center rounded-lg border bg-card',
                selected ? 'border-primary/30' : 'border-border',
              )}
            >
              <HarnessIcon id={harness.id} />
              <span
                aria-hidden
                className={cn(
                  'absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-card',
                  dotColor,
                )}
              />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium text-current">
                {harness.label}
              </span>
              <span className="mt-0.5 block truncate font-mono text-[11px] text-muted-foreground">
                {activeLabel === null
                  ? t('harness.currentInactive')
                  : t('harness.current', { name: activeLabel })}
              </span>
            </span>
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
              {profileGroups(harness).length}
            </span>
          </>
        );
      }}
    </TabList>
  );
}
