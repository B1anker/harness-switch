import type { ScanCandidate } from '@seaveyon/harness-switch-shared';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useTranslation } from '@/lib/i18n';

/** Per-candidate choices, keyed by candidate id. */
export type Choice = {
  selected: boolean;
  name: string;
  target: 'profile' | 'vault';
  /** Existing vault entry to link to, or '' to create a new one. */
  providerId: string;
  /** Only asked for when the tool keeps its credential outside any config file. */
  apiKey: string;
  overwrite: boolean;
};

export function defaultChoice(candidate: ScanCandidate): Choice {
  return {
    selected: false,
    name: candidate.suggestedName,
    target: candidate.matchesProvider ? 'vault' : 'profile',
    providerId: candidate.matchesProvider ?? '',
    apiKey: '',
    overwrite: false,
  };
}

type CandidateRowProps = {
  candidate: ScanCandidate;
  choice: Choice;
  providers: Array<{ id: string; name: string }>;
  onChange: (patch: Partial<Choice>) => void;
};

export function CandidateRow({ candidate, choice, providers, onChange }: CandidateRowProps) {
  const { t } = useTranslation();
  const linking = choice.target === 'vault' && choice.providerId !== '';
  const needsKey = !candidate.apiKeyPresent && !linking;

  return (
    <li className="rounded-lg border bg-background px-3 py-2.5">
      <div className="flex items-start gap-3">
        <Checkbox
          className="mt-1"
          checked={choice.selected}
          onCheckedChange={(next) => onChange({ selected: next === true })}
          aria-label={t('import.select', { name: candidate.sourceKey })}
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-mono text-sm font-medium">{candidate.sourceKey}</span>
            {candidate.orphan ? (
              <Badge
                variant="outline"
                className="border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
              >
                {t('import.orphanBadge')}
              </Badge>
            ) : null}
            {candidate.active ? <Badge>{t('import.inUse')}</Badge> : null}
            {candidate.conflictsWith ? (
              <Badge variant="secondary">{t('import.nameTaken')}</Badge>
            ) : null}
            {candidate.matchesProvider ? (
              <Badge variant="secondary">
                {t('import.matchesProvider', { name: candidate.matchesProvider })}
              </Badge>
            ) : null}
          </div>
          <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground">
            {candidate.baseUrl || t('import.noBaseUrl')}
            {candidate.model ? ` · ${candidate.model}` : ''}
            {candidate.apiKeyPresent
              ? ` · ${candidate.apiKeyPreview}`
              : ` · ${t('import.keyOutsideConfig')}`}
          </p>
          {candidate.orphan ? (
            <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
              {t('import.orphanHint')}
            </p>
          ) : null}

          {choice.selected && !candidate.orphan ? (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`name-${candidate.id}`}>{t('import.profileName')}</Label>
                <Input
                  id={`name-${candidate.id}`}
                  value={choice.name}
                  onChange={(event) => onChange({ name: event.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`target-${candidate.id}`}>{t('import.credentialTarget')}</Label>
                <Select
                  value={choice.target === 'vault' ? choice.providerId || 'new-vault' : 'profile'}
                  onValueChange={(value) =>
                    onChange(
                      value === 'profile'
                        ? { target: 'profile', providerId: '' }
                        : value === 'new-vault'
                          ? { target: 'vault', providerId: '' }
                          : { target: 'vault', providerId: value },
                    )
                  }
                >
                  <SelectTrigger id={`target-${candidate.id}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="profile">{t('import.targetProfile')}</SelectItem>
                    <SelectItem value="new-vault">{t('import.targetNewVault')}</SelectItem>
                    {providers.map((provider) => (
                      <SelectItem key={provider.id} value={provider.id}>
                        {t('import.targetExisting', { name: provider.name })}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {needsKey ? (
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor={`key-${candidate.id}`}>{t('common.apiKey')}</Label>
                  <Input
                    id={`key-${candidate.id}`}
                    type="password"
                    value={choice.apiKey}
                    placeholder={t('import.apiKeyFromEnv')}
                    onChange={(event) => onChange({ apiKey: event.target.value })}
                  />
                </div>
              ) : null}
              {candidate.conflictsWith ? (
                <label className="flex items-center gap-2 text-xs text-muted-foreground sm:col-span-2">
                  <Checkbox
                    checked={choice.overwrite}
                    onCheckedChange={(next) => onChange({ overwrite: next === true })}
                  />
                  {t('import.overwriteExisting')}
                </label>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </li>
  );
}
