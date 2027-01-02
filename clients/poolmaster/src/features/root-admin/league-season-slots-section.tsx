import { AutoReleaseCheckOutcome } from '@poolmaster/contract';
import { displayString, enumLabel, eventNameLabel, testSlotName } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { sportLeagueSeasonsQueryOptions } from '@/features/contests/use-sport-league-seasons';
import {
  EnumBadge,
  FactValue,
  Row,
  RowActionsMenu,
  SectionCard,
  SimpleTable,
  TableBody,
  TableCell,
  TableGroupRow,
  TableHead,
  TableHeaderCell,
  TableRow,
  Text,
  TextLink,
} from '@/features/shared/ui';
import type { SportLeagueDto, SportLeagueSeasonCompetitionSlotDto, SportLeagueSeasonDto } from '@/lib/api';
import { seasonPhaseRowsOf, type SeasonPhaseRow } from './league-structure-rows';
import { buildSportEventPath, buildSportEventSlotsPath } from './manage-navigation';
import { seasonSlotActions, type SeasonSlotDialogKind } from './season-slot-actions';
import { SeasonSlotDialog } from './season-slot-dialog';
import { SeasonSlotGamesDialog } from './season-slot-games-dialog';
import { SeasonSlotSeedsDialog } from './season-slot-seeds-dialog';
import { buildLeagueNeedsActionFindingsPath } from './sync-findings-links';

const TEST_ID = 'root-admin-league-season-slots';

const COLUMNS = [
  displayString('page.rootAdmin.seasonSlotsDates'),
  displayString('page.rootAdmin.leagueSlotsSlot'),
  displayString('page.rootAdmin.seasonSlotsStatus'),
  displayString('page.rootAdmin.seasonSlotsEvent'),
  displayString('page.rootAdmin.seasonSlotsIssues'),
  displayString('page.shared.dataGridActions'),
];

type League = Pick<SportLeagueDto, 'id' | 'sportUrlSegment' | 'timeZone'>;
type OpenDialog = (kind: SeasonSlotDialogKind, slot: SportLeagueSeasonCompetitionSlotDto) => void;

/** The Season on show: the one picked, else the league's current one, else its latest, which the API lists first. */
function seasonShown(seasons: readonly SportLeagueSeasonDto[], pickedId: string | null): SportLeagueSeasonDto | undefined {
  const [latest] = seasons;
  return seasons.find(({ id }) => id === pickedId) ?? seasons.find(({ isCurrent }) => isCurrent) ?? latest;
}

/**
 * The Season tab's dated list (#3409): one Season at a time, its phases in the order it plays them,
 * each phase's slots in play order with the event that covers them down their side. Everything a
 * root admin does to a slot is in its row's menu; its matches and games are the event page's.
 */
export function LeagueSeasonSlotsSection({ sportLeague }: { sportLeague: League }) {
  const [pickedId, setPickedId] = useState<string | null>(null);
  return (
    <SectionCard
      empty={{ when: (seasons) => seasons.length === 0, words: displayString('page.rootAdmin.seasonSlotsNone') }}
      failed={displayString('page.rootAdmin.seasonSlotsFailed')}
      loading={displayString('page.rootAdmin.seasonSlotsLoading')}
      reads={sportLeagueSeasonsQueryOptions(sportLeague.id)}
      testId={TEST_ID}
      title={displayString('page.rootAdmin.seasonSlotsTitle')}
      trailing={(seasons) => {
        const shown = seasonShown(seasons, pickedId);
        return shown === undefined ? undefined : {
          label: displayString('page.rootAdmin.seasonSlotsSeason'),
          onChange: setPickedId,
          options: seasons.map(({ id, name }) => ({ label: name, value: id })),
          testId: `${TEST_ID}-season`,
          value: shown.id,
        };
      }}
    >
      {(seasons) => {
        const season = seasonShown(seasons, pickedId);
        // Keyed by the Season, so another one opens with its own finished phases folded.
        return season === undefined ? null : <SeasonSlots key={season.id} season={season} sportLeague={sportLeague} />;
      }}
    </SectionCard>
  );
}

/** One Season's phases and slots, with whichever of a slot's dialogs is open. */
function SeasonSlots({ season, sportLeague }: { season: SportLeagueSeasonDto; sportLeague: League }) {
  const [opened, setOpened] = useState<{ kind: SeasonSlotDialogKind; slot: SportLeagueSeasonCompetitionSlotDto } | null>(null);
  const close = () => setOpened(null);
  return (
    <>
      <SimpleTable aria-label={displayString('page.rootAdmin.seasonSlotsTable', { season: season.name })} data-testid={`${TEST_ID}-table`}>
        <TableHead>
          <TableRow>
            {COLUMNS.map((column) => <TableHeaderCell key={column}>{column}</TableHeaderCell>)}
          </TableRow>
        </TableHead>
        {season.phases.map((phase) => (
          <PhaseRows key={phase.id} onOpen={(kind, slot) => setOpened({ kind, slot })} phase={phase} sportLeague={sportLeague} />
        ))}
      </SimpleTable>
      {opened?.kind === 'window' ? <SeasonSlotDialog onClose={close} slot={opened.slot} timeZone={sportLeague.timeZone} /> : null}
      {opened?.kind === 'seeds' ? <SeasonSlotSeedsDialog onClose={close} slot={opened.slot} /> : null}
      {opened?.kind === 'games' ? <SeasonSlotGamesDialog onClose={close} slot={opened.slot} /> : null}
    </>
  );
}

