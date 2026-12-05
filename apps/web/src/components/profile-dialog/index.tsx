import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { SegmentedControl } from '@/components/ui/tabs';
import { useTranslation } from '@/lib/i18n';
import { fieldText, lineText } from '@/lib/messages';
import { cn } from '@/lib/utils';
import { ConnectionSection } from './connection-section';
import { ProfileFields } from './profile-fields';
import { RawEditor } from './raw-editor';
import { type ProfileForm, useProfileForm } from './use-profile-form';

type ProfileDialogProps = {
  harness: ProfileForm['harness'];
  /** null creates a new profile; otherwise the profile being edited. */
  profile: ProfileForm['profile'];
  /** An existing profile used to prefill a new, independently editable profile. */
  copySource?: ProfileForm['copySource'];
  onOpenChange: (open: boolean) => void;
};

export function ProfileDialog({
  harness,
  profile,
  copySource = null,
  onOpenChange,
}: ProfileDialogProps) {
  const { t } = useTranslation();
  const form = useProfileForm({ harness, profile, copySource, onOpenChange });
  const wideDialog = (harness.id === 'claude' && !form.isClaudeListMode) || form.advanced;

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent
        aria-describedby={undefined}
        className={cn(
          'max-h-[92vh] w-[calc(100vw-2rem)] overflow-hidden p-0',
          wideDialog ? 'sm:max-w-4xl' : 'sm:max-w-[720px]',
        )}
      >
        <form onSubmit={form.onSubmit} noValidate className="flex max-h-[92vh] min-h-0 flex-col">
          <DialogHeader className="shrink-0 border-b bg-card px-5 py-4 pr-12">
            <DialogTitle>
              {profile
                ? t('profile.editTitle', { harness: harness.label, profile: profile.name })
                : form.isCopy
                  ? t('profile.copyTitle', {
                      harness: harness.label,
                      profile: copySource?.name ?? '',
                    })
                  : t('profile.createTitle', { harness: harness.label })}
            </DialogTitle>
          </DialogHeader>

          <div
            data-slot="profile-dialog-scroll"
            className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-4 [&>*]:shrink-0"
          >
            {form.dshProviderTypeField && !(form.isEdit && form.isDshOfficial) ? (
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <Label className="text-sm font-semibold">
                  {fieldText(
                    t,
                    form.dshProviderTypeField.labelCode,
                    form.dshProviderTypeField.params,
                  )}
                </Label>
                <div
                  role="group"
                  aria-label={fieldText(
                    t,
                    form.dshProviderTypeField.labelCode,
                    form.dshProviderTypeField.params,
                  )}
                  className="w-full sm:ml-auto sm:w-auto"
                >
                  <SegmentedControl
                    options={(form.dshProviderTypeField.options ?? []).map(
                      (option) => option.value,
                    )}
                    value={form.extras.providerType ?? 'custom'}
                    onChange={form.setProviderType}
                    className="p-0.5"
                    buttonClassName="px-3 py-1 text-xs"
                  >
                    {(value) => {
                      const option = form.dshProviderTypeField?.options?.find(
                        (item) => item.value === value,
                      );
                      return option?.labelCode ? t(option.labelCode) : value;
                    }}
                  </SegmentedControl>
                </div>
              </div>
            ) : null}
            {form.claudeModelModeField ? (
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <Label className="text-sm font-semibold">
                  {fieldText(
                    t,
                    form.claudeModelModeField.labelCode,
                    form.claudeModelModeField.params,
                  )}
                </Label>
                <div
                  role="group"
                  aria-label={fieldText(
                    t,
                    form.claudeModelModeField.labelCode,
                    form.claudeModelModeField.params,
                  )}
                  className="w-full sm:ml-auto sm:w-auto"
                >
                  <SegmentedControl
                    options={(form.claudeModelModeField.options ?? []).map(
                      (option) => option.value,
                    )}
                    value={form.extras.modelMode === 'tiers' ? 'tiers' : 'list'}
                    onChange={(value) => form.setExtra('modelMode', value)}
                    className="p-0.5"
                    buttonClassName="px-3 py-1 text-xs"
                  >
                    {(value) => {
                      const option = form.claudeModelModeField?.options?.find(
                        (item) => item.value === value,
                      );
                      return option?.labelCode ? t(option.labelCode) : value;
                    }}
                  </SegmentedControl>
                </div>
              </div>
            ) : null}
            <ConnectionSection harness={harness} form={form} />
            <ProfileFields harness={harness} form={form} />
            <AdvancedFiles form={form} />
            {form.error ? <Alert>{lineText(t, form.error)}</Alert> : null}
          </div>

          <DialogFooter className="shrink-0 border-t bg-card px-5 py-3.5">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            {!form.isDshOfficial ? (
              <Button
                type="button"
                variant="outline"
                title={t('probe.completionHint')}
                onClick={() => void form.probe.run(true)}
                disabled={form.probe.pending}
              >
                {form.probe.pending && form.probe.action === 'completion' ? (
                  <Loader2 className="animate-spin" />
                ) : null}
                {form.probe.pending && form.probe.action === 'completion'
                  ? t('probe.testingCompletion')
                  : t('probe.completionAction')}
              </Button>
            ) : null}
            <Button type="submit" disabled={form.pending}>
              {form.pending ? t('profile.saving') : t('profile.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The generated files, which the user may take over one by one once the profile exists. */
function AdvancedFiles({ form }: { form: ProfileForm }) {
  const { t } = useTranslation();
  const takenOver = form.profile?.overriddenTargets.length ?? 0;
  return (
    <div className="rounded-xl border">
      <button
        type="button"
        onClick={form.toggleAdvanced}
        className={`flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground active:bg-accent/80 ${form.advanced ? 'rounded-t-xl' : 'rounded-xl'}`}
      >
        {form.advanced ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        {t('profile.advanced')}
        {takenOver > 0 ? <Badge variant="secondary">{t('profile.overridden')}</Badge> : null}
      </button>
      {form.advanced ? (
        <div className="space-y-4 border-t px-3 py-3">
          {form.isEdit ? (
            <RawEditor
              targets={form.targets}
              overrides={form.overrides}
              onEdit={(key, content) =>
                form.setOverrides((current) => ({ ...current, [key]: content }))
              }
              onReset={(key) => {
                form.setOverrides((current) => {
                  const next = { ...current };
                  delete next[key];
                  return next;
                });
                void form.reloadPreview();
              }}
            />
          ) : (
            <p className="text-sm text-muted-foreground">{t('profile.saveFirst')}</p>
          )}
        </div>
      ) : null}
    </div>
  );
}
