import { ChevronDown, ChevronRight, Loader2 } from 'lucide-react';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useTranslation } from '@/lib/i18n';
import { lineText, specText } from '@/lib/messages';
import { ConnectionSection } from './connection-section';
import { ExtraField } from './extra-field';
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

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] w-[calc(100vw-2rem)] overflow-hidden p-0 sm:max-w-[1120px]">
        <form onSubmit={form.onSubmit} noValidate className="flex max-h-[92vh] min-h-0 flex-col">
          <DialogHeader className="shrink-0 border-b bg-card px-6 py-5 pr-12">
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
            <DialogDescription>
              {t('profile.intro', {
                targets: harness.targets
                  .map((target) => specText(t, target.labelCode, target.label))
                  .join(t('common.listSeparator')),
              })}
              {harness.mode === 'additive' ? t('profile.additiveNote') : ''}
            </DialogDescription>
          </DialogHeader>

          <div
            data-slot="profile-dialog-scroll"
            className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-5"
          >
            {form.dshProviderTypeField && !(form.isEdit && form.isDshOfficial) ? (
              <ExtraField
                field={form.dshProviderTypeField}
                value={form.extras.providerType ?? 'custom'}
                onChange={form.setProviderType}
              />
            ) : null}
            <ConnectionSection harness={harness} form={form} />
            <ProfileFields harness={harness} form={form} />
            <AdvancedFiles form={form} />
            {form.error ? <Alert>{lineText(t, form.error)}</Alert> : null}
          </div>

          <DialogFooter className="shrink-0 border-t bg-card px-6 py-4">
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
