import { displayString } from '@poolmaster/contract/display-strings';
import type { LeagueDto } from '@/lib/api';
import { SectionCard, SectionRow, SectionRows } from '@/features/shared/ui';
import { buildLeaguePath } from './league-routing';

/** A member's leagues on the welcome page, each linking to its home, when there is no one league to land on (#2706). */
export function WelcomeLeaguesSection({ leagues }: { leagues: LeagueDto[] }) {
  return (
    <SectionCard testId="welcome-leagues" title={displayString('page.leagues.leaguesYourLeagues')}>
      <SectionRows>
        {leagues.map((league) => (
          <SectionRow
            facts={displayString('page.leagues.homeMemberCount', { count: league.memberCount })}
            key={league.id}
            name={league.name}
            testId={`welcome-league-${league.leagueCode}`}
            to={buildLeaguePath(league.leagueCode)}
          />
        ))}
      </SectionRows>
    </SectionCard>
  );
}
