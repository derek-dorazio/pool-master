import type { StoryObj } from '@storybook/react-vite';
import { Button, LinkButton, PageHeader } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { StartEntryButton } from './index';

const meta = {
  title: 'Contests/StartEntryButton',
  component: StartEntryButton,
  args: {
    action: 'make-picks',
    contest: { id: 'contest-1' },
    label: 'Make your picks',
    leagueCode: 'BIGDAWGS',
    testId: 'start-entry',
  },
  parameters: {
    inventory: [
      {
        piece: { StartEntryButton },
        kind: 'composite',
        job: 'Starts a new entry for the viewer\'s team and opens its pick screen at once. It runs the write itself, and a refusal shows in the app message. `firstEntryAction` names a first entry by whether the contest\'s members choose their own picks. `useStartEntry` answers the same press as `actionOf` data.',
        useWhen: 'The API says the viewer may enter a contest, or add another entry to it.',
        notWhen: [
          { when: 'the entry exists and the button opens its picks', use: { LinkButton } },
          { when: 'the slot takes actions as data, as a page header and an empty list do: give it `useStartEntry`', use: { PageHeader } },
          { when: 'the press writes something else', use: { Button } },
        ],
        builtFrom: [{ Button }],
      },
    ],
  },
} satisfies GalleryMeta<typeof StartEntryButton>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The one way into a contest whose members pick. */
export const FirstEntry: Story = {};

/** Into a contest whose draw deals the picks. */
export const JoinTheDraw: Story = { args: { action: 'join-draw', label: 'Join the draw' } };

/** Beside another action, such as Edit picks. */
export const AnotherEntry: Story = { args: { action: 'add-entry', label: 'Add entry', size: 'sm', variant: 'secondary' } };
