import type { StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { answerAfter, gallerySaveOnPress } from '@/test/gallery-sends';
import { EnumBadge, LinkTile, LockedChoice, PickChoice } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { GameCard, type GameCardProps, type GameSide } from './game-card';
import { refusedByTheApi } from '@/test/refused-by-the-api';

type Request = { path: { entryId: string }; body: { team: string; confidence: number | null } };
type Send = (request: Request) => Promise<Request['body']>;

// The gallery has no API: this stands in for the week's pick save, and answers by a timer.
const saveOf = (send: Send) => gallerySaveOnPress(send, { action: 'gallery.gamePick', refused: 'That game has started, so its pick is locked.' });

const AWAY = { id: 'packers', name: 'Green Bay Packers' };
const HOME = { id: 'bears', name: 'Chicago Bears' };

const line = (side: { id: string; name: string }, more: Partial<GameSide> = {}): GameSide => ({ ...side, isChosen: false, ...more });

/** One open game on a stand-in save, holding the pick a page would read from the API. */
function OpenGame({ confidence, isRefused = false, picked = null, sides = [AWAY, HOME], ...card }: Omit<Partial<GameCardProps>, 'sides'> & {
  /** The pick's number in a confidence pool; left out in a pool that has none. */
  confidence?: number | null;
  isRefused?: boolean;
  picked?: string | null;
  sides?: readonly (Partial<GameSide> & { id: string; name: string })[];
}) {
  const [pick, setPick] = useState({ team: picked, confidence: confidence ?? null });
  const [write] = useState(() => saveOf(answerAfter(700, ({ body }) => {
    if (isRefused) throw refusedByTheApi();
    setPick(body);
    return body;
  })));
  const requestFor = (team: string, value: number | null): Request => ({ path: { entryId: 'entry-1' }, body: { team, confidence: value } });
  return (
    <ul className="max-w-2xl">
      <GameCard<Request['body'], Request>
        {...GAME}
        {...card}
        pickName="Green Bay Packers at Chicago Bears"
        sides={sides.map((side) => ({
          ...side,
          isChosen: pick.team === side.id,
          press: {
            pick: { write, request: requestFor(side.id, pick.confidence), label: side.name },
            number: confidence === undefined ? undefined : {
              label: 'Confidence',
              value: pick.confidence,
              options: [{ value: 3, note: 'swaps with KC' }, { value: 2 }, { value: 1 }],
              requestFor: (value) => requestFor(side.id, value),
            },
          },
        }))}
      />
    </ul>
  );
}

const GAME = {
  lock: { isLocked: false, locksAt: '2027-09-12T17:00:00.000Z' },
  matchup: 'GB at CHI',
  startsAt: '2027-09-12T17:00:00.000Z',
  status: 'SCHEDULED',
  testId: 'game',
} as const;

const LOCKED = { isLocked: true, locksAt: GAME.startsAt };

/** One game to read, as the page passes it once its pick has locked. */
function ReadGame(card: Partial<GameCardProps>) {
  return <ul className="max-w-2xl"><GameCard {...GAME} lock={LOCKED} sides={[line(AWAY, { isChosen: true }), line(HOME)]} {...card} /></ul>;
}

/**
 * One real game with its sides, on a pick'em, confidence, survivor or against-the-spread week.
 * The page passes what the API says of the game; the card draws it, in one fixed order. Press a
 * team to pick it. One participant from a long field is the pick row's; a bracket's seat the
 * bracket's own card.
 */
const meta = {
  title: 'Contests/GameCard',
  component: OpenGame,
  parameters: {
    inventory: [
      {
        piece: { GameCard },
        kind: 'composite',
        job: 'One real game with its two or three sides: its kickoff, matchup, schedule status, tiebreaker, slate and lock markers and its outcome, drawn from data in one fixed order. Each side is a choice to press while it can be picked, with a confidence number at the end of the picked one, and a line once it cannot.',
        useWhen: 'A game is shown for its pick: a pick\'em, confidence, survivor or against-the-spread week, and the setup preview of one.',
        notWhen: [
          { when: 'one participant is chosen from a long field', use: { PickChoice } },
          { when: 'it is an event to open rather than a game to pick', use: { LinkTile } },
        ],
        builtFrom: [{ PickChoice }, { LockedChoice }, { EnumBadge }],
      },
    ],
  },
} satisfies GalleryMeta<typeof OpenGame>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = {};

export const Picked: Story = { args: { picked: 'packers' } };

/** The pick's number stands on the picked team and moves with the pick. */
export const ConfidenceNumber: Story = { args: { picked: 'packers', confidence: 2 } };

/** A pick with no number yet: the control is marked, since the week cannot be submitted without one. */
export const NotRankedYet: Story = { args: { picked: 'packers', confidence: null } };

export const PickRefused: Story = { args: { isRefused: true } };

export const TiebreakerGame: Story = { args: { isTiebreakerGame: true } };

export const UsedTeam: Story = {
  args: { sides: [{ ...AWAY, pickRefusal: 'TEAM_USED', usedIn: 'Week 11' }, HOME] },
};

/** Where a tie can be picked it is a third side, between the two teams. */
export const TieAsThirdSide: Story = {
  args: { sides: [AWAY, { id: 'tie', name: 'Tie' }, HOME], picked: 'tie' },
};

/** Poll ranks before the names and the spread after them; a long name gives way, the figures do not. */
export const RanksAndSpread: Story = {
  args: { sides: [{ id: 'nd', name: 'Notre Dame Fighting Irish', pollRank: 4, spread: '-3.5' }, { id: 'miami', name: 'Miami Hurricanes', pollRank: 10, spread: '+3.5' }], matchup: 'ND at MIA' },
};

export const Compact: Story = { args: { density: 'compact', picked: 'bears' } };

export const Won: Story = { render: () => <ReadGame outcome={{ enum: 'PickOutcome', value: 'CORRECT', points: 1 }} /> };

export const Lost: Story = { render: () => <ReadGame outcome={{ enum: 'PickOutcome', value: 'BUSTED', points: null }} /> };

export const Pending: Story = { render: () => <ReadGame outcome={{ enum: 'PickOutcome', value: 'PENDING', points: null }} /> };

/** A locked confidence pick reads its number where the control stood, and the tiebreaker game its saved guess. */
export const LockedWithNumber: Story = {
  render: () => (
    <ReadGame
      footnote="Tiebreaker: 41 total points."
      isTiebreakerGame
      outcome={{ enum: 'PickOutcome', value: 'CORRECT', points: 3 }}
      sides={[line(AWAY, { isChosen: true, savedNumber: 3 }), line(HOME, { savedNumber: 3 })]}
    />
  ),
};

export const SurvivorOut: Story = { render: () => <ReadGame outcome={{ enum: 'SurvivorWeekOutcome', value: 'ELIMINATED' }} /> };

export const NotInSlate: Story = {
  render: () => <ReadGame lock={{ isLocked: false, locksAt: GAME.startsAt }} notInSlate={{ topN: 25 }} sides={[line(AWAY), line(HOME)]} />,
};

export const Postponed: Story = { render: () => <ReadGame lock={{ isLocked: false, locksAt: null }} sides={[line(AWAY), line(HOME)]} status="POSTPONED" /> };

export const ToBeDecided: Story = { render: () => <ReadGame lock={{ isLocked: false, locksAt: null }} matchup="GB vs To be decided" sides={[line(AWAY), null]} /> };
