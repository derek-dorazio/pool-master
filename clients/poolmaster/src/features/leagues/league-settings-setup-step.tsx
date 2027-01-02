import { displayString } from '@poolmaster/contract/display-strings';
import { LeagueSetupStep } from '@poolmaster/contract';
import { actionOf, Notice } from '@/features/shared/ui';
import { confirmSetupSettingsWrite, useLeagueSetupGuideQuery } from './components';

/**
 * The setup guide's settings step on League settings (#2705): while the guide shows and the step
 * is not done, a note to look the settings over and a Looks good that marks it done. The settings
 * themselves stay on this page; nothing here repeats them.
 */
export function LeagueSettingsSetupStep({ leagueId }: { leagueId: string }) {
  const guide = useLeagueSetupGuideQuery(leagueId, { enabled: true }).data;
  const settingsStep = guide?.steps.find((step) => step.step === LeagueSetupStep.REVIEW_SETTINGS);
  if (!guide?.isShown || !settingsStep || settingsStep.isDone) {
    return null;
  }

  return (
    <Notice
      action={actionOf.runs({
        action: { write: confirmSetupSettingsWrite, request: { path: { id: leagueId } } },
        label: displayString('page.setupGuide.looksGood'),
        testId: 'league-settings-looks-good',
      })}
      data-testid="league-settings-setup-step"
      title={displayString('page.setupGuide.settingsNoticeTitle')}
      tone="info"
    >
      {displayString('page.setupGuide.settingsNoticeBody')}
    </Notice>
  );
}
