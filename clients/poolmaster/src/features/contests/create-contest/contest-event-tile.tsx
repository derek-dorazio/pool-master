import { CircleCheck } from 'lucide-react';
import { Link } from 'react-router';
import { formatContestTypeName } from '@poolmaster/contract';
import { displayString, eventNameLabel } from '@poolmaster/contract/display-strings';
import type { ContestEventDto } from '@/lib/api';
import { FormatIllustration } from '@/features/contest-types/illustrations';
import { buildLeagueAdminContestPath, buildLeagueAdminContestSetupPath, buildLeagueAdminContestsPath } from '@/features/leagues/league-routing';
import { Text, Tile, formatDateDisplay, useDisplayPreferences } from '@/features/shared/ui';
import { formatEventStartsIn } from '../contest-readiness';

type ListedContestType = ContestEventDto['contestTypes'][number];

/**
 * Where one contest type's picture goes: Set up on that type, or the league's contest already
 * running it (#3460), or its Contests list when it runs more than one.
 */
function contestTypeTarget(leagueCode: string, event: ContestEventDto, type: ListedContestType, templateId: string | undefined) {
  const running = type.runningContestIds;
  if (running.length === 0) {
    return buildLeagueAdminContestSetupPath(leagueCode, event.sportEventId, { format: type.contestType, templateId });
  }
  const [only] = running;
  return running.length === 1 ? buildLeagueAdminContestPath(leagueCode, only) : buildLeagueAdminContestsPath(leagueCode);
}

/**
 * One event of Create contest's list (#3960): its name, when it starts and in how many days, and
 * at the far right its contest types as small How to Play pictures, which wrap under the name on
 * a narrow screen. A Coming soon event sits on the paler tile. The event opens its Set up page
 * with no format chosen; a picture opens it on that type, or, marked with a check, the contest
 * the league already runs of it.
 */
export function ContestEventTile({ event, isComingSoon, leagueCode, templateId }: { event: ContestEventDto; isComingSoon: boolean; leagueCode: string; templateId: string | undefined }) {
  const displayPreferences = useDisplayPreferences();
  const name = eventNameLabel(event);
  const testId = `create-contest-event-${event.sportEventId}`;
  return (
    <Tile className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2" data-testid={testId} padding="sm" variant={isComingSoon ? 'subtle' : 'default'}>
      <Link className="min-w-48 flex-1 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid={`${testId}-set-up`} to={buildLeagueAdminContestSetupPath(leagueCode, event.sportEventId, { templateId })}>
        <Text className="block truncate" weight="semibold">{name}</Text>
        <Text className="block" variant="caption">
          {displayString('page.contests.createListStarts', { date: formatDateDisplay(event.startDate, displayPreferences), startsIn: formatEventStartsIn(event.startDate) })}
        </Text>
      </Link>
      <ul className="flex flex-wrap items-center gap-1.5">
        {event.contestTypes.map((type) => {
          const contestType = formatContestTypeName(type.contestType);
          const running = type.runningContestIds.length;
          const label = running === 0
            ? displayString('page.contests.createListSetUpType', { contestType, event: name })
            : displayString(running === 1 ? 'page.contests.createListRunningType' : 'page.contests.createListRunningTypes', { contestType, event: name });
          return (
            <li key={type.contestType}>
              <Link
                aria-label={label}
                className="relative block overflow-hidden rounded-md border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                data-testid={`${testId}-${type.contestType}`}
                title={label}
                to={contestTypeTarget(leagueCode, event, type, templateId)}
              >
                <FormatIllustration className="h-8 w-12" contestType={type.contestType} />
                {running === 0 ? null : (
                  <Text asChild tone="primary">
                    <CircleCheck aria-hidden className="absolute right-0.5 top-0.5 rounded-full bg-background" data-testid={`${testId}-${type.contestType}-running`} size={12} />
                  </Text>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
    </Tile>
  );
}
