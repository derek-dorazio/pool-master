import type { StoryObj } from '@storybook/react-vite';
import { DataGrid, MetricGrid, SectionCard, SimpleTable } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { CupRaceChart } from './cup-race-chart';

/** Points are in tenths, as the API sends them. */
const line = (squadId: string, squadName: string, points: number[]) => ({ squadId, squadName, points });

const meta = {
  title: 'Championships/CupRaceChart',
  component: CupRaceChart,
  decorators: [(Story) => <SectionCard padded title="The race so far"><Story /></SectionCard>],
  args: {
    focusSquadId: 'squad-3',
    series: [
      line('squad-1', 'Casey Crushers', [0, 250, 250, 500, 680]),
      line('squad-2', 'Birdie Bandits', [0, 180, 430, 430, 610]),
      line('squad-3', 'Gimme Putts', [0, 150, 300, 480, 585]),
      line('squad-4', 'Fore Play', [0, 0, 180, 330, 330]),
      line('squad-5', 'Sand Trappers', [0, 120, 120, 120, 270]),
    ],
  },
  parameters: {
    inventory: [
      {
        piece: { CupRaceChart },
        kind: 'primitive',
        job: "The points race as lines: each squad's running total after every counted contest, the viewer's own drawn heavier.",
        useWhen: 'A page shows how the leaders of one points race got to where they are.',
        notWhen: [
          { when: "every squad's place and points are listed", use: { DataGrid } },
          { when: 'the figures are few and need no history', use: { MetricGrid } },
          { when: 'the points of each contest are to be read off', use: { SimpleTable } },
        ],
      },
    ],
  },
} satisfies GalleryMeta<typeof CupRaceChart>;

export default meta;
type Story = StoryObj<typeof meta>;

export const UnderWay: Story = {};

/** Before any contest has counted there is nothing to draw, and it says when there will be. */
export const NothingCounted: Story = { args: { series: [line('squad-1', 'Casey Crushers', [0]), line('squad-2', 'Birdie Bandits', [0])] } };
