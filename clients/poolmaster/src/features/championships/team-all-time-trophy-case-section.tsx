import { displayString, enumLabel } from '@poolmaster/contract/display-strings';
import { Trophy } from 'lucide-react';
import type { SquadAllTimeHistoryDto } from '@/lib/api';
import { buildLeagueChampionshipsPath, buildLeaguePointsRacePath } from '@/features/leagues/league-routing';
import { Icon, MetricGrid, MetricTile, SectionBody, SectionCard, SectionEmpty, SectionNote, SectionRow, SectionRows } from '@/features/shared/ui';
import { SquadPerpetualPlates } from './perpetual-trophies';
import { isChampionshipTrophy } from './squad-year-view';

/** A team's trophy case on its All time page (#4122): its contest medals, every trophy and perpetual plate, each opening where it was won. */
export function TeamAllTimeTrophyCaseSection({ leagueCode, trophyCase }: { leagueCode: string; trophyCase: SquadAllTimeHistoryDto['trophyCase'] }) {
  const { medals, plates, trophies } = trophyCase;
  return (
    <SectionCard
      headingLevel={3}
      help={displayString('page.championships.historyAPodiumFinish')}
      testId="team-history-trophy-case"
      title={displayString('page.championships.historyTrophyCase')}
    >
      {medals === null ? null : (
        <SectionBody>
          {/* The medals count every contest the team placed in, counted toward the Championship or not. */}
          <SectionNote testId="team-history-medals-scope">{displayString('page.championships.historyAllContests')}</SectionNote>
          <MetricGrid className="sm:grid-cols-4">
            <div data-testid="team-history-medal-firsts"><MetricTile label={displayString('page.championships.historyContest1sts')} value={medals.firsts} /></div>
            <div data-testid="team-history-medal-seconds"><MetricTile label={displayString('page.championships.historyContest2nds')} value={medals.seconds} /></div>
            <div data-testid="team-history-medal-thirds"><MetricTile label={displayString('page.championships.historyContest3rds')} value={medals.thirds} /></div>
            <div data-testid="team-history-medal-top-tens"><MetricTile label={displayString('page.championships.historyContestTop10s')} value={medals.topTens} /></div>
          </MetricGrid>
        </SectionBody>
      )}
      {trophies.length || plates.length ? (
        <SectionRows testId="team-history-trophies">
          {trophies.map((trophy) => (
            <SectionRow
              facts={enumLabel('CupTrophy', trophy.trophy)}
              key={`${trophy.kind}-${trophy.cupId ?? 'championship'}-${trophy.year}`}
              name={(
                <>
                  <Icon icon={Trophy} inline size={16} tone={isChampionshipTrophy(trophy) ? 'primary' : 'muted'} />
                  {trophy.name}
                </>
              )}
              testId={`team-history-trophy-${trophy.year}-${trophy.cupId ?? 'championship'}`}
              to={trophy.cupId === null
                ? buildLeagueChampionshipsPath(leagueCode, trophy.year)
                : buildLeaguePointsRacePath(leagueCode, trophy.year, trophy.cupId)}
            />
          ))}
          <SquadPerpetualPlates plates={plates} />
        </SectionRows>
      ) : (
        <SectionEmpty testId="team-history-trophies-none">{displayString('page.championships.historyNoTrophiesYet')}</SectionEmpty>
      )}
    </SectionCard>
  );
}
