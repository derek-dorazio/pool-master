import type { StoryObj } from '@storybook/react-vite';
import { DataGrid, ListSection, QueryState, SectionCard } from '@/features/shared/ui';
import { listLeaguePaymentsQueryKey, listUserPaymentsQueryKey, type LeaguePayment, type UserPayment } from '@/lib/api';
import { withAnswers } from '@/test/gallery-answers';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { LeaguePaymentsSection, MyPaymentsSection } from './payment-history-sections';

const payment: LeaguePayment = {
  id: 'payment-1',
  amountCents: 2000,
  contest: { id: 'contest-1', status: 'OPEN' },
  description: 'Masters Pool: up to 100 entries',
  grantReason: null,
  paidAt: '2026-04-01T12:00:00.000Z',
  payer: { id: 'user-1', name: 'Casey Commissioner' },
};
const granted: LeaguePayment = { ...payment, id: 'payment-2', amountCents: 0, contest: null, grantReason: 'Charity pool', payer: null };
const mine: UserPayment = {
  id: 'payment-3',
  amountCents: 2000,
  description: 'Masters Pool: up to 100 entries',
  league: { id: 'league-1', leagueCode: 'BIGDAWGS', name: 'Big Dawgs' },
  paidAt: '2026-04-01T12:00:00.000Z',
};

const meta = {
  title: 'Billing/LeaguePaymentsSection',
  component: LeaguePaymentsSection,
  decorators: [withAnswers(
    [listLeaguePaymentsQueryKey({ path: { id: 'league-1' } }), { payments: [payment, granted] }],
    [listLeaguePaymentsQueryKey({ path: { id: 'league-2' } }), { payments: [] }],
    [listUserPaymentsQueryKey({ path: { userId: 'me' } }), { payments: [mine] }],
  )],
  args: { leagueCode: 'BIGDAWGS', leagueId: 'league-1' },
  parameters: {
    inventory: [
      {
        piece: { LeaguePaymentsSection },
        kind: 'composite',
        job: "A league's payment history, newest first: what each was for, when, who paid and how much. It reads the payments and draws loading, failed and empty itself.",
        useWhen: 'A page for the people who run a league shows what the league has paid.',
        notWhen: [
          { when: 'it is what the signed-in person paid, in any league', use: { MyPaymentsSection } },
          { when: 'the list is not payments', use: { ListSection } },
          { when: 'the rows need search, sort or filters', use: { DataGrid } },
        ],
        builtFrom: [{ SectionCard }, { QueryState }],
      },
      {
        piece: { MyPaymentsSection },
        kind: 'composite',
        job: 'What the signed-in person paid, in any of their leagues, each row opening its league. It reads the payments itself.',
        useWhen: "A page of the person's own account shows what they paid.",
        notWhen: [{ when: 'it is what one league paid, whoever paid it', use: { LeaguePaymentsSection } }],
        builtFrom: [{ SectionCard }, { QueryState }],
      },
    ],
  },
} satisfies GalleryMeta<typeof LeaguePaymentsSection>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A paid expansion that opens its contest, and a grant that says who gave it and why. */
export const OfALeague: Story = {};

export const None: Story = { args: { leagueId: 'league-2' } };

/** On My account: each row names and opens its league. */
export const Mine: Story = { render: () => <MyPaymentsSection /> };
