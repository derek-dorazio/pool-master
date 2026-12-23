import { displayString } from '@poolmaster/contract/display-strings';
import { LeagueStatus } from '@poolmaster/contract';
import { ChevronDown, LogIn } from "lucide-react";
import type { LeagueDto, LeagueOpenContestsDto } from '@/lib/api';
import { LeagueOpenContests } from '@/features/leagues/league-open-contests';
import { getLogger } from "@/lib/logger";
import {
  cn,
  DropdownMenu,
  DropdownMenuCheck,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuItemText,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Text,
} from "@/features/shared/ui";
import {
  buildLeaguePath,
  rememberRecentLeagueCode,
} from "@/features/leagues/league-routing";
import { LeagueIcon } from "@/features/leagues/league-icon";


type LeagueSelectorProps = {
  activeLeagueCode?: string | null;
  /** Placement in the app bar, which gives the selector its own full-width row on a phone. */
  className?: string;
  // #202 (A8) — which of these leagues the viewer commissions travels beside the list, not on
  // each league row.
  commissionerLeagueIds: ReadonlySet<string>;
  leagues: LeagueDto[];
  /** The leagues the selector lists, as the API offers them (#3169). */
  offeredLeagues: LeagueDto[];
  /** What each league has open, as the leagues list answers it (#3169). */
  openContestsByLeagueId: ReadonlyMap<string, LeagueOpenContestsDto>;
  onCreateLeague: () => void;
  /** Opens the join-by-code form (#3436): the way into another league for someone already in one. */
  onJoinLeague: () => void;
  onNavigate: (path: string) => void;
};

/**
 * The league picker in the app bar: a wide, squared control whose width never follows the
 * league's name (a long name ends in an ellipsis inside it), opening the list of the viewer's
 * leagues with the current one checked, then Join another league and Create league.
 */
export function LeagueSelector({
  activeLeagueCode,
  className,
  commissionerLeagueIds,
  leagues,
  offeredLeagues: selectorLeagues,
  openContestsByLeagueId,
  onCreateLeague,
  onJoinLeague,
  onNavigate,
}: LeagueSelectorProps) {
  const logger = getLogger().child({
    feature: "league-selector",
  });
  const activeLeague =
    leagues.find((league) => league.leagueCode === activeLeagueCode) ?? null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "flex h-12 min-w-0 items-center gap-2.5 rounded-md border border-inverse-border bg-on-inverse-subtle px-3.5 text-left text-on-inverse transition hover:bg-on-inverse-hover data-[state=open]:bg-on-inverse-hover lg:max-w-[34rem] lg:flex-1",
          className,
        )}
        testId="league-selector-toggle"
      >
        <span className="flex h-7 w-7 flex-none items-center justify-center rounded-md bg-primary text-primary-foreground">
          <LeagueIcon iconKey={activeLeague?.iconKey} size="sm" />
        </span>
        <Text className="flex-none" variant="displayLabel">
          {displayString('page.appShell.leagueSelectorLeague')}
        </Text>
        <Text className="min-w-0 flex-1" size="base" truncate variant="display">
          {activeLeague?.name ?? displayString('page.appShell.leagueSelectorSelectLeague')}
        </Text>
        <ChevronDown aria-hidden="true" className="h-4 w-4 flex-none opacity-70" strokeWidth={2.5} />
      </DropdownMenuTrigger>

      <DropdownMenuContent testId="league-selector-menu" width="lg">
        <DropdownMenuLabel>{displayString('page.appShell.leagueSelectorYourLeagues')}</DropdownMenuLabel>
        {selectorLeagues.map((league) => {
          const isCurrent = league.leagueCode === activeLeagueCode;
          const isCommissioner = commissionerLeagueIds.has(league.id);
          return (
            <DropdownMenuItem
              data-testid={`league-selector-option-${league.leagueCode}`}
              isSelected={isCurrent}
              key={league.id}
              onSelect={() => {
                rememberRecentLeagueCode(league.leagueCode);
                logger.info(
                  {
                    action: "leagueSelector.navigate",
                    data: {
                      leagueCode: league.leagueCode,
                    },
                  },
                  "Selected league from the league selector",
                );
                onNavigate(buildLeaguePath(league.leagueCode));
              }}
            >
              <span
                className={cn(
                  "flex h-8 w-8 flex-none items-center justify-center rounded-md",
                  isCurrent ? "bg-primary text-primary-foreground" : "bg-muted text-foreground",
                )}
              >
                <LeagueIcon iconKey={league.iconKey} size="sm" />
              </span>
              <DropdownMenuItemText
                detail={
                  league.status === LeagueStatus.ACTIVE
                    ? <ActiveLeagueDetail isCommissioner={isCommissioner} open={openContestsByLeagueId.get(league.id)} />
                    : displayString('page.appShell.leagueSelectorNotCurrentlyActive')
                }
                isMuted={league.status !== LeagueStatus.ACTIVE}
                name={league.name}
              />
              {isCurrent ? <DropdownMenuCheck /> : null}
            </DropdownMenuItem>
          );
        })}

        {selectorLeagues.length > 0 ? <DropdownMenuSeparator /> : null}
        <DropdownMenuItem
          data-testid="league-selector-join"
          onSelect={() => {
            logger.info(
              {
                action: "leagueSelector.joinRequested",
              },
              "Requested joining a league from the selector",
            );
            onJoinLeague();
          }}
        >
          <Text
            className="flex h-8 w-8 flex-none items-center justify-center rounded-md border border-dashed border-muted-foreground"
            tone="muted"
          >
            <LogIn aria-hidden="true" className="h-4 w-4" />
          </Text>
          <DropdownMenuItemText name={displayString('page.appShell.leagueSelectorJoinLeague')} />
        </DropdownMenuItem>
        <DropdownMenuItem
          data-testid="league-selector-create"
          onSelect={() => {
            logger.info(
              {
                action: "leagueSelector.createRequested",
              },
              "Requested league creation from the selector",
            );
            onCreateLeague();
          }}
        >
          <Text
            className="flex h-8 w-8 flex-none items-center justify-center rounded-md border border-dashed border-muted-foreground"
            size="lg"
            tone="muted"
          >
            +
          </Text>
          <DropdownMenuItemText name="Create league" />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** An active league's line under its name: Commissioner where the viewer runs it, then what it has open. Never its code (ux-rules). */
function ActiveLeagueDetail({ isCommissioner, open }: { isCommissioner: boolean; open: LeagueOpenContestsDto | undefined }) {
  if (!isCommissioner && open === undefined) return null;
  return (
    <>
      {isCommissioner ? displayString('page.appShell.leagueSelectorCommissioner') : null}
      {isCommissioner && open !== undefined ? " · " : null}
      <LeagueOpenContests open={open} />
    </>
  );
}
