import { createColumnHelper } from '@tanstack/react-table';
import { enumLabel } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import { DataGrid, DetailEditModal, FactList, SectionCard, StatusBadge, Text, type Fact } from '@/features/shared/ui';
import type { SportLeagueSeasonDto } from '@/lib/api';
import { seasonCompetitionsOf, seasonMappingText } from './league-structure-rows';
import { SeasonProviderIdForm } from './season-provider-id-form';

const seasonColumnHelper = createColumnHelper<SportLeagueSeasonDto>();

/** The Seasons grid's columns, each explained behind its (i). */
const seasonColumns = [
  seasonColumnHelper.accessor('name', {
    header: 'Season',
    meta: { info: 'What screens call the Season. ⤢ opens it.', type: { kind: 'text' } },
    cell: ({ getValue }) => <Text variant="strong">{getValue()}</Text>,
  }),
  seasonColumnHelper.accessor('championshipYear', {
    header: 'Championship year',
    meta: { info: 'The year the Season is named for, which cups and trophies count it in.', type: { kind: 'number' } },
  }),
  seasonColumnHelper.accessor((season) => ({ start: season.startsAt, end: season.endsAt }), {
    id: 'span',
    header: 'Dates',
    meta: { info: 'The Season\'s first and last day, in the league\'s time zone.', type: { kind: 'dateRange', direction: 'both' } },
  }),
  seasonColumnHelper.accessor('isCurrent', {
    header: 'Current',
    meta: { info: 'Whether it is the league\'s current Season, which the sync, new events and Season pickers start from. Set once a day.', type: { kind: 'boolean' } },
    cell: ({ getValue }) => (getValue() ? 'Yes' : 'No'),
  }),
  seasonColumnHelper.accessor((season) => season.providerMappings.map(seasonMappingText).join(', '), {
    id: 'providers',
    header: 'Provider ids',
    meta: { info: 'Each provider\'s own id for the Season, as the sync asks for it. Blank: no provider syncs it.', type: { kind: 'text' } },
  }),
  seasonColumnHelper.accessor('slotsNeedingDates', {
    header: 'Needs dates',
    meta: { info: 'How many of its slots its provider places by date window still have no window or only a tentative one, in a Season the sync reads. Games are placed only inside a slot\'s dates.', type: { kind: 'number' } },
    cell: ({ getValue }) => <NeedsDatesBadge count={getValue()} />,
  }),
];

/** A warning badge with the count of slots that need dates, or a dash when none do (#1924). */
function NeedsDatesBadge({ count }: { count: number }) {
  return count === 0 ? <Text tone="muted">—</Text> : <StatusBadge tone="warning">{`Needs dates ${String(count)}`}</StatusBadge>;
}

/**
 * The Season tab's Seasons section (#2003): the league's Seasons, latest first, added by
 * migration or the Add next Season form, with the league's time zone above them; ⤢ opens one to
 * read, and to enter its id at another provider league that has none (#2596).
 */
export function LeagueStructureSeasonsSection({ seasons, sportLeagueId, timeZone }: { seasons: readonly SportLeagueSeasonDto[]; sportLeagueId: string; timeZone: string }) {
  const [openSeasonId, setOpenSeasonId] = useState<string | null>(null);
  const openSeason = seasons.find((season) => season.id === openSeasonId);

  return (
    <SectionCard padded testId="root-admin-league-structure-seasons" title="Seasons">
      <FactList facts={[{ id: 'timeZone', label: 'Time zone', value: timeZone }]} testId="root-admin-league-structure-seasons-facts" />
      <DataGrid
        columns={seasonColumns}
        data={[...seasons]}
        emptyMessage="No Seasons for this league."
        rowNoun="page.shared.gridRowSeason"
        filterTestIdPrefix="root-admin-league-structure-seasons-filter"
        getRowId={(season) => season.id}
        openRowDialog={(season) => setOpenSeasonId(season.id)}
        rowTestId={(season) => `root-admin-league-structure-season-${season.championshipYear}`}
        tableTestId="root-admin-league-structure-seasons-table"
        urlKey="seasons"
      />
      {openSeason ? <SeasonDialog onClose={() => setOpenSeasonId(null)} season={openSeason} sportLeagueId={sportLeagueId} /> : null}
    </SectionCard>
  );
}

/** A Season to read, with no Edit: its facts are written once; an id at another provider league can be added. */
function SeasonDialog({ onClose, season, sportLeagueId }: { onClose: () => void; season: SportLeagueSeasonDto; sportLeagueId: string }) {
  const facts: Fact[] = [
    { id: 'name', label: 'Season', value: season.name },
    { id: 'championshipYear', label: 'Championship year', value: String(season.championshipYear) },
    { id: 'current', label: 'Current', value: season.isCurrent ? 'Yes' : 'No' },
    { id: 'providers', label: 'Provider ids', value: season.providerMappings.map(seasonMappingText).join(', ') || 'None' },
    { id: 'competitions', label: 'Competitions', value: competitionsText(season), testId: 'root-admin-league-structure-season-competitions' },
    { id: 'slots', label: 'Slots', value: String(seasonCompetitionsOf(season).reduce((count, competition) => count + competition.slots.length, 0)) },
    { id: 'needsDates', label: 'Needs dates', value: needsDatesText(season) },
  ];
  return (
    <DetailEditModal
      facts={facts}
      mode="view"
      onCancel={onClose}
      onOpenChange={(open) => (open ? undefined : onClose())}
      open
      testId="root-admin-league-structure-season"
      title={season.name}
      viewContent={<SeasonProviderIdForm season={season} sportLeagueId={sportLeagueId} />}
    />
  );
}

/** Each of the Season's competitions in play order, by code, with its status and any champion ("CFP · Completed · Ohio State"). */
function competitionsText(season: SportLeagueSeasonDto) {
  const competitions = seasonCompetitionsOf(season);
  return competitions.length === 0
    ? 'None'
    : (
      <ul className="space-y-1">
        {competitions.map((competition) => (
          <li data-testid={`root-admin-league-structure-season-competition-${competition.code}`} key={competition.id}>
            {[competition.code, enumLabel('SeasonCompetitionStatus', competition.status), competition.championName].filter((part) => part !== null).join(' · ')}
          </li>
        ))}
      </ul>
    );
}

/** Each competition with slots that need dates and how many ("CFP 2"), or "None". */
function needsDatesText(season: SportLeagueSeasonDto): string {
  const needing = seasonCompetitionsOf(season).filter((competition) => competition.slotsNeedingDates > 0);
  return needing.length === 0 ? 'None' : needing.map((competition) => `${competition.code} ${String(competition.slotsNeedingDates)}`).join(', ');
}
