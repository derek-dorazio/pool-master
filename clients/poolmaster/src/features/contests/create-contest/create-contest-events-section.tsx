import { useQuery } from '@tanstack/react-query';
import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { Heading, Notice, QueryState, Stack, Text, formatDateDisplay, formatNumber, useDisplayPreferences } from '@/features/shared/ui';
import { listContestEventsOptions, type ContestEventListResponse, type CreateContestMenuLeagueDto } from '@/lib/api';
import { asOfRead, timedRead } from '@/lib/timed-read';
import { ContestEventTile } from '../components';

interface CreateContestEventsSectionProps {
  leagueCode: string;
  leagueId: string;
  /** The sport league whose events are listed. */
  sportLeague: Pick<CreateContestMenuLeagueDto, 'name' | 'sportLeagueId'>;
  /** The contest template the page's link carries on to Set up; left out for none. */
  templateId?: string;
}

/**
 * The events of one sport league a contest can be set up on: those ready now, then those coming
 * soon, as the API groups and orders them. It is read again when the API says an event joins them.
 */
export function CreateContestEventsSection({ leagueCode, leagueId, sportLeague, templateId }: CreateContestEventsSectionProps) {
  const eventsQuery = useQuery(timedRead(listContestEventsOptions({ path: { id: leagueId, sportLeagueId: sportLeague.sportLeagueId } })));
  return (
    <QueryState
      error={displayString('page.contests.createLoadEventsFailed', { events: displayString('page.contests.createListEvents', { league: sportLeague.name }) })}
      loading={displayString('page.contests.createLoadingEvents')}
      query={eventsQuery}
      size="tile"
      testId="create-contest-events"
    >
      {(list) => (list.groups.length === 0 ? <NoEventsNotice league={sportLeague.name} list={list} /> : (
        <Stack gap="section">
          {list.groups.map(({ events, group }) => (
            <Stack gap="normal" key={group} testId={`create-contest-group-${group}`}>
              <Heading level={2} variant="eyebrow">{enumLabel('ContestEventGroup', group)}</Heading>
              <Stack gap="tight">
                {events.map((event) => <ContestEventTile asOf={asOfRead(eventsQuery)} event={event} group={group} key={event.sportEventId} leagueCode={leagueCode} templateId={templateId} />)}
              </Stack>
            </Stack>
          ))}
        </Stack>
      ))}
    </QueryState>
  );
}

/** Nothing to set up on yet: when an event shows here, and the next one's date when the list knows it (#3977). */
function NoEventsNotice({ league, list: { comingSoonWithinWeeks, nextLaterStartDate } }: { league: string; list: ContestEventListResponse }) {
  const displayPreferences = useDisplayPreferences();
  const weeks = formatNumber(comingSoonWithinWeeks, displayPreferences.locale);
  return (
    <Notice data-testid="create-contest-no-events" title={displayString('page.contests.createListEmpty', { league, weeks })} tone="info">
      {nextLaterStartDate === null ? null : (
        <Text as="p" data-testid="create-contest-next-event">
          {displayString('page.contests.createListEmptyNext', { league, date: formatDateDisplay(nextLaterStartDate, displayPreferences) })}
        </Text>
      )}
      <Text as="p">{displayString('page.contests.createListEmptyHelp', { weeks })}</Text>
    </Notice>
  );
}
