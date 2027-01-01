import { displayString } from '@poolmaster/contract/display-strings';
import { useEffect } from "react";
import {
  Outlet,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router";
import { useAuth } from "@/features/auth/auth-context";
import { getLogger } from "@/lib/logger";
import { AccountMenu } from "@/features/account/account-menu";
import { MY_ACCOUNT_PATH } from "@/features/account/user-routing";
import { formatUserInitials } from "@/features/account/user-name";
import { CreateLeagueModal } from "@/features/leagues/create-league-modal";
import { JoinLeagueModal } from "@/features/leagues/join-league-modal";
import { buildCreateLeagueDestination } from "@/features/leagues/create-league-form";
import { useLeaguesQuery } from "@/features/leagues/use-leagues-query";
import { leagueChooserOf } from "./league-chooser-rows";
import { FORWARDS, pathTo } from "./navigation/pages";
import { ShellNavigation } from "./navigation/shell-navigation";
import { useOpenAtTop } from "./use-open-at-top";
import { AppFrame, type AppFrameLink } from "@/features/shared/ui";

/** The public How to Play (#803) and Plans (#973) pages: a signed-out visitor's links in the bar, and every page's footer. */
function publicLinks(place: "app-shell" | "app-shell-footer"): AppFrameLink[] {
  return [
    { label: displayString('page.appShell.appShellHowToPlay'), testId: `${place}-how-to-play`, to: pathTo("howToPlay") },
    { label: displayString('page.appShell.appShellPlans'), testId: `${place}-plans`, to: pathTo("plans") },
  ];
}

/** The address on screen with one more search param set: where a dialog the shell opens by a param is opened from. */
function withParam(searchParams: URLSearchParams, name: string): string {
  const next = new URLSearchParams(searchParams);
  next.set(name, "1");
  return `?${next.toString()}`;
}

export function AppShell() {
  useOpenAtTop();
  const location = useLocation();
  const navigate = useNavigate();
  const { leagueCode } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const auth = useAuth();
  const logger = getLogger().child({
    feature: "app-shell",
  });
  const manageStart = FORWARDS.manage.path;
  const isManageRoute =
    location.pathname === manageStart || location.pathname.startsWith(`${manageStart}/`);
  const shouldLoadLeagueShell =
    auth.isAuthenticated && !auth.isRootAdmin && !isManageRoute;
  const { query: leaguesQuery, leagues, commissionerLeagueIds, offeredLeagues } = useLeaguesQuery({
    enabled: shouldLoadLeagueShell,
  });
  const activeLeagueCode = leagueCode ?? null;
  const isCreateLeagueOpen = searchParams.get("createLeague") === "1";
  const isJoinLeagueOpen = searchParams.get("joinLeague") === "1";
  function closeCreateLeague() {
    logger.debug(
      {
        action: "appShell.createLeagueModal.closed",
        data: {
          from: location.pathname,
        },
      },
      "Closed create-league modal from app shell",
    );
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("createLeague");
    setSearchParams(nextParams, { replace: true });
  }

  /** Join a league by code (#3436), opened from the league chooser like Create league. */
  function closeJoinLeague() {
    logger.debug(
      {
        action: "appShell.joinLeagueModal.closed",
        data: {
          from: location.pathname,
        },
      },
      "Closed join-league modal from app shell",
    );
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete("joinLeague");
    setSearchParams(nextParams, { replace: true });
  }

  useEffect(() => {
    if (!shouldLoadLeagueShell || !leaguesQuery.isError) {
      return;
    }

    logger.warn(
      {
        action: "appShell.leagues.failed",
        err:
          leaguesQuery.error instanceof Error ? leaguesQuery.error : undefined,
        data: {
          path: location.pathname,
        },
      },
      "App shell failed to load leagues for the authenticated user",
    );
  }, [
    leaguesQuery.error,
    leaguesQuery.isError,
    location.pathname,
    logger,
    shouldLoadLeagueShell,
  ]);

  useEffect(() => {
    if (!shouldLoadLeagueShell || !leagues) {
      return;
    }

    logger.info(
      {
        action: "appShell.loaded",
        data: {
          path: location.pathname,
          activeLeagueCode,
          leagueCount: leagues.length,
        },
      },
      "Loaded authenticated app shell state",
    );
  }, [
    activeLeagueCode,
    leagues,
    location.pathname,
    logger,
    shouldLoadLeagueShell,
  ]);

  const account = auth.isAuthenticated ? (
    <AccountMenu
      initials={formatUserInitials(auth.user?.firstName, auth.user?.lastName)}
      isRootAdmin={auth.isRootAdmin}
      profilePath={MY_ACCOUNT_PATH}
      userName={auth.user?.name ?? displayString('page.appShell.appShellAccount')}
      onLogout={async () => {
        logger.info(
          {
            action: "appShell.logout.started",
            data: {
              userId: auth.user?.id ?? null,
            },
          },
          "Started logout from the app shell",
        );

        await auth.clearSession();
        void navigate(pathTo("landing"), { replace: true });
        logger.info(
          {
            action: "appShell.logout.completed",
            data: {
              userId: auth.user?.id ?? null,
            },
          },
          "Completed logout from the app shell",
        );
      }}
    />
  ) : null;

  return (
    <>
      <AppFrame
        chooser={shouldLoadLeagueShell
          ? leagueChooserOf({
            activeLeagueCode,
            commissionerLeagueIds,
            leagues: leagues ?? [],
            offeredLeagues: offeredLeagues ?? [],
            createLeague: { search: withParam(searchParams, "createLeague") },
            joinLeague: { search: withParam(searchParams, "joinLeague") },
          })
          : undefined}
        end={account === null ? { links: publicLinks("app-shell") } : { account }}
        footerLinks={publicLinks("app-shell-footer")}
        home={pathTo("landing")}
        navigation={<ShellNavigation />}
      >
        <Outlet />
      </AppFrame>

      {shouldLoadLeagueShell ? (
        <JoinLeagueModal isOpen={isJoinLeagueOpen} onClose={closeJoinLeague} />
      ) : null}
      {shouldLoadLeagueShell ? (
        <CreateLeagueModal
          isOpen={isCreateLeagueOpen}
          onClose={closeCreateLeague}
          onCreated={(leagueCode) => {
            closeCreateLeague();
            logger.info(
              {
                action: "appShell.createLeagueModal.completed",
                data: {
                  leagueCode,
                },
              },
              "Created a league from the app shell modal",
            );
            void navigate(buildCreateLeagueDestination(leagueCode), {
              replace: true,
            });
          }}
        />
      ) : null}
    </>
  );
}
