import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { sportLeagueSeasonsQueryOptions } from '@/features/contests/use-sport-league-seasons';
import { actionOf, ListSection, PlainList, ReadOnlyDetailModal, type DataGridColumns } from '@/features/shared/ui';
import type { SportLeagueSeasonDto } from '@/lib/api';
import { seasonCompetitionsOf, seasonMappingText, type SeasonCompetitionRow } from './league-structure-rows';
import { NextSeasonForm } from './next-season-form';
import { SeasonProviderIdForm } from './season-provider-id-form';

const TEST_ID = 'root-admin-league-structure-seasons';

/** Each provider's own id for a Season in one line; "No provider" where none has one. */
function providerIdsText({ providerMappings }: SportLeagueSeasonDto): string {
  return providerMappings.length === 0 ? displayString('page.rootAdmin.leagueNoProvider') : providerMappings.map(seasonMappingText).join(', ');
}

const COLUMNS: DataGridColumns<SportLeagueSeasonDto> = [
  {
    accessorKey: 'name',
    header: displayString('page.rootAdmin.leagueSeasonsSeason'),
    meta: { info: displayString('page.rootAdmin.leagueSeasonsSeasonInfo'), type: { kind: 'name' } },
  },
  {
    accessorKey: 'championshipYear',
    header: displayString('page.rootAdmin.leagueSeasonsYear'),
    meta: { info: displayString('page.rootAdmin.leagueSeasonsYearInfo'), type: { kind: 'number' } },
  },
  {
    id: 'span',
    accessorFn: ({ endsAt, startsAt }) => ({ start: startsAt, end: endsAt }),
    header: displayString('page.rootAdmin.leagueSeasonsDates'),
    meta: { info: displayString('page.rootAdmin.leagueSeasonsDatesInfo'), type: { kind: 'dateRange', direction: 'both' } },
  },
  {
    accessorKey: 'isCurrent',
    header: displayString('page.rootAdmin.leagueSeasonsCurrent'),
    meta: { info: displayString('page.rootAdmin.leagueSeasonsCurrentInfo'), type: { kind: 'boolean' } },
  },
  {
    id: 'providers',
    accessorFn: providerIdsText,
    header: displayString('page.rootAdmin.leagueSeasonsProviderIds'),
    meta: { info: displayString('page.rootAdmin.leagueSeasonsProviderIdsInfo'), type: { kind: 'text' } },
  },
  {
    accessorKey: 'slotsNeedingDates',
    header: displayString('page.rootAdmin.leagueSeasonsNeedsDates'),
    meta: { info: displayString('page.rootAdmin.leagueSeasonsNeedsDatesInfo'), type: { kind: 'number' } },
  },
];

/**
 * The Season tab's Seasons section (#2003): the league's Seasons, latest first. A row opens one to
 * read, and its "⋯" enters the Season's id at another provider league (#2596). A league that reads
 * a provider has its next Season added here (#1995).
 */
export function LeagueSeasonsSection({ hasProvider, sportLeagueId, timeZone }: { hasProvider: boolean; sportLeagueId: string; timeZone: string }) {
  const [addingTo, setAddingTo] = useState<SportLeagueSeasonDto | null>(null);
  return (
    <>
      <ListSection
        columns={COLUMNS}
        create={hasProvider
          ? { label: displayString('page.rootAdmin.nextSeasonAdd'), dialog: (close) => <NextSeasonForm onClose={close} sportLeagueId={sportLeagueId} timeZone={timeZone} /> }
          : undefined}
        empty={displayString('page.rootAdmin.leagueSeasonsNone')}
        failed={displayString('page.rootAdmin.leagueSeasonsFailed')}
        help={displayString('page.rootAdmin.leagueSeasonsHelp', { timeZone })}
        loading={displayString('page.rootAdmin.leagueSeasonsLoading')}
        read={sportLeagueSeasonsQueryOptions(sportLeagueId)}
        row={{ dialog: (seasonId, close) => <SeasonDialog key={seasonId} onClose={close} seasonId={seasonId} sportLeagueId={sportLeagueId} /> }}
        rowActions={(season) => [
          actionOf.opens({
            label: displayString('page.rootAdmin.leagueSeasonProviderIdAdd'),
            opens: () => setAddingTo(season),
            testId: `${TEST_ID}-add-provider-id-${season.id}`,
          }),
        ]}
        rowName={({ name }) => name}
        rowNoun="page.shared.gridRowSeason"
        testId={TEST_ID}
        title={displayString('page.rootAdmin.leagueSeasonsTitle')}
        urlKey="seasons"
      />
      {addingTo === null ? null : <SeasonProviderIdForm onClose={() => setAddingTo(null)} season={addingTo} sportLeagueId={sportLeagueId} />}
    </>
  );
}

/** A competition of a Season in one line: its code and status, its champion once there is one, and how many of its slots need dates. */
function competitionText({ championName, code, slotsNeedingDates, status }: SeasonCompetitionRow): string {
  return [
    code,
    enumLabel('SeasonCompetitionStatus', status),
    ...(championName === null ? [] : [championName]),
    ...(slotsNeedingDates > 0 ? [displayString('page.rootAdmin.leagueSeasonCompetitionNeedsDates', { count: slotsNeedingDates })] : []),
  ].join(' · ');
}

/** A Season to read, with no Edit: its facts are written once. */
function SeasonDialog({ onClose, seasonId, sportLeagueId }: { onClose: () => void; seasonId: string; sportLeagueId: string }) {
  const { data: season } = useQuery({
    ...sportLeagueSeasonsQueryOptions(sportLeagueId),
    select: ({ seasons }) => seasons.find(({ id }) => id === seasonId),
    // The list already holds it, so opening a row does not read the whole list again.
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (season === undefined) return null;
  const competitions = seasonCompetitionsOf(season);
  return (
    <ReadOnlyDetailModal
      detailContent={competitions.length === 0
        ? undefined
        : <PlainList items={competitions.map(competitionText)} marker="none" testId="root-admin-league-structure-season-competitions" />}
      details={[
        { id: 'championshipYear', label: displayString('page.rootAdmin.leagueSeasonsYear'), value: String(season.championshipYear) },
        { id: 'current', label: displayString('page.rootAdmin.leagueSeasonsCurrent'), value: displayString(season.isCurrent ? 'page.shared.factYes' : 'page.shared.factNo') },
        { id: 'providers', label: displayString('page.rootAdmin.leagueSeasonsProviderIds'), value: providerIdsText(season) },
        { id: 'needsDates', label: displayString('page.rootAdmin.leagueSeasonsNeedsDates'), value: String(season.slotsNeedingDates) },
      ]}
      onCancel={onClose}
      onOpenChange={onClose}
      open
      size="sm"
      testId="root-admin-league-structure-season"
      title={season.name}
    />
  );
}
