import { displayString } from '@poolmaster/contract/display-strings';
import { actionOf, SectionCard, SectionRow, SectionRows } from '@/features/shared/ui';

/**
 * Welcome for someone in no league yet (#2705): asks whether they are joining a league or starting
 * one. Each row's button opens the app's own dialog, the one the league menu opens: Join takes the
 * invite code from a join link (a league's own code never lets anyone in, per ux-rules §12 item 3),
 * Create league starts one, and the new league's Home then shows its setup guide.
 */
export function WelcomeFirstRun() {
  return (
    <SectionCard testId="welcome-first-run" title={displayString('page.welcome.question')}>
      <SectionRows>
        <SectionRow
          actions={actionOf.goes({ label: displayString('page.leagues.joinLeagueJoinLeague'), testId: 'welcome-join-league', to: { search: '?joinLeague=1' } })}
          facts={displayString('page.welcome.joinDescription')}
          name={displayString('page.welcome.joinLabel')}
          testId="welcome-choice-join"
        />
        <SectionRow
          actions={actionOf.goes({ label: displayString('page.leagues.createLeagueCreateLeague'), testId: 'welcome-create-league', to: { search: '?createLeague=1' } })}
          facts={displayString('page.welcome.startDescription')}
          name={displayString('page.welcome.startLabel')}
          note={displayString('page.welcome.startBody')}
          testId="welcome-choice-start"
        />
      </SectionRows>
    </SectionCard>
  );
}
