import { useMemo, useState } from "react";
import { Navigate, Outlet, useLocation } from "react-router";
import { Breadcrumbs, ToolsArea } from "@/features/shared/ui";
import {
  buildManageTabs,
  getManageBreadcrumbLabel,
  MANAGE_LANDING_PATH,
  type SportAddress,
} from "./manage-navigation";
import { useSportsQuery } from "./use-sport-catalog";
import { useSyncFindingCountsQuery } from "./use-sync-findings";
import {
  ManageBreadcrumbContext,
  type ManageBreadcrumbContextValue,
} from "./manage-breadcrumb-context";

type BreadcrumbOverrides = Record<string, string>;

/**
 * The trail from the open tab down to the page, shown only on a page deeper than its tab. Under
 * `sports/<sport>/` it starts at the sport and skips the sport's old list pages, which now open
 * Sports; a League or Event page draws its own trail in its header, so it gets none here.
 */
function buildBreadcrumbs(pathname: string, overrides: BreadcrumbOverrides, sports: readonly SportAddress[]) {
  // The layout is mounted at /manage, so every path it draws a trail for starts there.
  const segments = pathname.split("/").filter(Boolean);
  const relevantSegments = segments.slice(segments.indexOf("manage") + 1);
  const underSport = relevantSegments[0] === "sports" && relevantSegments.length > 2;
  const ownsTrail = relevantSegments[2] === "leagues" || relevantSegments[2] === "events";
  if (underSport && ownsTrail && relevantSegments.length > 3 && relevantSegments[3] !== "new") {
    return [];
  }
  // Customers' and Findings' own tabs name the view, so their tab pages show no trail.
  if (relevantSegments[0] === "customers" || (relevantSegments[0] === "findings" && relevantSegments[1] === "starting-soon")) {
    return [];
  }
  return relevantSegments
    .map((segment, index) => ({
      index,
      label: overrides[segment] ?? getManageBreadcrumbLabel(relevantSegments, index, sports),
      href: `/manage/${relevantSegments.slice(0, index + 1).join("/")}`,
    }))
    .filter(({ index }) => !underSport || (index !== 0 && index !== 2))
    .map(({ label, href }) => ({ label, href }));
}

/** `/manage` itself, and the old Manage links, open the first tab. */
export function ManageLandingRedirect() {
  return <Navigate replace to={MANAGE_LANDING_PATH} />;
}

/**
 * The root-admin area on the commissioner tools frame (#1620): the slim band with the way out,
 * Manage's tools as top tabs, a second row under Customers, then the page, which opens with
 * its own `PageHeader`. A page deeper than its tab also shows the trail back up to it.
 */
export function RootAdminManageLayout() {
  const location = useLocation();
  const [overrides, setOverrides] = useState<BreadcrumbOverrides>({});
  const sportsQuery = useSportsQuery();
  // The Findings menu item's count (#3308): the API's, shown once read; the menu draws without it until then.
  const findingCountsQuery = useSyncFindingCountsQuery();

  const contextValue = useMemo<ManageBreadcrumbContextValue>(
    () => ({
      setOverride: (segment, label) => {
        setOverrides((current) => {
          if (!label) {
            if (!(segment in current)) {
              return current;
            }
            const next = { ...current };
            delete next[segment];
            return next;
          }

          // A page's own label is set once and cleared when it changes or the page goes, so
          // setting it never finds the same label already there.

          return { ...current, [segment]: label };
        });
      },
    }),
    [],
  );

  const breadcrumbs = buildBreadcrumbs(location.pathname, overrides, sportsQuery.data ?? []);

  return (
    <ManageBreadcrumbContext.Provider value={contextValue}>
      <ToolsArea
        back={{ label: "Exit Manage", testId: "root-admin-manage-exit", to: "/" }}
        eyebrow="Root admin"
        tabs={buildManageTabs(location.pathname, findingCountsQuery.data ?? null)}
        tabsLabel="Manage"
        testId="root-admin-manage-layout"
        title="Manage"
      >
        <div className="space-y-4">
          {breadcrumbs.length > 1 ? <Breadcrumbs items={breadcrumbs} label="Manage breadcrumbs" /> : null}
          <Outlet />
        </div>
      </ToolsArea>
    </ManageBreadcrumbContext.Provider>
  );
}
