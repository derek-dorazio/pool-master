import { formatContestTypeName, formatParticipantCount, ContestType, type Sport, sportVocabulary } from '@poolmaster/contract';
import { eventNameLabel, displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { Link } from 'react-router';
import type { SportEventListItemDto } from '@/lib/api';
import { buildLeagueAdminPlanPath } from '@/features/leagues/league-routing';
import { describeCountsToward } from '@/features/championships/championship-year';
import {
  Chip,
  ChoiceCard,
  ErrorState,
  FormSection,
  LoadingState,
  Notice,
  SegmentedControl,
  Text,
  formatDateTimeDisplay,
  formatNumber,
  useDisplayPreferences,
} from '@/features/shared/ui';
import { formatEventStartsIn } from '../contest-readiness';
import { SquaresGamePicker } from '../squares-game-picker';
import type { useSquaresGameChoices } from '../use-squares-game-choices';

/** How the events on offer are chosen and when entries close, by format: behind the (?). */
function eventSectionHelp(contestType: ContestType, sport: Sport | null) {
  const { event, eventStart } = sportVocabulary(sport);
  if (contestType === ContestType.BRACKET) {
    return displayString('page.contests.createEventHelpBracket', { events: event.many, eventStart });
  }
  if (contestType === ContestType.PICK_EM || contestType === ContestType.SURVIVOR) {
    return displayString('page.contests.createEventHelpWeekly');
  }
  if (contestType === ContestType.SQUARES) {
    return displayString('page.contests.createEventHelpSquares', { events: event.many });
  }
  return displayString('page.contests.createEventHelp', { eventStart });
}

/**
 * The sport a contest is for, one choice per sport with a sport league still on, named by its
 * definition. Only shown when there is more than one to choose from.
 */
function SportPicker({ onChange, sports, value }: { onChange: (sport: Sport) => void; sports: readonly Sport[]; value: Sport | null }) {
  if (sports.length < 2 || value === null) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-3" data-testid="contest-sport">
      <Text variant="meta">{displayString('page.contests.createSport')}</Text>
      <SegmentedControl
        aria-label={displayString('page.contests.createSport')}
        onChange={(next) => {
          const sport = sports.find((candidate) => candidate === next);
          if (sport) {
            onChange(sport);
          }
        }}
        options={sports.map((sport) => ({
          label: enumLabel('Sport', sport),
          testId: `contest-sport-${sport}`,
          value: sport,
        }))}
        value={value}
      />
    </div>
  );
}

/** An event under way, and its next slot still to start when the API names one: "Under way · Super Bowl next". */
function underWayLabel(nextSlotName: string | null | undefined) {
  return nextSlotName ? displayString('word.underWayNext', { slot: nextSlotName }) : displayString('word.underWay');
}

/**
 * The events of the chosen sport a contest can be created on, soonest first, one card each, with
 * the formats that can still open on it (#2020). An event under way says so, and which slot is
 * next, in place of when it starts.
 */
function EventChoices({
  eventFormats,
  events,
  lockedEventIds,
  nextSlotNames,
  onSelect,
  selectedEventId,
  sport,
}: {
  /** Each event's formats that can open on it now, from the league's offerings. */
  eventFormats: ReadonlyMap<string, readonly ContestType[]>;
  events: readonly SportEventListItemDto[];
  /** Events the league's plan does not let it start a contest on (#947), shown but not chosen. */
  lockedEventIds: readonly string[];
  /** Each event's next slot still to start, as the API names it. */
  nextSlotNames: ReadonlyMap<string, string | null>;
  onSelect: (eventId: string) => void;
  selectedEventId: string;
  sport: Sport | null;
}) {
  const displayPreferences = useDisplayPreferences();
  const { participant } = sportVocabulary(sport);
  return (
    <div aria-label={displayString('page.contests.createEvent')} className="grid gap-2" role="radiogroup">
      {events.map((event) => {
        const isLocked = lockedEventIds.includes(event.id);
        return (
          <ChoiceCard
            isDisabled={isLocked}
            isSelected={event.id === selectedEventId}
            key={event.id}
            onSelect={() => onSelect(event.id)}
            testId={`contest-event-${event.id}`}
          >
            <span className="min-w-0 flex-1">
              <Text size="inherit" tone="inherit" weight="semibold">{eventNameLabel(event)}</Text>
              {event.venue ? <Text variant="caption">{` · ${event.venue}`}</Text> : null}
              <Text className="block" variant="caption">
                {event.contestEligible ? displayString('page.contests.createStarts') : displayString('page.contests.createStarted')} {formatDateTimeDisplay(event.startDate, displayPreferences)}
                {' · '}
                {formatParticipantCount(event.participantCount, participant)}
                {' · '}
                {displayString('page.contests.createTierCount', { count: event.tierCount })}
              </Text>
              <Text className="block" data-testid={`contest-event-${event.id}-formats`} variant="caption">
                {(eventFormats.get(event.id) ?? []).map((contestType) => formatContestTypeName(contestType)).join(' · ')}
              </Text>
            </span>
            <Chip>{isLocked ? displayString('page.contests.createNotInPlan') : event.contestEligible ? formatEventStartsIn(event.startDate) : underWayLabel(nextSlotNames.get(event.id))}</Chip>
          </ChoiceCard>
        );
      })}
    </div>
  );
}

