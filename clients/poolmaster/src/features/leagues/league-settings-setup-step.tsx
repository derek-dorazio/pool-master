import { displayString } from '@poolmaster/shared/display-strings';
import { LeagueSetupStep } from '@poolmaster/shared/domain';
import { extractErrorMessage } from '@/lib/errors';
import { Button, InlineError, Notice } from '@/features/shared/ui';
import { useConfirmLeagueSetupSettings, useLeagueSetupGuideQuery } from './use-league-setup-guide';

/**
 * The setup guide's settings step on League settings (#2705): while the guide shows and the step
 * is not done, a note to look the settings over and a Looks good that marks it done. The settings
 * themselves stay on this page; nothing here repeats them.
 */
export function LeagueSettingsSetupStep({ leagueId }: { leagueId: string }) {
  const guide = useLeagueSetupGuideQuery(leagueId, { enabled: true }).data;
  const confirmMutation = useConfirmLeagueSetupSettings(leagueId);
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
        disabled={confirmMutation.isPending}
        onClick={() => void confirmMutation.mutateAsync().catch(() => undefined)}
        size="sm"
      >
        {displayString('page.setupGuide.looksGood')}
      </Button>
      {confirmMutation.isError ? (
        <InlineError className="mt-2" testId="league-settings-looks-good-error">
          {extractErrorMessage(confirmMutation.error, { fallback: displayString('page.setupGuide.looksGoodFailed') })}
        </InlineError>
      ) : null}
    </Notice>
  );
}
