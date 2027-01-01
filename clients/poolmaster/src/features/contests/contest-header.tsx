import { displayString } from '@poolmaster/contract/display-strings';
import type { ReactNode } from 'react';
import type { ContestEntryStatus } from '@poolmaster/contract';
import { Navigate, useLocation } from 'react-router';
import type { ContestDetailDto } from '@/lib/api';
import { buildLeagueContestPath } from '@/features/leagues/league-routing';
import { useLeagueContextById } from '@/features/leagues/use-league-context';
import { EnumBadge, Notice, Page, type PageFacts, type PageReads, type Read, type Reads, type ReadsData, type WayBack, type WayBackOf } from '@/features/shared/ui';
import { EntryStatusPeek, type EntryStatusFact } from './entry-status-peek';
import { describeScheduleChanges, type ScheduledEvent } from './schedule-changes';
import { useContestLeagueCode } from './use-contest-league';

/** What a contest page's frame reads of its contest. */
type FramedContest = Pick<ContestDetailDto, 'championshipYear' | 'id' | 'leagueId' | 'name' | 'sportEvents' | 'status'>;

/**
 * Where a contest page belongs when its URL names another league (#1412): the same page under the
 * contest's own league, or null while the league loads, when the URL is right, or when the league
 * can't be read (the page then shows as it is).
 */
function useOwnLeagueAddress(leagueId: string, leagueCode: string): string | null {
  const location = useLocation();
  const { league } = useLeagueContextById(leagueId);
  if (!league || league.leagueCode.toLowerCase() === leagueCode.toLowerCase()) {
    return null;
  }
  const segments = location.pathname.split('/');
  const codeAt = segments.indexOf('league') + 1;
  if (codeAt === 0) {
    return null;
  }
  segments[codeAt] = encodeURIComponent(league.leagueCode);
  return `${segments.join('/')}${location.search}${location.hash}`;
}

/** A contest page's header as data: what `Page` takes of one, with the title and status badge the contest supplies. */
type ContestHeader = Pick<PageFacts, 'actions' | 'description' | 'facts' | 'titleAside'> & {
  /** The status slot: the contest's status badge unless the page says otherwise, none for null. */
  status?: ReactNode;
  /** The heading; the contest's name unless the page is about one entry. */
  title?: string;
};

type PlainFrameProps = {
  /** The page's body, under the header. */
  children?: ReactNode;
  header?: ContestHeader;
  reads?: never;
  testId: string;
};

/** Or what the page waits on before it can say what it is about, as `Page` takes it. */
type ReadingFrameProps<TReads extends Reads> = PageReads<TReads> & {
  children: (data: ReadsData<TReads>) => ReactNode;
  header: (data: ReadsData<TReads>) => ContestHeader;
};

function waitsOnReads<TReads extends Reads>(page: PlainFrameProps | ReadingFrameProps<TReads>): page is ReadingFrameProps<TReads> {
  return page.reads !== undefined;
}

/**
 * Every contest page's frame: a `Page` whose title is the contest's name and whose status slot
 * holds the contest's status badge, with the notice of a cancelled event as its first section. A
 * contest has one page, whose view follows its stage (#1739), so the frame carries no tabs. The
 * way back to the contest's list, and from an entry to its contest, is the navigation's, which the
 * app shell draws (#4309). A URL naming another league is replaced with the contest's own league's
 * (#1412).
 */
export function ContestPageFrame<TReads extends Reads = never>({ contest, scheduledEvents = contest.sportEvents, ...page }: {
  contest: FramedContest;
  /** The events the cancelled notice reads: the contest's as loaded, unless the page has a newer answer of them. */
  scheduledEvents?: readonly ScheduledEvent[];
} & (PlainFrameProps | ReadingFrameProps<TReads>)) {
  const ownLeagueAddress = useOwnLeagueAddress(contest.leagueId, useContestLeagueCode());
  if (ownLeagueAddress) {
    return <Navigate replace to={ownLeagueAddress} />;
  }
  const headerOf = ({ status = <EnumBadge enum="ContestStatus" value={contest.status} />, title = contest.name, ...header }: ContestHeader = {}): PageFacts => ({ ...header, status, title });
  const notice = <ScheduleChangeNotice sportEvents={scheduledEvents} />;
  if (!waitsOnReads(page)) {
    return <Page header={headerOf(page.header)} testId={page.testId}>{notice}{page.children}</Page>;
  }
  const { children, header, ...reading } = page;
  return (
    <Page {...reading} header={(data) => headerOf(header(data))}>
      {(data) => <>{notice}{children(data)}</>}
    </Page>
  );
}

/**
 * The one line under every contest page's header while an event of the contest is cancelled
 * (#1768), the same on every contest type's board and pick screen.
 */
function ScheduleChangeNotice({ sportEvents }: { sportEvents: readonly ScheduledEvent[] }) {
  const line = describeScheduleChanges(sportEvents);
  return line ? <Notice data-testid="contest-schedule-notice" tone="warning">{line}</Notice> : null;
}

/** What a pick page's header says of the entry, from its picks. */
type EntryHeader = {
  /** The contest's phase as the page words it. */
  phaseLabel: string;
  /** The contest's rules as the page names them, such as a pick'em's mode; in the status callout. */
  rules?: string[];
  status: ContestEntryStatus;
  /** The page's own lines in the status callout, after the contest's phase. */
  statusFacts?: EntryStatusFact[];
  /** Where the entry stands, in one short line under its name. */
  statusLine: string;
  title: string;
};

/**
 * A pick page's frame (#1296, #1769): the entry's name with its status icon beside it, and
 * under the name a status line saying where the entry stands ("Not submitted · submit by Thu
 * 8:15 PM", "Out in Week 9"), then the page's picks. The status, contest phase, the contest's
 * rules and the dates sit in the icon's callout so the page opens on its picks.
 *
 * It takes the picks read itself, so a pick page holds its header's place while they load and draws
 * no waiting or failed state of its own. Picks that are not there, or not this viewer's, lead back
 * to the contest.
 */
export function ContestEntryFrame<TReads extends Read>({ children, contest, entry, header, ...reading }: Omit<PageReads<TReads>, 'wayBack'> & {
  /** The pick sections, which only run once the picks are there. */
  children: (picks: ReadsData<TReads>) => ReactNode;
  contest: FramedContest;
  /** The entry's own read, for its dates. */
  entry: { createdAt?: string | null; updatedAt?: string | null };
  header: (picks: ReadsData<TReads>) => EntryHeader;
}) {
  const wayBack: WayBack = { back: { label: displayString('page.contests.entryBackToContest', { contest: contest.name }), to: buildLeagueContestPath(useContestLeagueCode(), contest.id) } };
  return (
    <ContestPageFrame
      {...reading}
      contest={contest}
      header={(picks) => {
        const { phaseLabel, rules = [], status, statusFacts = [], statusLine, title } = header(picks);
        const facts = rules.length > 0 ? [{ id: 'rules', label: displayString('page.contests.headerRules'), value: rules.join(' · ') }, ...statusFacts] : statusFacts;
        return {
          facts: [{ kind: 'text', text: statusLine }],
          status: null,
          title,
          titleAside: <EntryStatusPeek entry={entry} facts={facts} phaseLabel={phaseLabel} status={status} />,
        };
      }}
      wayBack={wayBack as WayBackOf<TReads>}
    >
      {children}
    </ContestPageFrame>
  );
}