/**
 * Create contest, step 1: the sport and the event the contest runs on, the plan's sports
 * leagues a year when it caps them, and a squares contest's game.
 */
export function CreateContestEventSection({
  contestEvents,
  eventFormats,
  eventsQuery,
  leagueCode,
  lockedEventIds,
  nextSlotNames,
  onChooseEvent,
  onSelectSport,
  onSquaresGameChange,
  offeredSports,
  selectedEvent,
  contestType,
  sport,
  sportEventId,
  sportEventRoundMatchGameId,
  sportLeagueCap,
  sportLeaguesUsedThisYear,
  squaresGames,
}: {
  contestEvents: readonly SportEventListItemDto[];
  /** Each event's formats that can open on it now, from the league's offerings (#2020). */
  eventFormats: ReadonlyMap<string, readonly ContestType[]>;
  eventsQuery: { isError: boolean; isLoading: boolean; refetch: () => unknown };
  leagueCode: string;
  lockedEventIds: readonly string[];
  /** Each event's next slot still to start, as the API names it. */
  nextSlotNames: ReadonlyMap<string, string | null>;
  onChooseEvent: (eventId: string) => void;
  onSelectSport: (sport: Sport) => void;
  onSquaresGameChange: (sportEventRoundMatchGameId: string) => void;
  /** The sports a contest can be made in: each with a sport league still on. */
  offeredSports: readonly Sport[];
  selectedEvent: SportEventListItemDto | null;
  contestType: ContestType;
  /** The contest's sport, or null while none is on offer. */
  sport: Sport | null;
  sportEventId: string;
  sportEventRoundMatchGameId: string;
  /** The plan's sports leagues a year (#947), or null when it has no cap. */
  sportLeagueCap: number | null;
  /** How many of them the chosen event's year already uses. */
  sportLeaguesUsedThisYear: number;
  squaresGames: ReturnType<typeof useSquaresGameChoices>;
}) {
  const { locale } = useDisplayPreferences();
  // "golf events", or plain "events" while no sport is on offer.
  const sportEvents = sport === null ? displayString('page.contests.createEvents') : displayString('page.contests.createSportEvents', { sport: enumLabel('Sport', sport).toLowerCase() });
  return (
    <FormSection help={eventSectionHelp(contestType, sport)} step={1} testId="create-contest-event" title={displayString('page.contests.createEvent')}>
      <SportPicker onChange={onSelectSport} sports={offeredSports} value={sport} />
      {eventsQuery.isLoading ? (
        <LoadingState body={displayString('page.contests.createLoadingEvents')} rows={3} testId="create-contest-events-loading" />
      ) : eventsQuery.isError ? (
        <ErrorState
          body={displayString('page.contests.createLoadEventsFailed', { events: sportEvents })}
          onRetry={() => void eventsQuery.refetch()}
          testId="create-contest-events-error"
        />
      ) : !contestEvents.length ? (
        // No released, unstarted event with a field: nothing to build a contest on yet (#431).
        <Notice
          data-testid="create-contest-no-events"
          title={displayString('page.contests.createNoEvents', { events: sportEvents })}
          tone="warning"
        >
          {displayString('page.contests.createNoEventsHelp', { event: sportVocabulary(sport).event.one })}
        </Notice>
      ) : (
        <EventChoices
          eventFormats={eventFormats}
          events={contestEvents}
          lockedEventIds={lockedEventIds}
          nextSlotNames={nextSlotNames}
          onSelect={onChooseEvent}
          selectedEventId={sportEventId}
          sport={sport}
        />
      )}
      {selectedEvent ? (
        <Text as="p" data-testid="create-contest-championship-year" variant="meta">
          {displayString('page.contests.createCountsToward', { countsToward: describeCountsToward(selectedEvent.championshipYear) })}
        </Text>
      ) : null}
      {sportLeagueCap !== null && selectedEvent ? (
        <Text as="p" data-testid="create-contest-sport-leagues-used" variant="meta">
          {displayString('page.contests.createSportLeaguesUsed', { year: selectedEvent.championshipYear, used: formatNumber(sportLeaguesUsedThisYear, locale), cap: formatNumber(sportLeagueCap, locale) })}
        </Text>
      ) : null}
      {sportLeagueCap !== null && lockedEventIds.length ? (
        <Notice data-testid="create-contest-sport-leagues-locked">
          {displayString('page.contests.createSportLeaguesLocked', { count: sportLeagueCap })}
          {' '}
          <Link className="underline" data-testid="create-contest-plan-link" to={buildLeagueAdminPlanPath(leagueCode)}>
            {displayString('page.contests.createChangePlan')}
          </Link>
        </Notice>
      ) : null}
      {contestType === ContestType.SQUARES && selectedEvent ? (
        <SquaresGamePicker
          choices={squaresGames}
          event={selectedEvent}
          onChange={onSquaresGameChange}
          value={sportEventRoundMatchGameId}
        />
      ) : null}
    </FormSection>
  );
}
