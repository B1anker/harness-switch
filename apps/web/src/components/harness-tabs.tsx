import { HARNESS_IDS, type HarnessId, type HarnessSummary } from '@seaveyon/harness-switch-shared';
import { ChevronDown, ChevronRight, Eye, EyeOff, Pin } from 'lucide-react';
import { type KeyboardEvent, useEffect, useState } from 'react';
import { z } from 'zod';
import { HarnessIcon } from '@/components/harness-icon';
import { panelId, tabId } from '@/components/ui/tabs';
import { useTranslation } from '@/lib/i18n';
import { profileDisplayName, profileGroups } from '@/lib/profile-groups';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/stores/app-store';

const STORAGE_KEY = 'hsw:sidebar-tools:v1';

const sidebarPrefsSchema = z.object({
  pinned: z.array(z.enum(HARNESS_IDS)).default([]),
  hidden: z.array(z.enum(HARNESS_IDS)).default([]),
});

type SidebarPrefs = z.infer<typeof sidebarPrefsSchema>;

function readSidebarPrefs(): SidebarPrefs {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { pinned: [], hidden: [] };
    }
    const parsed = sidebarPrefsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : { pinned: [], hidden: [] };
  } catch {
    return { pinned: [], hidden: [] };
  }
}

function writeSidebarPrefs(prefs: SidebarPrefs): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or private-mode failures.
  }
}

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
  const [prefs, setPrefs] = useState<SidebarPrefs>(() => readSidebarPrefs());
  const [showHidden, setShowHidden] = useState(false);

  useEffect(() => {
    writeSidebarPrefs(prefs);
  }, [prefs]);

  const hiddenSet = new Set(prefs.hidden);
  const pinnedIndex = new Map(prefs.pinned.map((id, index) => [id, index]));

  const visibleHarnesses = harnesses
    .filter((item) => !hiddenSet.has(item.id))
    .sort((left, right) => {
      const leftPin = pinnedIndex.get(left.id);
      const rightPin = pinnedIndex.get(right.id);
      if (leftPin !== undefined && rightPin !== undefined) {
        return leftPin - rightPin;
      }
      if (leftPin !== undefined) {
        return -1;
      }
      if (rightPin !== undefined) {
        return 1;
      }
      return 0;
    });

  const hiddenHarnesses = harnesses.filter((item) => hiddenSet.has(item.id));
  const hiddenExpanded = showHidden || Boolean(value && hiddenSet.has(value));
  const orderedTabs = hiddenExpanded ? [...visibleHarnesses, ...hiddenHarnesses] : visibleHarnesses;

  function togglePin(id: HarnessId) {
    setPrefs((current) => {
      const exists = current.pinned.includes(id);
      return {
        pinned: exists ? current.pinned.filter((entry) => entry !== id) : [...current.pinned, id],
        hidden: current.hidden.filter((entry) => entry !== id),
      };
    });
  }

  function hideHarness(id: HarnessId) {
    if (visibleHarnesses.length <= 1 && !hiddenSet.has(id)) {
      return;
    }
    setPrefs((current) => ({
      pinned: current.pinned.filter((entry) => entry !== id),
      hidden: current.hidden.includes(id) ? current.hidden : [...current.hidden, id],
    }));
    if (value === id) {
      const next = visibleHarnesses.find((item) => item.id !== id);
      if (next) {
        onChange(next.id);
      }
    }
  }

  function restoreHarness(id: HarnessId) {
    setPrefs((current) => ({
      ...current,
      hidden: current.hidden.filter((entry) => entry !== id),
    }));
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, currentId: HarnessId) {
    const index = orderedTabs.findIndex((item) => item.id === currentId);
    if (index < 0 || orderedTabs.length === 0) {
      return;
    }
    let nextIndex: number | null = null;
    if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = orderedTabs.length - 1;
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (index + 1) % orderedTabs.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (index - 1 + orderedTabs.length) % orderedTabs.length;
    }
    if (nextIndex === null) {
      return;
    }
    event.preventDefault();
    const target = orderedTabs[nextIndex];
    if (!target) {
      return;
    }
    onChange(target.id);
    document.getElementById(tabId('harness', target.id))?.focus();
  }

  function renderHarnessRow(harness: HarnessSummary, isHidden: boolean) {
    const selected = harness.id === value;
    const isPinned = pinnedIndex.has(harness.id);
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
      <div key={harness.id} className="group/row relative flex shrink-0 items-center xl:w-full">
        <button
          type="button"
          role="tab"
          id={tabId('harness', harness.id)}
          aria-controls={panelId('harness', harness.id)}
          aria-selected={selected}
          tabIndex={selected ? 0 : -1}
          onClick={() => onChange(harness.id)}
          onKeyDown={(event) => onTabKeyDown(event, harness.id)}
          className={cn(
            'relative flex min-w-[11.5rem] shrink-0 cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-[color,background-color,box-shadow] duration-150 xl:min-w-0 xl:w-full',
            selected
              ? 'bg-card text-foreground shadow-[0_1px_2px_rgb(0_0_0/0.05)] ring-1 ring-border/80 before:absolute before:inset-y-2 before:left-0 before:w-[3px] before:rounded-r-full before:bg-primary'
              : 'text-muted-foreground hover:bg-muted/75 hover:text-foreground',
            isHidden && !selected && 'opacity-75',
          )}
        >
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
            <span className="flex items-center gap-1">
              <span className="truncate text-[13px] font-medium text-current">{harness.label}</span>
              {isPinned ? <Pin className="size-3 shrink-0 text-primary/80" aria-hidden /> : null}
            </span>
            <span className="mt-0.5 block truncate font-mono text-[11px] text-muted-foreground">
              {activeLabel === null ? t('harness.inactive') : activeLabel}
            </span>
          </span>
          {profileGroups(harness).length > 0 ? (
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground transition-opacity xl:group-focus-within/row:opacity-0 xl:group-hover/row:opacity-0">
              {profileGroups(harness).length}
            </span>
          ) : null}
        </button>

        <div className="pointer-events-none absolute right-1.5 flex items-center gap-0.5 rounded-md bg-card/95 p-0.5 opacity-0 shadow-sm ring-1 ring-border/70 transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover/row:pointer-events-auto group-hover/row:opacity-100">
          {isHidden ? (
            <button
              type="button"
              aria-label={t('nav.showTool', { name: harness.label })}
              title={t('nav.showTool', { name: harness.label })}
              onClick={() => restoreHarness(harness.id)}
              className="flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Eye className="size-3.5" />
            </button>
          ) : (
            <>
              <button
                type="button"
                aria-pressed={isPinned}
                aria-label={t(isPinned ? 'nav.unpinTool' : 'nav.pinTool', { name: harness.label })}
                title={t(isPinned ? 'nav.unpinTool' : 'nav.pinTool', { name: harness.label })}
                onClick={() => togglePin(harness.id)}
                className={cn(
                  'flex size-6 cursor-pointer items-center justify-center rounded hover:bg-accent',
                  isPinned ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <Pin className="size-3.5" />
              </button>
              {visibleHarnesses.length > 1 ? (
                <button
                  type="button"
                  aria-label={t('nav.hideTool', { name: harness.label })}
                  title={t('nav.hideTool', { name: harness.label })}
                  onClick={() => hideHarness(harness.id)}
                  className="flex size-6 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <EyeOff className="size-3.5" />
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>
    );
  }

  const activeCount = harnesses.filter((item) => item.active !== null).length;

  return (
    <div
      role="tablist"
      aria-label={t('nav.switchHarness')}
      aria-orientation="vertical"
      className="flex gap-1.5 overflow-x-auto border-b bg-card/75 p-2.5 xl:sticky xl:top-14 xl:h-[calc(100dvh-56px)] xl:flex-col xl:self-start xl:overflow-x-visible xl:overflow-y-auto xl:border-b-0 xl:border-r xl:p-3"
    >
      <div className="hidden items-center justify-between px-2.5 pb-1.5 pt-0.5 xl:flex">
        <span className="text-[11px] font-semibold tracking-wide text-muted-foreground">
          {t('nav.toolsHeader')}
        </span>
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground/80">
          {t('nav.activeToolsCount', { active: activeCount, total: harnesses.length })}
        </span>
      </div>
      {visibleHarnesses.map((harness) => renderHarnessRow(harness, false))}

      {hiddenHarnesses.length > 0 ? (
        <div className="flex shrink-0 items-center gap-1.5 xl:mt-2 xl:w-full xl:flex-col xl:items-stretch xl:border-t xl:pt-2">
          <button
            type="button"
            aria-expanded={hiddenExpanded}
            onClick={() => setShowHidden((current) => !current)}
            className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground xl:w-full"
          >
            {hiddenExpanded ? (
              <ChevronDown className="size-3.5 shrink-0" />
            ) : (
              <ChevronRight className="size-3.5 shrink-0" />
            )}
            <span>{t('nav.hiddenTools', { count: hiddenHarnesses.length })}</span>
          </button>
          {hiddenExpanded ? (
            <div className="flex gap-1.5 xl:flex-col xl:gap-1">
              {hiddenHarnesses.map((harness) => renderHarnessRow(harness, true))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
