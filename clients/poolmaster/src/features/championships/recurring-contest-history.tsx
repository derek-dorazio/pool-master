import { displayString } from '@poolmaster/contract/display-strings';
import { useState } from 'react';
import type { RecurringContestHistoryDto, RecurringSportLeagueDto } from '@/lib/api';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { FilterPicker, SectionCard, SectionEmpty, SectionRow, SectionRows, formatPlace } from '@/features/shared/ui';

/**
 * A recurring contest's picker value: its key's typed ids side by side, as the perpetual trophies
 * key them. A control value only, never parsed or sent.
 */
function pickerValue(recurring: Pick<RecurringContestHistoryDto, 'templateId' | 'slotDefinitionIds'>): string {
  return JSON.stringify([recurring.templateId, recurring.slotDefinitionIds]);
}

/**
 * A team's place in one recurring contest, Season by Season (#1996): the member picks a contest
 * the league runs every Season, under its sport league, and sees each Season the league ran it,
 * newest first, with the team's place or that it did not play. The API lists the sport leagues,
 * the contests and the rows; this only picks one and shows it.
 */
export function RecurringContestHistory({ leagueCode, sportLeagues }: { leagueCode: string; sportLeagues: RecurringSportLeagueDto[] }) {
  const [picked, setPicked] = useState<string | null>(null);

  const all = sportLeagues.flatMap((sportLeague) => sportLeague.recurringContests);
  if (all.length === 0) {
    return (
      <SectionCard headingLevel={3} title={displayString('page.championships.recurringTitle')}>
        <SectionEmpty testId="recurring-history-none">{displayString('page.championships.recurringNone')}</SectionEmpty>
      </SectionCard>
    );
  }
  const chosen = all.find((recurring) => pickerValue(recurring) === picked) ?? all[0];

  return (
    <SectionCard
      headingLevel={3}
      help={displayString('page.championships.recurringHelp')}
      testId="recurring-history"
      title={displayString('page.championships.recurringTitle')}
      trailing={(
        <FilterPicker
          label={displayString('page.championships.recurringPick')}
          onChange={setPicked}
          options={sportLeagues.map((sportLeague) => ({
            label: sportLeague.sportLeagueName,
            options: sportLeague.recurringContests.map((recurring) => ({ label: recurring.name, value: pickerValue(recurring) })),
          }))}
          testId="recurring-history-picker"
          value={pickerValue(chosen)}
        />
      )}
    >
      <SectionRows testId="recurring-history-seasons">
        {chosen.seasons.flatMap((season) => (season.finishes.length === 0 ? [(
          <SectionRow
            facts={displayString('page.championships.recurringDidNotPlay')}
            key={season.seasonId}
            name={season.seasonName}
            testId={`recurring-history-season-${season.seasonId}-did-not-play`}
          />
        )] : season.finishes.map((finish) => (
          <SectionRow
            facts={displayString('page.championships.recurringOfEntries', { count: finish.rankedEntryCount, n: finish.rankedEntryCount })}
            key={finish.id}
            name={season.seasonName}
            testId={`recurring-history-contest-${finish.id}`}
            to={finish.contestId === null ? undefined : buildLeagueContestPath(leagueCode, finish.contestId)}
            value={formatPlace({ position: finish.place, tied: finish.tied })}
          />
        ))))}
      </SectionRows>
    </SectionCard>
  );
}
