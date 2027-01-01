import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { LeagueSetupStep } from '@poolmaster/contract';
import type { LeagueSetupGuideStepDto } from '@/lib/api';
import {
  Button,
  LinkButton,
  SectionBody,
  SectionCard,
  SectionNote,
  SectionRow,
  SectionRows,
  SectionStack,
  StatusBadge,
} from '@/features/shared/ui';
import {
  buildLeagueAdminChampionshipsEditPath,
  buildLeagueAdminContestCreatePath,
  buildLeagueAdminEventEmailsEditPath,
  buildLeagueAdminInvitesPath,
  buildLeagueAdminPath,
  OPENED_FROM_SETUP_GUIDE_STATE,
} from '../league-routing';
import { dismissSetupGuideWrite, useLeagueSetupGuideQuery } from './use-league-setup-guide';

/** Where a step is done, and what its row says while it is not: navigation and words only. */
function stepScreen(step: LeagueSetupGuideStepDto['step'], leagueCode: string): { to: string; state?: typeof OPENED_FROM_SETUP_GUIDE_STATE; body: string; action: string } {
  switch (step) {
    case LeagueSetupStep.INVITE_MEMBERS:
      return { to: buildLeagueAdminInvitesPath(leagueCode), body: displayString('page.setupGuide.inviteBody'), action: displayString('page.setupGuide.inviteAction') };
    case LeagueSetupStep.CHOOSE_FAVORITES:
      return { to: buildLeagueAdminEventEmailsEditPath(leagueCode), body: displayString('page.setupGuide.favoritesBody'), action: displayString('page.setupGuide.favoritesAction') };
    case LeagueSetupStep.CHOOSE_CHAMPIONSHIPS:
      return { to: buildLeagueAdminChampionshipsEditPath(leagueCode), state: OPENED_FROM_SETUP_GUIDE_STATE, body: displayString('page.setupGuide.championshipsBody'), action: displayString('page.setupGuide.championshipsAction') };
    case LeagueSetupStep.REVIEW_SETTINGS:
      return { to: buildLeagueAdminPath(leagueCode), body: displayString('page.setupGuide.settingsBody'), action: displayString('page.setupGuide.settingsAction') };
    case LeagueSetupStep.CREATE_CONTEST:
      return { to: buildLeagueAdminContestCreatePath(leagueCode), body: displayString('page.setupGuide.contestBody'), action: displayString('page.setupGuide.contestAction') };
  }
}

/**
 * The setup guide on a new league's Home (#2705), for its commissioners only: the API's steps in
 * its order, each linking to the screen where it is done, with what made a done step done. Not a
 * modal and not a sequence: steps are done in any order. Shows only while the API says `isShown`;
 * Hide guide asks first, then dismisses it for every commissioner, for good. It reads the guide
 * itself and draws nothing while that loads or when it failed: the guide is a help, not the page.
 */
export function LeagueSetupGuideCard({ leagueCode, leagueId }: { leagueCode: string; leagueId: string }) {
  const guideQuery = useLeagueSetupGuideQuery(leagueId, { enabled: true });
  const guide = guideQuery.data;
  if (!guide?.isShown) {
    return null;
  }

  return (
    <SectionCard
      testId="league-setup-guide"
      title={displayString('page.setupGuide.title')}
      trailing={(
        <Button action={{ write: dismissSetupGuideWrite, request: { path: { id: leagueId } } }} data-testid="league-setup-guide-hide" size="sm" variant="subtle">
          {displayString('page.setupGuide.hide')}
        </Button>
      )}
    >
      <SectionStack>
        <SectionBody><SectionNote>{displayString('page.setupGuide.intro')}</SectionNote></SectionBody>
        <SectionRows>
          {guide.steps.map((step) => {
            const screen = stepScreen(step.step, leagueCode);
            return (
              <SectionRow
                aside={step.isDone ? (
                  <StatusBadge data-testid={`league-setup-step-${step.step}-done`} tone="success">{displayString('page.setupGuide.done')}</StatusBadge>
                ) : (
                  <LinkButton data-testid={`league-setup-step-${step.step}-go`} size="sm" state={screen.state} to={screen.to} variant="secondary">{screen.action}</LinkButton>
                )}
                key={step.step}
                layout="action"
                name={enumLabel('LeagueSetupStep', step.step)}
                facts={step.doneBy ? enumLabel('LeagueSetupStepDoneBy', step.doneBy) : screen.body}
                testId={`league-setup-step-${step.step}`}
              />
            );
          })}
        </SectionRows>
      </SectionStack>
    </SectionCard>
  );
}
