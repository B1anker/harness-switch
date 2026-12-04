import type { BackupFileDetail } from '@seaveyon/harness-switch-shared';
import { Component, lazy, type ReactNode, Suspense, useId, useState } from 'react';
import { Badge } from '@/components/ui/badge';
import { TabList, TabPanel } from '@/components/ui/tabs';
import { useTranslation } from '@/lib/i18n';

const PierreFileDiff = lazy(async () => {
  const mod = await import('./pierre-file-diff');
  return { default: mod.PierreFileDiff };
});

export type ChangeKind = 'delete' | 'create' | 'replace' | 'same';

export type DiffFileItem = BackupFileDetail & {
  label?: string;
  displayPath?: string;
};

export function changeKind(file: BackupFileDetail): ChangeKind {
  if (file.content === null && file.currentContent === null) {
    return 'same';
  }
  if (file.content === null) {
    return 'delete';
  }
  if (file.currentContent === null) {
    return 'create';
  }
  return file.content === file.currentContent ? 'same' : 'replace';
}

export function ConfigDiffs({
  files,
  intent = 'restore',
  collapseUnchanged = false,
}: {
  files: DiffFileItem[];
  intent?: 'restore' | 'apply';
  collapseUnchanged?: boolean;
}) {
  const { t } = useTranslation();
  const idPrefix = useId();
  const defaultPath = files.find((file) => changeKind(file) !== 'same')?.path ?? files[0]?.path;
  const [selectedPath, setSelectedPath] = useState(defaultPath);

  if (files.length === 0) {
    return null;
  }
  if (files.length === 1) {
    return (
      <ConfigFileDiff
        file={files[0]!}
        intent={intent}
        collapseUnchanged={collapseUnchanged}
        showBadge
      />
    );
  }

  const labels = tabLabels(files);
  const active =
    files.find((file) => file.path === selectedPath) ??
    files.find((file) => changeKind(file) !== 'same') ??
    files[0]!;

  return (
    <div className="space-y-2.5">
      <TabList
        label={t('favorites.changedFiles')}
        idPrefix={idPrefix}
        items={files.map((file, index) => ({
          id: file.path,
          file,
          tabLabel: labels[index]!,
        }))}
        value={active.path}
        onChange={setSelectedPath}
        className="flex gap-1.5 overflow-x-auto pb-1"
        tabClassName="gap-2 rounded-lg px-3 py-1.5 text-xs font-medium"
      >
        {(item) => (
          <>
            <span className="font-mono">{item.tabLabel}</span>
            <Badge variant="secondary" className="px-1.5 py-0 text-[11px]">
              {t(`diff.${changeKind(item.file)}`)}
            </Badge>
          </>
        )}
      </TabList>
      <TabPanel idPrefix={idPrefix} value={active.path}>
        <ConfigFileDiff
          key={active.path}
          file={active}
          intent={intent}
          collapseUnchanged={collapseUnchanged}
          showBadge={false}
        />
      </TabPanel>
    </div>
  );
}

function tabLabels(files: DiffFileItem[]): string[] {
  const short = files.map((file) => {
    if (file.label) {
      return file.label;
    }
    const normalized = file.path.replaceAll('\\', '/');
    if (!normalized.startsWith('/') && !/^[a-zA-Z]:\//.test(normalized)) {
      return file.path;
    }
    const slash = normalized.lastIndexOf('/');
    return slash >= 0 ? normalized.slice(slash + 1) : file.path;
  });
  return short.map((name, index) => {
    if (short.filter((candidate) => candidate === name).length === 1) {
      return name;
    }
    const normalized = files[index]!.path.replaceAll('\\', '/');
    const parts = normalized.split('/').filter(Boolean);
    return parts.length >= 2 ? `${parts.at(-2)}/${parts.at(-1)}` : files[index]!.path;
  });
}

function ConfigFileDiff({
  file,
  intent,
  collapseUnchanged,
  showBadge,
}: {
  file: DiffFileItem;
  intent: 'restore' | 'apply';
  collapseUnchanged: boolean;
  showBadge: boolean;
}) {
  const { t } = useTranslation();
  const kind = changeKind(file);
  const shownPath = file.displayPath ?? file.path;
  return (
    <div className="overflow-hidden rounded-xl border">
      <div className="flex items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2">
        <p className="min-w-0 break-all font-mono text-xs" title={shownPath}>
          {shownPath}
        </p>
        {showBadge ? <Badge variant="secondary">{t(`diff.${kind}`)}</Badge> : null}
      </div>
      <DiffErrorBoundary fallback={<PlainFileDiff file={file} intent={intent} />}>
        <Suspense
          fallback={
            <p className="px-3 py-4 text-sm text-muted-foreground">{t('diff.rendering')}</p>
          }
        >
          <PierreFileDiff file={file} collapseUnchanged={collapseUnchanged} />
        </Suspense>
      </DiffErrorBoundary>
    </div>
  );
}

function PlainFileDiff({ file, intent }: { file: BackupFileDetail; intent: 'restore' | 'apply' }) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-2 p-3 font-mono text-xs">
      <pre className="whitespace-pre-wrap text-red-400/90">
        {file.currentContent ?? t('diff.absent')}
      </pre>
      <p className="font-sans text-muted-foreground">
        {t(intent === 'apply' ? 'favorites.after' : 'diff.afterRestore')}
      </p>
      <pre className="whitespace-pre-wrap text-emerald-400/90">
        {file.content ?? t(intent === 'apply' ? 'diff.absent' : 'diff.deletedAfterRestore')}
      </pre>
    </div>
  );
}

type BoundaryProps = {
  children: ReactNode;
  fallback: ReactNode;
};

type BoundaryState = {
  failed: boolean;
};

class DiffErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { failed: false };

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
