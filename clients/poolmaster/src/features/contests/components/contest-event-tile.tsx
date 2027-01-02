import { CircleCheck } from 'lucide-react';
import type { ComponentProps } from 'react';
import { ContestEventGroup, formatContestTypeName } from '@poolmaster/contract';
import { displayString, eventNameLabel } from '@poolmaster/contract/display-strings';
import type { ContestEventDto } from '@/lib/api';
import type { AsOf } from '@/lib/timed-read';
import { FormatIllustration } from '@/features/contest-types/components';
import { pathTo } from '@/features/app-shell/navigation/pages';
import { buildLeagueAdminContestSetupPath } from '@/features/leagues/league-routing';
import { Icon, LinkTile, Text, TextLink, Tile, TimeUntil, formatDateDisplay, useDisplayPreferences } from '@/features/shared/ui';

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
  return running.length === 1 ? pathTo('manageContest', { leagueCode, contestId: only }) : pathTo('manageContests', { leagueCode });
}

/** Each group's tile: an event still coming soon sits on the paler one. */
const GROUP_TILE: Record<ContestEventGroup, ComponentProps<typeof Tile>['variant']> = {
  [ContestEventGroup.READY]: 'default',
  [ContestEventGroup.COMING_SOON]: 'subtle',
};

interface ContestEventTileProps {
  /** When the list was answered, which the days until the start count from. */
  asOf: AsOf | null;
  event: ContestEventDto;
  /** The list's group the event stands in, as the API gives it. */
  group: ContestEventGroup;
  leagueCode: string;
  /** A contest template the page's link carries on to Set up; left out for none. */
  templateId?: string;
}

/**
 * One event of Create contest's list (#3960): its name, when it starts and in how many days, and
 * at the far right its contest types as small How to Play pictures, which wrap under the name on
 * a narrow screen. A Coming soon event sits on the paler tile. The event opens its Set up page
 * with no format chosen; a picture opens it on that type, or, marked with a check, the contest
 * the league already runs of it.
 *
 * Use it for: an event a league can set up a contest on. Do not use it for: a contest the league
 * has (`ContestRow`), or an event with nothing to set up (`SectionRow`).
 */
export function ContestEventTile({ asOf, event, group, leagueCode, templateId }: ContestEventTileProps) {
  const displayPreferences = useDisplayPreferences();
  const name = eventNameLabel(event);
  const testId = `create-contest-event-${event.sportEventId}`;
  return (
    <Tile data-testid={testId} padding="sm" variant={GROUP_TILE[group]}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <div className="min-w-48 flex-1">
          <div className="flex">
            <TextLink size="sm" testId={`${testId}-set-up`} to={buildLeagueAdminContestSetupPath(leagueCode, event.sportEventId, { templateId })} truncate weight="semibold">{name}</TextLink>
          </div>
          <Text as="p" variant="caption">
            {formatDateDisplay(event.startDate, displayPreferences)}
            <TimeUntil around={(time) => <> · {time}</>} asOf={asOf} form="days" until={event.startDate} />
          </Text>
        </div>
        <ul className="flex flex-wrap items-center gap-1.5">
          {event.contestTypes.map((type) => {
            const contestType = formatContestTypeName(type.contestType);
            const running = type.runningContestIds.length;
            const label = running === 0
              ? displayString('page.contests.createListSetUpType', { contestType, event: name })
              : displayString(running === 1 ? 'page.contests.createListRunningType' : 'page.contests.createListRunningTypes', { contestType, event: name });
            return (
              <li key={type.contestType}>
                <LinkTile label={label} padding="none" testId={`${testId}-${type.contestType}`} to={contestTypeTarget(leagueCode, event, type, templateId)}>
                  <span className="relative block overflow-hidden rounded-lg">
                    <FormatIllustration contestType={type.contestType} size="thumbnail" />
                    {running === 0 ? null : (
                      <span className="absolute right-0.5 top-0.5 rounded-full bg-background" data-testid={`${testId}-${type.contestType}-running`}>
                        <Icon icon={CircleCheck} size={12} tone="accent" />
                      </span>
                    )}
                  </span>
                </LinkTile>
              </li>
            );
          })}
        </ul>
      </div>
    </Tile>
  );
}
