import { PRODUCT_NAME } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { skipToken, useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useLocation, type Params as RouteParams } from 'react-router';
import { useAuth } from '@/features/auth/auth-context';
import { parseChampionshipYearParam } from '@/features/championships/championship-year';
import { useCurrentChampionshipYear } from '@/features/championships/use-championship-query';
import { useLeagueContext } from '@/features/leagues/use-league-context';
import { FINDINGS_COUNT_HINT } from '@/features/root-admin/manage-navigation';
import { useSyncFindingCountsQuery } from '@/features/root-admin/use-sync-findings';
import { NavigationBar } from '@/features/shared/ui';
import { ACCOUNT_MENU } from './menus/account-menu';
import { LEAGUE_MENU } from './menus/league-menu';
import { MANAGE_FINDINGS_GROUP, MANAGE_MENU } from './menus/manage-menu';
import { resolveMenu, type Menu, type MenuViewer, type RecordReadState } from './menus/menu';
import { TOOLS_MENU } from './menus/tools-menu';
import { ACCOUNT_PAGES, LEAGUE_PAGES, MANAGE_PAGES, pageAt, PAGES, TOOLS_PAGES, type PageKey, type PageRow } from './pages';

/** A read that is never made: what a page whose record names no read asks for. */
const NO_RECORD_READ = { queryKey: ['navigation', 'no-record-read'], queryFn: skipToken } as const;

/** The page on screen, as each mode's navigation is given it. */
type OnPage = { page: PageKey; params: RouteParams };

/** How the read the page's record names stands, shared with the page through the query cache. */
function useRecordRead(menu: Menu, { page, params }: OnPage): RecordReadState {
  const read = menu.records.find((record) => record.pages.includes(page))?.read?.(params);
  const query = useQuery({ ...(read ?? NO_RECORD_READ), retry: false });
  return { answer: query.data, failed: query.isError };
}

/** The document's title as the built page shell gave it, before the app wrote any. */
let builtTitle: string | null = null;

/**
 * The tab title and the description tag, written here and nowhere else, from the page's registry
 * row: its name, led by the record's own name once the record's read has answered. A page whose
 * row says its built shell owns its head gets that head's title back and nothing written over it.
 */
function usePageHead(page: PageKey | null, recordName: string | undefined) {
  const row: PageRow | null = page === null ? null : PAGES[page];
  const ownedByPage = row === null || row.head === 'ownedByPage';
  const title = row === null || ownedByPage ? null : `${recordName ?? displayString(row.title)} · ${PRODUCT_NAME}`;
  const description = row?.description === undefined || ownedByPage ? null : displayString(row.description);
  useEffect(() => {
    builtTitle ??= document.title;
    document.title = title ?? builtTitle;
  }, [title]);
  useEffect(() => {
    if (description === null) return undefined;
    const tag = document.createElement('meta');
    tag.name = 'description';
    tag.content = description;
    document.head.append(tag);
    return () => tag.remove();
  }, [description]);
}

/** The league's bar and its rows, from the league menu, the page and the league context the pages already read. */
function LeagueNavigation({ leagueCode, on }: { leagueCode: string; on: OnPage }) {
  const { league, viewer } = useLeagueContext(leagueCode);
  // Only the pages that name no year ask for the league's current one: the others link to the year they show.
  const yearInAddress = parseChampionshipYearParam(on.params['year']);
  const namesNoYear = on.page === 'allYears' || on.page === 'teamAllTime';
  const currentChampionshipYear = useCurrentChampionshipYear(namesNoYear ? league?.id ?? '' : '');
  const year = yearInAddress ?? currentChampionshipYear;
  const menuViewer: MenuViewer = {
    mayOpen: (guard) => guard !== 'commissioner' || viewer.managesLeague,
    nameFacts: viewer.mySquadId === null ? ['viewerHasNoSquad'] : [],
    counts: {},
  };
  const recordRead = useRecordRead(LEAGUE_MENU, on);
  const { bar, endLink, record } = resolveMenu(LEAGUE_MENU, on.page, { ...on.params, year: year ?? undefined }, menuViewer, recordRead);
  usePageHead(on.page, record?.name?.(recordRead));
  return <NavigationBar {...bar} {...(endLink === undefined ? {} : { endLink })} mode="light" />;
}

