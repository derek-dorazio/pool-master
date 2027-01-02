import type { StoryObj } from '@storybook/react-vite';
import { ContestType, Sport } from '@poolmaster/contract';
import { Icon, OneLineRow, Row, Stack, StepStrip } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { HowItWorksStrip } from './how-it-works';
import { FormatIllustration, SportIllustration, StepIllustration } from './illustrations';

const meta = {
  title: 'Contest types/FormatIllustration',
  component: FormatIllustration,
  args: { contestType: ContestType.BRACKET, size: 'besideIntro' },
  parameters: {
    inventory: [
      {
        piece: { FormatIllustration },
        kind: 'primitive',
        job: "A contest type's drawn picture, always beside its name. `size` names where it stands: a tile, a row's frame, a small thumbnail, or beside a page's opening words.",
        useWhen: 'A contest type is shown by picture and name.',
        notWhen: [
          { when: 'it is a sport', use: { SportIllustration } },
          { when: 'it is one of the three steps of how a pool runs', use: { StepIllustration } },
          { when: 'it only marks an action or a fact', use: { Icon } },
        ],
      },
      {
        piece: { SportIllustration },
        kind: 'primitive',
        job: "A sport's drawn picture as a small round mark. It says the sport to a screen reader, unless its name stands beside it (`decorative`).",
        useWhen: 'Sports are listed in a line too short for their names.',
        notWhen: [
          { when: 'it is a contest type', use: { FormatIllustration } },
          { when: 'it only marks an action or a fact', use: { Icon } },
        ],
      },
      {
        piece: { StepIllustration },
        kind: 'primitive',
        job: "The picture of one step of how a pool runs, as wide as its step.",
        useWhen: 'The three steps are drawn in a new arrangement.',
        notWhen: [
          { when: 'the three steps are shown as they are today', use: { HowItWorksStrip } },
          { when: 'it is a contest type', use: { FormatIllustration } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof FormatIllustration>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every contest type at the size of a small thumbnail. */
export const EveryContestType: Story = {
  render: () => <Row>{Object.values(ContestType).map((contestType) => <FormatIllustration contestType={contestType} key={contestType} size="thumbnail" />)}</Row>,
};

/** Across a tile, as How to Play draws it. */
export const AcrossATile: Story = { args: { size: 'tile' } };

/** On an open tile, which is as wide as the grid: every drawing is whole and centred. */
export const OnAnOpenTile: Story = {
  render: () => <Stack>{Object.values(ContestType).map((contestType) => <FormatIllustration contestType={contestType} key={contestType} size="openTile" />)}</Stack>,
};

/** Every sport's round mark, on one line. */
export const EverySport: Story = {
  render: () => <OneLineRow itemPx={24} items={Object.values(Sport).map((sport) => ({ key: sport, node: <SportIllustration decorative sport={sport} /> }))} label="Every sport" />,
};

/** The three steps' pictures. */
export const Steps: Story = {
  render: () => <StepStrip steps={(['league', 'contest', 'live'] as const).map((step) => ({ picture: <StepIllustration step={step} />, title: step }))} />,
};
