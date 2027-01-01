import type { StoryObj } from '@storybook/react-vite';
import { ChoiceList, FilterPicker, FormPage, PageTabs } from '@/features/shared/ui';
import type { GalleryMeta } from '../../../../.storybook/inventory';
import type { FilterableSport } from './sport-league-choice';
import { SportLeagueChooser } from './sport-league-chooser';

const league = (name: string) => ({ name, urlSegment: name.toLowerCase().replaceAll(' ', '-') });
const football: FilterableSport = { sport: 'FOOTBALL', urlSegment: 'football', name: 'Football', count: 6, leagues: [league('NFL'), league('College Football')] };
const golf: FilterableSport = { sport: 'GOLF', urlSegment: 'golf', name: 'Golf', count: 3, leagues: ['PGA Tour', 'LPGA Tour', 'DP World Tour', 'LIV Golf', 'Champions Tour'].map(league) };
const inUse = { name: 'Used this year', short: 'Used' };

const meta = {
  title: 'Sport leagues/SportLeagueChooser',
  component: SportLeagueChooser,
  args: { choice: { sport: null, league: null }, shownOn: 'computer', sports: [football, golf], testId: 'story-leagues' },
  globals: { viewport: { value: 'desktop', isRotated: false } },
  parameters: {
    inventory: [
      {
        piece: { SportLeagueChooser },
        kind: 'composite',
        job: 'Every sport and its leagues to choose from, kept in the address: an indented list down the side of a computer, one grouped picker on a phone. A page places it once for each (`shownOn`) and reads the choice with `useSportLeagueChoice`.',
        useWhen: 'Choosing a sport league, on any page.',
        notWhen: [
          { when: 'the choices are not sport leagues', use: { ChoiceList } },
          { when: 'one filter of a few choices narrows a list', use: { FilterPicker } },
          { when: 'it switches between a few views of one page', use: { PageTabs } },
          { when: 'it is a field of a form, sent with its Save', use: { FormPage } },
        ],
        builtFrom: [{ ChoiceList }, { FilterPicker }],
      },
    ],
  },
} satisfies GalleryMeta<typeof SportLeagueChooser>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Nothing chosen: each sport lists its first leagues, and "+ N more" opens the sport. */
export const EverySport: Story = {};

/** One league chosen: its sport is open and the others fold. */
export const OneLeague: Story = { args: { choice: { sport: golf, league: golf.leagues[0] } } };

/** Create contest: the league's own sports leagues first, a mark on each in use, and no "All sports". */
export const WithYourLeagues: Story = {
  args: {
    choice: { sport: football, league: football.leagues[0] },
    pinned: { title: 'Your leagues', leagues: [{ ...league('NFL'), mark: inUse, sportUrlSegment: 'football' }] },
    sports: [{ ...football, count: undefined, leagues: [{ ...league('NFL'), mark: inUse }, league('College Football')] }, { ...golf, count: undefined }],
    withAllSports: false,
  },
};

/** The same piece on a phone. */
export const OnAPhone: Story = { args: { shownOn: 'phone' }, globals: { viewport: { value: 'phone', isRotated: false } } };
