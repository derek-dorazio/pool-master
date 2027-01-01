import type { StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { PickChoice } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { NFL_TEAMS, pickEmWeekFixture, week1Games, weekPick } from '../test/pick-em-fixtures';
import type { PickEmWeek } from '../pick-em-week';
import { GameCard, PickEmGames } from './index';

/** A week on trial picks, which save nothing: the gallery has no API. Each press is held in the story, as a setup's preview holds it. */
function TrialWeek({ isOneSet = false, week }: { isOneSet?: boolean; week: PickEmWeek }) {
  const [picked, setPicked] = useState<ReadonlyMap<string, string>>(new Map());
  const games = week.games.map((game) => {
    const teamId = picked.get(game.sportEventRoundMatchId);
    return teamId === undefined ? game : { ...game, pick: weekPick({ ...NFL_TEAMS.bills, sportEventParticipantId: teamId }, { outcome: null }) };
  });
  return (
    <PickEmGames
      gamePicks={{ ...week, games }}
      isOneSet={isOneSet}
      pressOf={(game, team) => ({
        trial: {
          choose: () => setPicked((held) => new Map([...(isOneSet ? [] : held), [game.sportEventRoundMatchId, team.sportEventParticipantId]])),
          isHeld: false,
        },
      })}
    />
  );
}

/**
 * A week's games to pick, from the API's game picks answer: each game a `GameCard`, in the order
 * and with the sides as the answer sends them. Press a team to pick it.
 */
const meta = {
  title: 'Contests/PickEmGames',
  component: TrialWeek,
  parameters: {
    inventory: [
      {
        piece: { PickEmGames },
        kind: 'composite',
        job: "A pick'em or survivor week's games from the API's game picks answer: one game card each, in the answer's order, with the ranked week's slate line above them and, where the week takes one team among all its games, the whole list as one choice.",
        useWhen: "A page shows a week's games for their picks: an entry's pick screen, and the setup preview of one.",
        notWhen: [
          { when: 'one game is shown by itself', use: { GameCard } },
          { when: 'one participant is chosen from a long field', use: { PickChoice } },
        ],
        builtFrom: [{ GameCard }],
      },
    ],
  },
} satisfies GalleryMeta<typeof TrialWeek>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A pick on every game: each game is its own choice. */
export const EachGame: Story = { args: { week: pickEmWeekFixture() } };

/** One team among all the week's games, as a survivor week takes: a press replaces the week's one pick. */
export const OneTeamAWeek: Story = { args: { isOneSet: true, week: pickEmWeekFixture() } };

/** A ranked week whose poll is not out: it says so, and has no game to pick yet. */
export const SlateAwaited: Story = {
  args: { week: pickEmWeekFixture({ slate: { rankedTopN: 25, setAt: null }, games: week1Games({ 1: { inSlate: false }, 2: { inSlate: false }, 3: { inSlate: false } }) }) },
};

/** A week with no game. */
export const NoGames: Story = { args: { week: pickEmWeekFixture({ games: [] }) } };
