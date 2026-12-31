import { displayString } from '@poolmaster/contract/display-strings';
import { ChoiceList, type ChoiceListItem } from '@/features/shared/ui';
import { sportLeagueChoiceSearch, type FilterableSport, type PinnedLeagueGroup, type SportLeagueChoice, type SportLeaguePickerProps } from './sport-league-choice';

/** With every sport shown, how many of a sport's leagues the column lists before "+ N more". */
const LINES_PER_SPORT = 4;

/**
 * The column's lines: every sport, then each sport with its count of contest types. The chosen sport opens to its
 * leagues (#1701); with every sport shown, each sport lists its first leagues and "+ N more".
 */
function sportLeagueColumnItems(
  sports: readonly FilterableSport[],
  choice: Pick<SportLeagueChoice<FilterableSport>, 'sport' | 'league'>,
  testId: string,
  onPick?: () => void,
  withAllSports = true,
): ChoiceListItem[] {
  const all: ChoiceListItem = { isChosen: choice.sport === null, label: displayString('page.contestTypes.allSports'), onClick: onPick, testId: `${testId}-all`, to: '?', tone: 'heading' };
  return [...(withAllSports ? [all] : []), ...sports.flatMap(({ sport, urlSegment, name, leagues, count, mark }) => {
    const isOpen = choice.sport?.sport === sport;
    const heading: ChoiceListItem = {
      count,
      isChosen: isOpen && choice.league === null,
      label: name,
      mark: mark?.name,
      onClick: onPick,
      testId: `${testId}-${urlSegment}`,
      to: sportLeagueChoiceSearch(urlSegment),
      tone: 'heading',
    };
    if (choice.sport !== null && !isOpen) {
      return [heading];
    }
    const lines = leagues.map((league): ChoiceListItem => ({
      depth: 1,
      isChosen: isOpen && choice.league?.urlSegment === league.urlSegment,
      label: league.name,
      mark: league.mark?.name,
      onClick: onPick,
      testId: `${testId}-${urlSegment}-${league.urlSegment}`,
      to: sportLeagueChoiceSearch(urlSegment, league.urlSegment),
    }));
    if (isOpen || lines.length <= LINES_PER_SPORT) {
      return [heading, ...lines];
    }
    const shown = lines.slice(0, LINES_PER_SPORT);
    const more = lines.length - shown.length;
    const moreLine: ChoiceListItem = { depth: 1, isChosen: false, label: displayString('page.contestTypes.howToPlayMore', { more }), onClick: onPick, testId: `${testId}-${urlSegment}-more`, to: sportLeagueChoiceSearch(urlSegment), tone: 'muted' };
    return [heading, ...shown, moreLine];
  })];
}

/** The pinned group's lines, as given: its heading, then each league, linked to its sport and league. */
function pinnedItems(pinned: PinnedLeagueGroup | undefined, choice: Pick<SportLeagueChoice<FilterableSport>, 'sport' | 'league'>, testId: string, onPick?: () => void): ChoiceListItem[] {
  if (pinned === undefined || pinned.leagues.length === 0) {
    return [];
  }
  return [
    { isChosen: false, label: pinned.title, testId: `${testId}-pinned`, to: sportLeagueChoiceSearch(pinned.leagues[0].sportUrlSegment, pinned.leagues[0].urlSegment), tone: 'muted' },
    ...pinned.leagues.map((league): ChoiceListItem => ({
      depth: 1,
      isChosen: choice.sport?.urlSegment === league.sportUrlSegment && choice.league?.urlSegment === league.urlSegment,
      label: league.name,
      mark: league.mark?.name,
      onClick: onPick,
      testId: `${testId}-pinned-${league.sportUrlSegment}-${league.urlSegment}`,
      to: sportLeagueChoiceSearch(league.sportUrlSegment, league.urlSegment),
    })),
  ];
}

/**
 * Every sport and league down the side of a computer screen (#1701), beside what it narrows and
 * kept in view as the page scrolls, after a pinned group when the page gives one. Choosing one
 * keeps it in the page's link.
 */
export function SportLeagueColumn({ choice, className, onPick, pinned, sports, testId, withAllSports = true }: SportLeaguePickerProps) {
  return <div className={className}><ChoiceList aria-label={displayString('page.contestTypes.sportLeagueSportsAndLeagues')} items={[...pinnedItems(pinned, choice, testId, onPick), ...sportLeagueColumnItems(sports, choice, testId, onPick, withAllSports)]} testId={testId} /></div>;
}
