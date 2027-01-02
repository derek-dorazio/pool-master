import type { ReactNode } from 'react';
import { displayString } from '@poolmaster/contract/display-strings';
import { ChoiceList, FilterPicker, type ChoiceListItem } from '@/features/shared/ui';
import { sportLeagueChoiceObject, sportLeagueChoiceSearch, type FilterableSport, type PinnedLeagueGroup, type SportLeagueChoice } from './sport-league-choice';

interface SportLeagueChooserProps {
  /** What the choice narrows: beside the list on a computer, under the picker on a phone. */
  children: ReactNode;
  choice: Pick<SportLeagueChoice<FilterableSport>, 'sport' | 'league'>;
  /** A line or two about the whole page's list, above the phone's picker and at the top of the content on a computer. */
  lead?: ReactNode;
  onPick?: () => void;
  /** Whether it offers "All sports" first: not where a page always shows one league (Create contest's event list). */
  withAllSports?: boolean;
  /** A group listed first, above every sport (Create contest's "Your leagues"); left out for none. */
  pinned?: PinnedLeagueGroup;
  sports: readonly FilterableSport[];
  /** The side list is `<testId>-column`, the phone's picker `<testId>-picker`. */
  testId: string;
}

type ChooserListProps = Omit<SportLeagueChooserProps, 'children' | 'lead'>;

/** What a used sport's or league's tick says on hover, in the column. */
function usedMark(isUsed: boolean | undefined) {
  return isUsed === true ? displayString('page.contestTypes.sportLeagueUsed') : undefined;
}

/** The same in a word or two, which a phone's closed picker has room for after the longest league name. */
function usedWord(isUsed: boolean | undefined) {
  return isUsed === true ? displayString('page.contestTypes.sportLeagueUsedShort') : undefined;
}

/** With every sport shown, how many of a sport's leagues the column lists before "+ N more", which opens the sport and so every league. Layout only. */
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
  return [...(withAllSports ? [all] : []), ...sports.flatMap(({ sport, urlSegment, name, leagues, count, isUsed }) => {
    const isOpen = choice.sport?.sport === sport;
    const heading: ChoiceListItem = {
      count,
      isChosen: isOpen && choice.league === null,
      label: name,
      mark: usedMark(isUsed),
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
      mark: usedMark(league.isUsed),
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
      mark: usedMark(league.isUsed),
      onClick: onPick,
      testId: `${testId}-pinned-${league.sportUrlSegment}-${league.urlSegment}`,
      to: sportLeagueChoiceSearch(league.sportUrlSegment, league.urlSegment),
    })),
  ];
}

/**
 * Every sport and league down the side of a computer screen (#1701), beside what it narrows and
 * kept in view as the page scrolls, after a pinned group when the page gives one.
 */
function ComputerColumn({ choice, onPick, pinned, sports, testId, withAllSports = true }: ChooserListProps) {
  return (
    <div className="sticky top-4 max-md:hidden">
      <ChoiceList aria-label={displayString('page.contestTypes.sportLeagueSportsAndLeagues')} items={[...pinnedItems(pinned, choice, testId, onPick), ...sportLeagueColumnItems(sports, choice, testId, onPick, withAllSports)]} testId={testId} />
    </div>
  );
}

/**
 * Every sport and league on a phone, as one grouped picker in place of the computer's column: a
 * pinned group first ("Your leagues"), then each sport's leagues under its name, after a line for
 * the whole sport where the page can show one. Choosing goes to the choice's link, as a line of
 * the column does.
 */
function PhonePicker({ choice, onPick, pinned, sports, testId, withAllSports = true }: ChooserListProps) {
  const isShown = (sportUrlSegment: string, leagueUrlSegment: string) =>
    choice.sport?.urlSegment === sportUrlSegment && choice.league?.urlSegment === leagueUrlSegment;
  return (
    <div className="md:hidden">
      <FilterPicker
        label={displayString('page.contestTypes.sportLeaguePickerLabel')}
        onPick={onPick}
        options={[
          ...(withAllSports ? [{ isChosen: choice.sport === null, label: displayString('page.contestTypes.allSports'), to: '?' }] : []),
          ...(pinned === undefined || pinned.leagues.length === 0 ? [] : [{
            label: pinned.title,
            options: pinned.leagues.map((league) => ({
              isChosen: isShown(league.sportUrlSegment, league.urlSegment),
              label: league.name,
              mark: usedWord(league.isUsed),
              to: sportLeagueChoiceSearch(league.sportUrlSegment, league.urlSegment),
            })),
          }]),
          ...sports.map((sport) => ({
            label: sport.name,
            options: [
              ...(withAllSports ? [{
                isChosen: choice.sport?.urlSegment === sport.urlSegment && choice.league === null,
                label: displayString('page.contestTypes.allOfSport', { sport: sportLeagueChoiceObject({ sport, league: null }) ?? '' }),
                to: sportLeagueChoiceSearch(sport.urlSegment),
              }] : []),
              ...sport.leagues.map((league) => ({
                isChosen: isShown(sport.urlSegment, league.urlSegment),
                label: league.name,
                mark: usedWord(league.isUsed),
                to: sportLeagueChoiceSearch(sport.urlSegment, league.urlSegment),
              })),
            ],
          })),
        ]}
        testId={testId}
      />
    </div>
  );
}

/**
 * The one sport league chooser, on any page: every sport and its leagues, as the page's API answer
 * gives them, placed with what the choice narrows (`children`). On a computer it is an indented
 * list down the side that stays in view; on a phone, one grouped picker above the content. Choosing
 * one goes to the choice's link, so the choice is kept in the address and the page reads it back
 * with `useSportLeagueChoice`.
 *
 * - Don't: lay out a column beside it. It places itself, so every page that offers the choice has
 *   the same two columns.
 * - Props that matter: `children`; `lead`, for a line that stands above the phone's picker;
 *   `pinned`, a short group listed first ("Your leagues"); `withAllSports={false}` for a page that
 *   always shows one league, which it reads with `useOneSportLeague`. A sport or league the API
 *   marks `isUsed` has a tick in the list and "in use" in the picker.
 */
export function SportLeagueChooser({ children, lead, testId, ...list }: SportLeagueChooserProps) {
  return (
    <div className="md:grid md:grid-cols-[200px_minmax(0,1fr)] md:items-start md:gap-6">
      <ComputerColumn {...list} testId={`${testId}-column`} />
      {/* A gap, not margins, so the picker a computer hides leaves no space over the content. */}
      <div className="flex min-w-0 flex-col gap-6">
        {lead}
        <PhonePicker {...list} testId={`${testId}-picker`} />
        {children}
      </div>
    </div>
  );
}
