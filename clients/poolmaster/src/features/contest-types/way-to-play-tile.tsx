import { formatContestTypeName } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import type { LeagueDto } from '@/lib/api';
import { howToPlayFormatAnchor } from '@/features/event-pages/event-page-paths';
import { buildLeagueAdminContestCreateFromTemplatePath } from '@/features/leagues/league-routing';
import { actionOf, CreateButton, ExpandableTile, LinkButton, PlainList, Row, SectionCard, SectionRow, SectionRows, Text } from '@/features/shared/ui';
import { sportLeagueChoiceSearch } from '@/features/sport-leagues/components';
import type { ContestCatalogSetup, HowToPlayTile, HowToPlayWay } from './contest-catalog';
import { FormatIllustration, SportIllustration } from './components';
import { FORMAT_GUIDES } from './format-guides';

/** One sport icon's width and the gap after it, for capping a tile's icons at one line. */
const SPORT_ICON_PX = 24;

/** Create contest in a league, on the setup that shows the way to play. */
function createPathIn(league: LeagueDto, featured: ContestCatalogSetup) {
  return buildLeagueAdminContestCreateFromTemplatePath(league.leagueCode, featured.id, featured.sportLeagueId);
}

/** A sport's leagues on one short line: the first three by name, then how many more. */
function leagueSummary(leagueNames: readonly string[]) {
  const names = leagueNames.slice(0, 3).join(' · ');
  return leagueNames.length > 3 ? displayString('page.contestTypes.howToPlayMoreLeagues', { names, more: leagueNames.length - 3 }) : names;
}

/**
 * One way to play: its drawing, a line and the sports that offer it, opening to its steps and where
 * to play it. With a sport or league chosen it has no sports to list, so it shows the setup that
 * stands for it there. Someone who runs a league gets "+ Create": straight to Create contest with
 * one league, and with several the tile opens on the choice of league.
 */
export function WayToPlayTile({ createLeagues, isOpen, onToggle, way }: {
  /** The active leagues the viewer runs; none for anyone else. */
  createLeagues: readonly LeagueDto[];
  isOpen: boolean;
  onToggle: () => void;
  way: HowToPlayTile | HowToPlayWay;
}) {
  const { contestType, featured } = way;
  const sports = 'sports' in way ? way.sports : null;
  const guide = FORMAT_GUIDES[contestType];
  const typeName = formatContestTypeName(contestType);
  const testId = `how-to-play-format-${contestType}`;
  const [firstLeague, ...otherLeagues] = createLeagues;
  const onlyLeague = otherLeagues.length === 0 ? firstLeague : undefined;
  const quickCreate = { label: displayString('page.contestTypes.createContestCreate'), testId: `${testId}-quick-create` };

  return (
    <ExpandableTile
      actions={createLeagues.length === 0 ? undefined : actionOf.create(onlyLeague
        ? { ...quickCreate, spokenName: displayString('page.contestTypes.createContestNamed', { type: typeName }), to: createPathIn(onlyLeague, featured) }
        : { ...quickCreate, spokenName: displayString('page.contestTypes.createContestChooseLeague', { type: typeName }), isOpen, opens: onToggle })}
      anchor={howToPlayFormatAnchor(contestType)}
      choice={createLeagues.length === 0 ? undefined : (
        <Row testId={`${testId}-create`}>
          {onlyLeague ? (
            <CreateButton data-testid={`${testId}-create-${onlyLeague.leagueCode}`} label={displayString('page.contestTypes.createContestCreateContest')} size="sm" to={createPathIn(onlyLeague, featured)} />
          ) : (
            <>
              <Text size="inherit" tone="muted">{displayString('page.contestTypes.createContestIn')}</Text>
              {createLeagues.map((league) => (
                <LinkButton data-testid={`${testId}-create-${league.leagueCode}`} key={league.id} size="sm" to={createPathIn(league, featured)} variant="secondary">{league.name}</LinkButton>
              ))}
            </>
          )}
        </Row>
      )}
      face={{
        picture: <FormatIllustration contestType={contestType} size={isOpen ? 'openTile' : 'tile'} />,
        title: typeName,
        line: guide.summary,
        icons: sports === null ? undefined : {
          itemPx: SPORT_ICON_PX,
          items: sports.map(({ sport }) => ({ key: sport, node: <SportIllustration decorative sport={sport} /> })),
          label: displayString('page.contestTypes.howToPlayOnSports', { sports: sports.map(({ name }) => name).join(', ') }),
        },
      }}
      isOpen={isOpen}
      onToggle={onToggle}
      testId={testId}
    >
      <PlainList dense items={guide.steps} marker="number" />
      {guide.note === null ? null : <Text as="p" data-testid={`${testId}-note`} size="inherit" tone="muted">{guide.note}</Text>}
      {sports === null ? (
        <Text as="p" size="inherit" tone="muted">
          <Text size="inherit" variant="strong" weight="semibold">{`${featured.name}.`}</Text> {featured.description}
        </Text>
      ) : (
        <SectionCard headingLevel={3} testId={`${testId}-sports`} title={displayString('page.contestTypes.howToPlayItOn')}>
          <SectionRows>
            {sports.map((sport) => (
              <SectionRow
                facts={leagueSummary(sport.leagueNames)}
                key={sport.sport}
                name={sport.name}
                testId={`${testId}-sport-${sport.sport}`}
                to={sportLeagueChoiceSearch(sport.urlSegment)}
              />
            ))}
          </SectionRows>
        </SectionCard>
      )}
    </ExpandableTile>
  );
}