/** A phase: its heading with its status, and its slots, folded at first once the phase is over. */
function PhaseRows({ onOpen, phase, sportLeague }: { onOpen: OpenDialog; phase: SportLeagueSeasonDto['phases'][number]; sportLeague: League }) {
  const [isOpen, setIsOpen] = useState(!phase.isOver);
  const testId = `${TEST_ID}-phase-${phase.phase}`;
  const rows = seasonPhaseRowsOf(phase);
  return (
    <TableBody>
      <TableGroupRow
        colSpan={COLUMNS.length}
        isOpen={isOpen}
        label={enumLabel('LeaguePhase', phase.phase)}
        onToggle={() => setIsOpen(!isOpen)}
        status={{ enum: 'SeasonCompetitionStatus', value: phase.status }}
        testId={testId}
        toggleTestId={`${testId}-toggle`}
      />
      {isOpen && rows.length === 0 ? (
        <TableRow data-testid={`${testId}-none`}>
          <TableCell colSpan={COLUMNS.length}><Text tone="muted">{displayString('page.rootAdmin.seasonSlotsPhaseNone')}</Text></TableCell>
        </TableRow>
      ) : null}
      {isOpen ? rows.map((row) => (
        <SlotRow
          key={row.slot.id}
          namesCompetition={phase.competitions.length > 1}
          onOpen={onOpen}
          row={row}
          sportLeague={sportLeague}
        />
      )) : null}
    </TableBody>
  );
}

/** One slot: its dates, name, status and issues, the event that starts covering at its row, and its menu. */
function SlotRow({ namesCompetition, onOpen, row, sportLeague }: {
  /** Where its phase plays several competitions, so the row says which it is in. */
  namesCompetition: boolean;
  onOpen: OpenDialog;
  row: SeasonPhaseRow;
  sportLeague: League;
}) {
  const { competitionCode, eventCell, slot } = row;
  const { event, id, needsDates, openFindingCount, status, window } = slot;
  const name = testSlotName(slot);
  const testId = `root-admin-league-season-slot-${id}`;
  return (
    <TableRow data-testid={testId}>
      <TableCell note={needsDates ? { text: displayString('page.rootAdmin.seasonSlotNeedsDates'), tone: 'danger', testId: `${testId}-needs-dates` } : null}>
        {/* A slot's games date it; until the sync has matched one, its window does. */}
        <FactValue
          fact={{
            kind: 'dateRange',
            blank: displayString('page.rootAdmin.seasonSlotNoDates'),
            value: slot.startsAt === null && window !== null ? { start: window.startsAt, end: window.endsAt } : { start: slot.startsAt, end: slot.endsAt },
          }}
        />
      </TableCell>
      <TableCell note={namesCompetition ? { text: competitionCode, tone: 'muted' } : null}>
        {event === null
          ? <Text variant="strong">{name}</Text>
          : <TextLink testId={`${testId}-link`} to={buildSportEventSlotsPath(sportLeague.sportUrlSegment, event.id)} variant="strong">{name}</TextLink>}
      </TableCell>
      <TableCell><EnumBadge enum="SeasonSlotStatus" testId={`${testId}-status`} value={status} /></TableCell>
      {eventCell === null ? null : <EventCell event={event} rows={eventCell.rows} sportLeague={sportLeague} testId={`${testId}-event`} />}
      <TableCell>
        {openFindingCount === 0 ? null : (
          <TextLink testId={`${testId}-issues`} to={buildLeagueNeedsActionFindingsPath(sportLeague.id)}>
            {displayString('page.rootAdmin.seasonSlotIssues', { count: openFindingCount })}
          </TextLink>
        )}
      </TableCell>
      <TableCell align="right">
        <RowActionsMenu
          actions={seasonSlotActions(slot, (kind) => onOpen(kind, slot))}
          label={displayString('page.shared.rowActionsFor', { name })}
          testId={`${testId}-actions`}
        />
      </TableCell>
    </TableRow>
  );
}

/** What the event's line adds where its automatic release is held; a released one needs no word. */
const RELEASE_WORDS: Record<AutoReleaseCheckOutcome, 'page.rootAdmin.seasonSlotEventHeld' | 'page.rootAdmin.seasonSlotEventContests'> = {
  [AutoReleaseCheckOutcome.HELD]: 'page.rootAdmin.seasonSlotEventHeld',
  [AutoReleaseCheckOutcome.RELEASED]: 'page.rootAdmin.seasonSlotEventContests',
};

/** The event covering the slots of its rows, drawn once down their side; or that none does yet. */
function EventCell({ event, rows, sportLeague, testId }: { event: SportLeagueSeasonCompetitionSlotDto['event']; rows: number; sportLeague: League; testId: string }) {
  if (event === null) return <TableCell data-testid={testId}><Text tone="muted">{displayString('page.rootAdmin.seasonSlotNoEvent')}</Text></TableCell>;
  const { autoReleaseOutcome, contestCount, id, status } = event;
  return (
    <TableCell
      data-testid={testId}
      note={{
        text: displayString(autoReleaseOutcome === null ? 'page.rootAdmin.seasonSlotEventContests' : RELEASE_WORDS[autoReleaseOutcome], { count: contestCount }),
        tone: 'muted',
      }}
      rowSpan={rows}
    >
      <Row>
        <TextLink testId={`${testId}-link`} to={buildSportEventPath(sportLeague.sportUrlSegment, id)} variant="strong">{eventNameLabel(event)}</TextLink>
        <EnumBadge enum="SportEventStatus" testId={`${testId}-status`} value={status} />
      </Row>
    </TableCell>
  );
}
