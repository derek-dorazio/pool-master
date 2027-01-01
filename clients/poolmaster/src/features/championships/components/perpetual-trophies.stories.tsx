import type { StoryObj } from '@storybook/react-vite';
import { ListSection, SectionCard, SectionRows, TrophyMark, WinnersBanner } from '@/features/shared/ui';
import { listPerpetualTrophiesQueryKey, type PerpetualTrophyDto } from '@/lib/api';
import { withAnswers } from '@/test/gallery-answers';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { PerpetualTrophies, SquadPerpetualPlates } from './perpetual-trophies';

const casey = { squadId: 'squad-1', squadName: 'Casey Crushers', squadIconKey: 'CAPTAIN_SMILE_FIELD' } as const;
const birdies = { squadId: 'squad-2', squadName: 'Birdie Bandits', squadIconKey: 'CAPTAIN_SMILE_FIELD' } as const;
const plate = { seasonId: 'season-2026', seasonName: '2026', year: 2026, winners: [casey, birdies] };
const trophy: PerpetualTrophyDto = {
  templateId: 'template-1',
  slotDefinitionIds: [],
  name: 'US Open Bracket',
  sportLeagueName: 'ATP',
  contestType: 'BRACKET',
  plates: [plate, { ...plate, seasonId: 'season-2025', seasonName: '2025', year: 2025, winners: [] }, { ...plate, seasonId: 'season-2024', seasonName: '2024', year: 2024, winners: [birdies] }],
};

const meta = {
  title: 'Championships/PerpetualTrophies',
  component: PerpetualTrophies,
  decorators: [withAnswers([listPerpetualTrophiesQueryKey({ path: { id: 'league-1' } }), { trophies: [trophy, { ...trophy, templateId: 'template-2', name: 'Masters Tiered', sportLeagueName: 'PGA Tour' }] }])],
  args: { leagueId: 'league-1' },
  parameters: {
    inventory: [
      {
        piece: { PerpetualTrophies },
        kind: 'composite',
        job: "The league's perpetual trophies: one for each contest it runs Season after Season, with a plate per Season naming its winners. It reads them itself, and draws nothing for a league with none.",
        useWhen: "A page shows the league's trophies of every year.",
        notWhen: [
          { when: "it is one squad's trophy case", use: { SquadPerpetualPlates } },
          { when: 'it names who won one contest or cup', use: { WinnersBanner } },
          { when: 'the list is not trophies', use: { ListSection } },
        ],
        builtFrom: [{ SectionCard }],
      },
      {
        piece: { SquadPerpetualPlates },
        kind: 'composite',
        job: "The perpetual trophy plates one squad's name is on, as rows that sit inside the section's own `SectionRows`.",
        useWhen: "A squad's trophy case lists what it has won.",
        notWhen: [
          { when: "it is every winner of the league's trophies", use: { PerpetualTrophies } },
          { when: 'it is the mark of one cup or trophy beside a name', use: { TrophyMark } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof PerpetualTrophies>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Shared winners, a Season with no result, and two trophies. */
export const OfALeague: Story = {};

export const OnASquadsTrophyCase: Story = {
  render: () => <SectionCard title="Trophy case"><SectionRows><SquadPerpetualPlates plates={[{ trophy, plate }]} /></SectionRows></SectionCard>,
};
