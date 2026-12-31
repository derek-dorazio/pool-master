import { Button } from '../src/features/shared/ui/action-button';
import { ChoiceCard } from '../src/features/shared/ui/choice-card';
import { ChoiceList } from '../src/features/shared/ui/choice-list';
import { DataGrid } from '../src/features/shared/ui/data-grid';
import { DetailsPeek } from '../src/features/shared/ui/details-peek';
import { EnumBadge } from '../src/features/shared/ui/enum-badge';
import { FormDialog } from '../src/features/shared/ui/form-dialog';
import { FormPage } from '../src/features/shared/ui/form-page';
import { FormSection } from '../src/features/shared/ui/form-section';
import { Grid } from '../src/features/shared/ui/layout';
import { LinkTile } from '../src/features/shared/ui/link-tile';
import { LockedChoice } from '../src/features/shared/ui/locked-choice';
import { ToolsArea } from '../src/features/shared/ui/nav-menus';
import { Notice } from '../src/features/shared/ui/notice';
import { PageHeader } from '../src/features/shared/ui/page-header';
import { PickChoice } from '../src/features/shared/ui/pick-choice';
import { PublicInviteJoinPage } from '../src/features/shared/ui/page-templates';
import { RowActionsMenu } from '../src/features/shared/ui/row-actions-menu';
import { SectionCard } from '../src/features/shared/ui/section-card';
import { QueryState } from '../src/features/shared/ui/read-states';
import { StatStrip } from '../src/features/shared/ui/stat-strip';
import { StickyActionBar } from '../src/features/shared/ui/sticky-action-bar';
import { Switch } from '../src/features/shared/ui/switch';
import { ViewFilter } from '../src/features/shared/ui/view-filter';
import { WebAddressBox } from '../src/features/shared/ui/web-address-box';
import { WinnersBanner } from '../src/features/shared/ui/winners-banner';
import type { Composition } from './inventory';

/**
 * Six real member and commissioner tasks, each written as the shared pieces that draw it today
 * (#4253, from the UX review of the component set). A piece is named by the code, so a line
 * cannot outlive its piece. `stillOwed` says in words what the task draws by hand until its
 * piece is built; when that piece lands, its line moves up and the words go.
 */
export const COMPOSITIONS: readonly Composition[] = [
  {
    task: 'Join a league from an invite link',
    pieces: [
      { element: 'The page, its one action kept in reach on a phone, and why a join was refused', use: { PublicInviteJoinPage } },
    ],
    stillOwed: 'the team name and icon fields, which are not on the one form yet',
  },
  {
    task: 'Make picks for a week',
    pieces: [
      { element: 'Progress: picked, points, most possible', use: { StatStrip } },
      { element: 'Each group of games', use: { SectionCard } },
      { element: 'Each choice a member can still make, with its save, its refusal and the quiet "Saved"', use: { PickChoice } },
      { element: 'A side once picks have locked', use: { LockedChoice } },
      { element: 'A deadline or a lock the member must know', use: { Notice } },
      { element: 'Submit kept in reach on a phone', use: { StickyActionBar } },
    ],
    stillOwed: 'what is drawn inside a choice (a game\'s side, a player\'s row), and the entry name and tiebreaker beside Submit',
  },
  {
    task: 'Create a contest',
    pieces: [
      { element: 'Sport and league, down the side', use: { ChoiceList } },
      { element: 'The contests on offer, as equal tiles', use: { Grid } },
      { element: 'One contest on offer', use: { LinkTile } },
      { element: 'The set-up page with its one Save', use: { FormPage } },
      { element: 'Each part of the set-up', use: { FormSection } },
      { element: 'A format or rule choice that needs explaining', use: { ChoiceCard } },
      { element: 'A plan limit that stops the save', use: { Notice } },
    ],
    stillOwed: 'fields that appear after a choice, and the count of who a contest covers',
  },
  {
    task: 'Invite people to a league',
    pieces: [
      { element: 'The page title and its Invite people action', use: { PageHeader } },
      { element: 'The action that opens the invite form', use: { Button } },
      { element: 'The invite form', use: { FormDialog } },
      { element: 'The join link, in full, with Copy', use: { WebAddressBox } },
      { element: 'Invites sent, with Pending and Expired views', use: { DataGrid } },
      { element: 'Which invites show', use: { ViewFilter } },
      { element: 'An invite\'s status', use: { EnumBadge } },
      { element: 'Send again or revoke, from the row', use: { RowActionsMenu } },
    ],
    stillOwed: 'the invite form itself: the dialog form edits only and has no create mode yet, and it has no field that takes many email addresses',
  },
  {
    task: 'Change a league\'s settings',
    pieces: [
      { element: 'The commissioner area, its tools and the open tool\'s own tabs', use: { ToolsArea } },
      { element: 'One tab: a form page with its one Save', use: { FormPage } },
      { element: 'A setting that applies the moment it is flipped', use: { Switch } },
      { element: 'The danger zone', use: { SectionCard } },
      { element: 'Inactivate or delete, which asks first', use: { Button } },
    ],
    stillOwed: 'typing the league\'s name before it is deleted, which the button does not ask for yet, and each tab\'s fields and Save, because the form page is not on the one form yet',
  },
  {
    task: 'Read a leaderboard',
    pieces: [
      { element: 'The contest\'s name, status and tabs', use: { PageHeader } },
      { element: 'The contest\'s status', use: { EnumBadge } },
      { element: 'The winners, once it is final', use: { WinnersBanner } },
      { element: 'The table under every leaderboard, which the leaderboard kit in the contests feature draws', use: { DataGrid } },
      { element: 'Who an entry is', use: { DetailsPeek } },
      { element: 'The board loading, failed or empty', use: { QueryState } },
    ],
    stillOwed: 'nothing in the shared layer, but a page never puts a bare grid here: every leaderboard goes through the leaderboard kit, a product piece with no entry yet. Its entry cell and a phone\'s columns are still drawn by hand',
  },
];
