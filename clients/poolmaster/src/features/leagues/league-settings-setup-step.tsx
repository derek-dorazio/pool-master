import { displayString } from '@poolmaster/contract/display-strings';
import { LeagueSetupStep } from '@poolmaster/contract';
import { extractErrorMessage } from '@/lib/errors';
import { Button, InlineError, Notice } from '@/features/shared/ui';
import { useWrite } from '@/lib/api-writes';
import { confirmSetupSettingsWrite, useLeagueSetupGuideQuery } from './use-league-setup-guide';

/**
 * The setup guide's settings step on League settings (#2705): while the guide shows and the step
 * is not done, a note to look the settings over and a Looks good that marks it done. The settings
 * themselves stay on this page; nothing here repeats them.
 */
export function LeagueSettingsSetupStep({ leagueId }: { leagueId: string }) {
  const guide = useLeagueSetupGuideQuery(leagueId, { enabled: true }).data;
  const confirm = useWrite(confirmSetupSettingsWrite);
  const settingsStep = guide?.steps.find((step) => step.step === LeagueSetupStep.REVIEW_SETTINGS);
  if (!guide?.isShown || !settingsStep || settingsStep.isDone) {
    return null;
  }

  return (
    <Notice data-testid="league-settings-setup-step" title={displayString('page.setupGuide.settingsNoticeTitle')} tone="info">
      <p>{displayString('page.setupGuide.settingsNoticeBody')}</p>
      <Button
        placement={{ spaceAbove: true }}
        data-testid="league-settings-looks-good"
        disabled={confirm.isPending}
        onClick={() => void confirm.run({ path: { id: leagueId } })}
        size="sm"
      >
        {displayString('page.setupGuide.looksGood')}
      </Button>
      {confirm.error !== null ? (
        <div className="mt-2">
          <InlineError testId="league-settings-looks-good-error">
            {extractErrorMessage(confirm.error, { fallback: displayString('page.setupGuide.looksGoodFailed') })}
          </InlineError>
        </div>
      ) : null}
    </Notice>
  );
}