/** Commissioner tools' bar and its rows, from the tools menu and the page, for those the API says manage the league. */
function ToolsNavigation({ leagueCode, on }: { leagueCode: string; on: OnPage }) {
  const { viewer } = useLeagueContext(leagueCode);
  const menuViewer: MenuViewer = { mayOpen: () => viewer.managesLeague, nameFacts: [], counts: {} };
  const recordRead = useRecordRead(TOOLS_MENU, on);
  const { bar, exit, record } = resolveMenu(TOOLS_MENU, on.page, on.params, menuViewer, recordRead);
  usePageHead(on.page, record?.name?.(recordRead));
  // The route's guard sends anyone else back to the league; the tools' bar is not drawn for them meanwhile.
  if (!viewer.managesLeague || exit === undefined) return null;
  return <NavigationBar {...bar} exit={exit} mode="tools" modeName={bar.label} />;
}

/** Manage's bar and its rows, from the Manage menu and the page, with the API's count of findings that need an action. */
function ManageNavigation({ on, pathname }: { on: OnPage; pathname: string }) {
  const { data: findingsCount, refetch: readFindingsCount } = useSyncFindingCountsQuery();
  const menuViewer: MenuViewer = {
    mayOpen: () => true,
    nameFacts: [],
    counts: findingsCount === undefined ? {} : { findingsNeedingAction: { value: findingsCount, hint: FINDINGS_COUNT_HINT } },
  };
  const recordRead = useRecordRead(MANAGE_MENU, on);
  const { bar, record } = resolveMenu(MANAGE_MENU, on.page, on.params, menuViewer, recordRead);
  usePageHead(on.page, record?.name?.(recordRead));
  // The count sits beside the findings' own list, so it is read again each time a Findings page
  // opens; a read already on its way (Manage opening on Findings) is not asked twice.
  const onFindings = bar.current === MANAGE_FINDINGS_GROUP;
  useEffect(() => {
    if (onFindings) void readFindingsCount({ cancelRefetch: false });
  }, [onFindings, pathname, readFindingsCount]);
  return <NavigationBar {...bar} mode="manage" modeName={bar.label} />;
}

/** My account's bar and its row, from the account menu and the page. */
function AccountNavigation({ on }: { on: OnPage }) {
  const { bar } = resolveMenu(ACCOUNT_MENU, on.page, on.params, { mayOpen: () => true, nameFacts: [], counts: {} }, { answer: undefined, failed: false });
  usePageHead(on.page, undefined);
  return <NavigationBar {...bar} mode="light" />;
}

/** A page with no navigation of its own still gets its tab title. */
function PageHead({ page }: { page: PageKey | null }) {
  usePageHead(page, undefined);
  return null;
}

/**
 * The app's navigation, drawn under the app bar, and the page's tab title. The page is the address
 * matched against the registry; the mode is the section its row is in; the bar, its rows and the
 * chosen item of each come from that mode's menu. No page renders navigation, sets a title or
 * passes either anything. The title is written for every visitor; a bar only for someone signed in.
 */
export function ShellNavigation() {
  const { pathname } = useLocation();
  const { isAuthenticated, isRootAdmin } = useAuth();
  const on = pageAt(pathname);
  const leagueCode = on?.params['leagueCode'];
  // Manage is the root admin's; the route's guard sends anyone else away, and no bar is drawn for them meanwhile.
  // A signed-out visitor gets no bar and none of a bar's reads, and still gets the page's tab title.
  if (!isAuthenticated) return <PageHead page={on?.page ?? null} />;
  if (on !== null && on.page in MANAGE_PAGES && isRootAdmin) return <ManageNavigation on={on} pathname={pathname} />;
  if (on !== null && on.page in ACCOUNT_PAGES) return <AccountNavigation on={on} />;
  // Commissioner tools sits under the league's address and has its own bar.
  if (on !== null && on.page in TOOLS_PAGES && leagueCode !== undefined) return <ToolsNavigation leagueCode={leagueCode} on={on} />;
  if (on !== null && on.page in LEAGUE_PAGES && leagueCode !== undefined) return <LeagueNavigation leagueCode={leagueCode} on={on} />;
  return <PageHead page={on?.page ?? null} />;
}
