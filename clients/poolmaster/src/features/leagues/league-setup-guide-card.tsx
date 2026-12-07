import { displayString, enumLabel } from '@poolmaster/shared/display-strings';
import { LeagueSetupStep, LeagueSetupStepDoneBy } from '@poolmaster/shared/domain';
import { useState } from 'react';
import type { LeagueSetupGuideStepDto } from '@/lib/api';
import { extractErrorMessage } from '@/lib/errors';
import {
  Button,
  ConfirmDialog,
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
  buildLeagueAdminContestCreatePath,
  buildLeagueAdminEventEmailsEditPath,
  buildLeagueAdminInvitesPath,
  buildLeagueAdminPath,
} from './league-routing';
import { useDismissLeagueSetupGuide, useLeagueSetupGuideQuery } from './use-league-setup-guide';

/** Where a step is done, and what its row says while it is not: navigation and words only. */
function stepScreen(step: LeagueSetupGuideStepDto['step'], leagueCode: string): { to: string; body: string; action: string } {
  switch (step) {
    case LeagueSetupStep.INVITE_MEMBERS:
      return { to: buildLeagueAdminInvitesPath(leagueCode), body: displayString('page.setupGuide.inviteBody'), action: displayString('page.setupGuide.inviteAction') };
    case LeagueSetupStep.CHOOSE_FAVORITES:
      return { to: buildLeagueAdminEventEmailsEditPath(leagueCode), body: displayString('page.setupGuide.favoritesBody'), action: displayString('page.setupGuide.favoritesAction') };
    case LeagueSetupStep.CHOOSE_CHAMPIONSHIPS:
      return { to: buildLeagueAdminPath(leagueCode), body: displayString('page.setupGuide.championshipsBody'), action: displayString('page.setupGuide.championshipsAction') };
    case LeagueSetupStep.REVIEW_SETTINGS:
      return { to: buildLeagueAdminPath(leagueCode), body: displayString('page.setupGuide.settingsBody'), action: displayString('page.setupGuide.settingsAction') };
    case LeagueSetupStep.CREATE_CONTEST:
      return { to: buildLeagueAdminContestCreatePath(leagueCode), body: displayString('page.setupGuide.contestBody'), action: displayString('page.setupGuide.contestAction') };
  }
}

/** What made a done step done, as the API named it: "3 members joined", "Join link ready". */
function doneFact(step: LeagueSetupGuideStepDto): string | null {
  if (!step.doneBy) return null;
  if (step.doneBy === LeagueSetupStepDoneBy.MEMBERS_JOINED && step.count !== null) {
    return displayString('page.setupGuide.membersJoined', { count: step.count });
  }
  if (step.doneBy === LeagueSetupStepDoneBy.EMAILS_INVITED && step.count !== null) {
    return displayString('page.setupGuide.emailsInvited', { count: step.count });
  }
  if (step.doneBy === LeagueSetupStepDoneBy.FAVORITES_CHOSEN && step.count !== null) {
    return displayString('page.setupGuide.favoritesChosen', { count: step.count });
  }
  return enumLabel('LeagueSetupStepDoneBy', step.doneBy);
}

/**
 * The setup guide on a new league's Home (#2705), for its commissioners only: the API's steps in
 * its order, each linking to the screen where it is done, with what made a done step done. Not a
 * modal and not a sequence: steps are done in any order. Shows only while the API says `isShown`;
 * Hide guide dismisses it for every commissioner, for good.
 */
export function LeagueSetupGuideCard({ leagueCode, leagueId }: { leagueCode: string; leagueId: string }) {
  const guideQuery = useLeagueSetupGuideQuery(leagueId, { enabled: true });
  const dismissMutation = useDismissLeagueSetupGuide(leagueId);
  const [isConfirmingHide, setIsConfirmingHide] = useState(false);
  const guide = guideQuery.data;
  if (!guide?.isShown) {
    return null;
  }

  return (
    <SectionCard
      testId="league-setup-guide"
      title={displayString('page.setupGuide.title')}
      trailing={(
        <Button data-testid="league-setup-guide-hide" onClick={() => setIsConfirmingHide(true)} size="sm" variant="subtle">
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
                  <LinkButton data-testid={`league-setup-step-${step.step}-go`} size="sm" to={screen.to} variant="secondary">{screen.action}</LinkButton>
                )}
                key={step.step}
                layout="action"
                name={enumLabel('LeagueSetupStep', step.step)}
                facts={step.isDone ? doneFact(step) : screen.body}
                testId={`league-setup-step-${step.step}`}
              />
            );
          })}
        </SectionRows>
      </SectionStack>
      <ConfirmDialog
        confirmLabel={displayString('page.setupGuide.hideConfirm')}
        confirmTestId="league-setup-guide-hide-confirm"
        description={displayString('page.setupGuide.hideDescription')}
        error={dismissMutation.isError ? extractErrorMessage(dismissMutation.error, { fallback: displayString('page.setupGuide.hideFailed') }) : undefined}
        isPending={dismissMutation.isPending}
        onCancel={() => setIsConfirmingHide(false)}
        onConfirm={() => {
          void dismissMutation.mutateAsync().then(() => setIsConfirmingHide(false), () => undefined);
        }}
        onOpenChange={setIsConfirmingHide}
        open={isConfirmingHide}
        title={displayString('page.setupGuide.hideTitle')}
      />
    </SectionCard>
  );
}
