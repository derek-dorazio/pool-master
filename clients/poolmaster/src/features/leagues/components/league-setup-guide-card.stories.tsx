import type { StoryObj } from '@storybook/react-vite';
import { Button, CheckList, LinkButton, ListSection, NumberedSteps, SectionCard, StageTrack, StatusBadge } from '@/features/shared/ui';
import { getLeagueSetupGuideQueryKey, type LeagueSetupGuideDto } from '@/lib/api';
import { withAnswers } from '@/test/gallery-answers';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import { LeagueSetupGuideCard } from './league-setup-guide-card';

const guide: LeagueSetupGuideDto = {
  isShown: true,
  steps: [
    { step: 'INVITE_MEMBERS', isDone: true, doneBy: 'EMAILS_INVITED' },
    { step: 'CHOOSE_FAVORITES', isDone: false, doneBy: null },
    { step: 'CHOOSE_CHAMPIONSHIPS', isDone: false, doneBy: null },
    { step: 'REVIEW_SETTINGS', isDone: false, doneBy: null },
    { step: 'CREATE_CONTEST', isDone: false, doneBy: null },
  ],
};

const meta = {
  title: 'Leagues/LeagueSetupGuideCard',
  component: LeagueSetupGuideCard,
  decorators: [withAnswers([getLeagueSetupGuideQueryKey({ path: { id: 'league-1' } }), { guide }])],
  args: { leagueCode: 'BIGDAWGS', leagueId: 'league-1' },
  parameters: {
    inventory: [
      {
        piece: { LeagueSetupGuideCard },
        kind: 'composite',
        job: "A new league's setup steps for its commissioners: each done or with a button to the page where it is done, and Hide guide, which asks first. It reads the guide, runs the hide, and draws nothing while it loads, when the read fails or once the guide is over: whether the card exists is what the read answers.",
        useWhen: "A commissioner's page should lead a new league through being set up.",
        notWhen: [
          { when: 'it checks whether one thing is ready and links nowhere', use: { CheckList } },
          { when: 'it shows the stage one thing is at', use: { StageTrack } },
          { when: 'it explains how something works, for anyone', use: { NumberedSteps } },
          { when: 'the rows are data, not steps', use: { ListSection } },
        ],
        builtFrom: [{ SectionCard }, { Button }, { LinkButton }, { StatusBadge }],
      },
    ],
  },
} satisfies GalleryMeta<typeof LeagueSetupGuideCard>;

export default meta;
type Story = StoryObj<typeof meta>;

/** One step done. Hide guide asks; the gallery has no API, so its answer is a refusal inside the question. */
export const OneStepDone: Story = {};
