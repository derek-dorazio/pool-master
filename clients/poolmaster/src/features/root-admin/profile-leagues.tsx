import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import type { SportLeagueDto } from '@/lib/api';
import { PlainList, QueryState, Text } from '@/features/shared/ui';
import { useSportLeaguesQuery } from '@/features/contest-types/use-sport-leagues-query';
import { extractErrorMessage } from '@/lib/errors';

/**
 * The sport leagues naming a profile (#1849), by sport then name, as a profile's dialog lists
 * them: a profile any of them names can't be deleted.
 */
export function ProfileLeagues({
  names,
  testId,
}: {
  /** Whether the sport league names this profile. */
  names: (league: SportLeagueDto) => boolean;
  testId: string;
}) {
  const leaguesQuery = useSportLeaguesQuery();
  return (
    <QueryState
      error={extractErrorMessage(leaguesQuery.error, { fallback: displayString('page.rootAdmin.profilesLeaguesFailed') })}
      loading={displayString('page.rootAdmin.profilesLeaguesLoading')}
      query={leaguesQuery}
      size="inline"
      testId={`${testId}-state`}
    >
      {(leagues) => {
        // In the order the API sends them, the platform's sport league order (#3222).
        const naming = leagues.filter(names);
        if (naming.length === 0) {
          return <Text data-testid={`${testId}-none`} tone="muted">{displayString('page.rootAdmin.profilesNoLeague')}</Text>;
        }
        return (
          <PlainList
            dense
            items={naming.map((league) => (
              <span data-testid={`${testId}-${league.id}`} key={league.id}>
                <Text as="span" variant="strong">{league.name}</Text>
                <Text as="span" tone="muted">{` · ${enumLabel('Sport', league.sport)}`}</Text>
              </span>
            ))}
            marker="none"
            testId={testId}
          />
        );
      }}
    </QueryState>
  );
}
