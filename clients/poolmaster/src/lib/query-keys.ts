import type { GamePickPreviewRequest, RosterPickPreviewRequest, SportEventPricePreviewQuery } from '@poolmaster/shared/dto';

type QueryKeyId = string | null | undefined;

type ContestListFilters = {
  readonly leagueId?: QueryKeyId;
};

export const QueryKeys = {
  sports: {
    all: ['poolmaster', 'sports'] as const,
    list: ['poolmaster', 'sports', 'list'] as const,
    detail: (sportId: QueryKeyId) => ['poolmaster', 'sports', sportId] as const,
  },
  sportEvents: {
    all: ['poolmaster', 'sport-events'] as const,
    /** A sport's events that can still take a contest: what contest setup chooses from. */
    offerable: (sport: QueryKeyId) => ['poolmaster', 'sport-events', 'offerable', sport] as const,
    detail: (sportEventId: QueryKeyId) => ['poolmaster', 'sport-events', sportEventId] as const,
    /** One event's games: its bracket's matches (#711). */
    games: (sportEventId: QueryKeyId) => ['poolmaster', 'sport-events', sportEventId, 'games'] as const,
    /** The Games of one event a squares contest can be played on (#2050): what the squares game picker offers. */
    squaresGames: (sportEventId: QueryKeyId) => ['poolmaster', 'sport-events', sportEventId, 'squares-games'] as const,
    /** One event's field: the team names a squares game picker shows (#711), and each lineup pick's tier and price (#1740). */
    field: (sportEventId: QueryKeyId) => ['poolmaster', 'sport-events', sportEventId, 'field'] as const,
    /**
     * One slot's field and tier set (#2044): each lineup pick's tier and price on the contest page
     * (#1740), from the slot the contest picks from. Under the event's field and tiers.
     */
    slotField: (sportEventId: QueryKeyId, seasonSlotId: QueryKeyId) => ['poolmaster', 'sport-events', sportEventId, 'field', seasonSlotId] as const,
    slotTiers: (sportEventId: QueryKeyId, seasonSlotId: QueryKeyId) => ['poolmaster', 'sport-events', sportEventId, 'tiers', seasonSlotId] as const,
    /** One Season's events (#2003): what a contest's event picker offers. */
    bySportLeagueSeason: (sportLeagueSeasonId: QueryKeyId) =>
      ['poolmaster', 'sport-events', 'season', sportLeagueSeasonId] as const,
  },
  contests: {
    all: ['poolmaster', 'league-contests'] as const,
    list: (filters?: ContestListFilters) =>
      filters === undefined
        ? (['poolmaster', 'league-contests'] as const)
        : (['poolmaster', 'league-contests', filters.leagueId] as const),
    /** One year's finished contests (#1161); under the league's list key, so invalidating it covers them. */
    finished: (leagueId: QueryKeyId, year: number | null) => ['poolmaster', 'league-contests', leagueId, 'finished', year] as const,
    /** The years a league has finished contests in (#1161). */
    finishedYears: (leagueId: QueryKeyId) => ['poolmaster', 'league-contests', leagueId, 'finished-years'] as const,
    detail: (contestId: QueryKeyId) => ['poolmaster', 'contest', contestId] as const,
    /** A contest's leaderboard, opened on one of its events when one is named (#713). */
    leaderboard: (contestId: QueryKeyId, sportEventId?: QueryKeyId) =>
      sportEventId === undefined
        ? (['poolmaster', 'contest', contestId, 'leaderboard'] as const)
        : (['poolmaster', 'contest', contestId, 'leaderboard', sportEventId] as const),
    standings: (contestId: QueryKeyId) => ['poolmaster', 'contest', contestId, 'standings'] as const,
    /** A bracket contest's leaderboard (#721): its own read, not the roster leaderboard. */
    bracketLeaderboard: (contestId: QueryKeyId) => ['poolmaster', 'contest', contestId, 'bracket-leaderboard'] as const,
    /** A pick'em contest's season leaderboard (#718): its own read, every week at once. */
    pickEmLeaderboard: (contestId: QueryKeyId) => ['poolmaster', 'contest', contestId, 'pick-em-leaderboard'] as const,
    survivorLeaderboard: (contestId: QueryKeyId) => ['poolmaster', 'contest', contestId, 'survivor-leaderboard'] as const,
    /** A squares contest's board (#711): its boxes, numbers and winners. */
    squaresBoard: (contestId: QueryKeyId) => ['poolmaster', 'contest', contestId, 'squares-board'] as const,
  },
  /** A contest's entry cap and the expansions its commissioners can choose (#987). */
  contestExpansions: {
    all: ['poolmaster', 'contest-expansion'] as const,
    detail: (leagueId: QueryKeyId, contestId: QueryKeyId) => ['poolmaster', 'contest-expansion', leagueId, contestId] as const,
  },
  /** Payment history lines (#987): a league's, for its commissioners, and the signed-in user's own. */
  payments: {
    all: ['poolmaster', 'payments'] as const,
    league: (leagueId: QueryKeyId) => ['poolmaster', 'payments', 'league', leagueId] as const,
    mine: ['poolmaster', 'payments', 'mine'] as const,
  },
  managedContests: {
    all: ['poolmaster', 'managed-contest'] as const,
    detail: (contestId: QueryKeyId) => ['poolmaster', 'managed-contest', contestId] as const,
    byLeagueAndContest: (leagueId: QueryKeyId, contestId: QueryKeyId) =>
      ['poolmaster', 'managed-contest', leagueId, contestId] as const,
  },
  /**
   * `listContestConfigTemplates` — one global read (A11), so no pool league in the key. A sport
   * league (`sportLeagueId`) is a filter, not a tenant.
   */
  contestConfigTemplates: {
    all: ['poolmaster', 'contest-config-templates'] as const,
    list: (filters: { sportLeagueId?: QueryKeyId; slotDefinitionIds?: readonly QueryKeyId[]; active?: boolean }) =>
      ['poolmaster', 'contest-config-templates', filters] as const,
  },
  /** A league's offerings (#2020): what its commissioners can make a contest of now or later. */
  contestOfferings: {
    all: ['poolmaster', 'contest-offerings'] as const,
    byLeague: (leagueId: QueryKeyId) => ['poolmaster', 'contest-offerings', leagueId] as const,
    /** A template's offering on one Season slot for a league, with the league's contest already on it (#2693). */
    atSlot: (leagueId: QueryKeyId, templateId: QueryKeyId, seasonSlotId: QueryKeyId) => ['poolmaster', 'contest-offerings', leagueId, 'at-slot', templateId, seasonSlotId] as const,
  },
  contestEntries: {
    all: ['poolmaster', 'contest-entries'] as const,
    byContest: (contestId: QueryKeyId) => ['poolmaster', 'contest-entries', contestId] as const,
    /** One entry (#1197); under its contest's key, so invalidating the contest's entries covers it. */
    detail: (contestId: QueryKeyId, entryId: QueryKeyId) => ['poolmaster', 'contest-entries', contestId, entryId] as const,
    /** Every league's "my entries" (#1197): what an entry write invalidates without knowing the league. */
    allMine: ['poolmaster', 'contest-entries', 'mine'] as const,
    /** The viewer's entries across one league's current contests (#1197). */
    mine: (leagueId: QueryKeyId) => ['poolmaster', 'contest-entries', 'mine', leagueId] as const,
  },
  selectionStates: {
    all: ['poolmaster', 'selection-state'] as const,
    /** Every entry's room in one contest: what a draw changes all at once. */
    byContest: (contestId: QueryKeyId) => ['poolmaster', 'selection-state', contestId] as const,
    /** One entry's room, on one of the contest's events when one is named (#713). */
    detail: (contestId: QueryKeyId, entryId: QueryKeyId, sportEventId?: QueryKeyId) =>
      sportEventId === undefined
        ? (['poolmaster', 'selection-state', contestId, entryId] as const)
        : (['poolmaster', 'selection-state', contestId, entryId, sportEventId] as const),
  },
  /** A prediction contest entry's game picks on one of its entry slots (#2016): a bracket's picks (#721), a pick'em week's (#718). */
  gamePicks: {
    all: ['poolmaster', 'game-picks'] as const,
    detail: (contestId: QueryKeyId, entryId: QueryKeyId, contestSeasonSlotId: QueryKeyId) =>
      ['poolmaster', 'game-picks', contestId, entryId, contestSeasonSlotId] as const,
  },
  /**
   * A setup's pick screen before it is saved (#1612): its rules and trial picks are the key, so
   * each tap and each change to the form reads afresh. Nothing is written, so nothing invalidates it.
   */
  pickPreviews: {
    roster: (leagueId: QueryKeyId, request: RosterPickPreviewRequest) =>
      ['poolmaster', 'pick-preview', leagueId, 'roster', request] as const,
    games: (leagueId: QueryKeyId, request: GamePickPreviewRequest) =>
      ['poolmaster', 'pick-preview', leagueId, 'games', request] as const,
  },
  /** One sport league: a bracket's own round names (#706), and its Seasons (#2003). */
  sportLeagues: {
    detail: (sportLeagueId: QueryKeyId) => ['poolmaster', 'sport-league', sportLeagueId] as const,
    seasons: (sportLeagueId: QueryKeyId) => ['poolmaster', 'sport-league', sportLeagueId, 'seasons'] as const,
    /** Under `seasons`, so a new Season clears it with the list (#1995). */
    nextSeasonProposal: (sportLeagueId: QueryKeyId) => ['poolmaster', 'sport-league', sportLeagueId, 'seasons', 'next-proposal'] as const,
    list: () => ['poolmaster', 'sport-leagues'] as const,
  },
  /** The public event pages (#1007): one by its address, and the active ones of a sport or all. */
  eventPages: {
    detail: (sportUrlSegment: string, sportLeagueUrlSegment: string, urlSegment: string) => ['poolmaster', 'event-pages', sportUrlSegment, sportLeagueUrlSegment, urlSegment] as const,
    atSportAddress: (sportUrlSegment: string, urlSegment: string) => ['poolmaster', 'event-pages', 'at-sport-address', sportUrlSegment, urlSegment] as const,
    list: (sport: string | null, upcoming: boolean, contestType: string | null = null) => ['poolmaster', 'event-pages', 'list', sport, upcoming, contestType] as const,
  },
  leagues: {
    all: ['poolmaster', 'leagues'] as const,
    list: ['poolmaster', 'leagues', 'list'] as const,
    /**
     * The league-context entry, addressed by league CODE — the key every league-scoped page
     * uses, because `/league/<leagueCode>` is the route.
     */
    detail: (leagueCode: QueryKeyId) => ['poolmaster', 'league', leagueCode] as const,
    /**
     * The same league context, addressed by league ID (#202).
     *
     * A contest-rooted surface knows the league's id and not its code, so it cannot use
     * `detail`. Both reads return `LeagueContextResponse` and `useLeagueContext` seeds
     * whichever address it did not fetch, so one league never sits in two entries with
     * different content.
     */
    contextById: (leagueId: QueryKeyId) => ['poolmaster', 'league-by-id', leagueId] as const,
    members: (leagueId: QueryKeyId) => ['poolmaster', 'league-members', leagueId] as const,
    /** The league's favorite sport leagues and preferred sport (#2709); commissioners only. */
    favoriteSportLeagues: (leagueId: QueryKeyId) => ['poolmaster', 'league-favorite-sport-leagues', leagueId] as const,
  },
  /** A league's setup guide for its commissioners (#2705): League Home's card and League settings' step. */
  leagueSetupGuide: {
    byLeague: (leagueId: QueryKeyId) => ['poolmaster', 'league-setup-guide', leagueId] as const,
  },
  leagueTeams: {
    all: ['poolmaster', 'league-teams'] as const,
    byLeague: (leagueId: QueryKeyId) => ['poolmaster', 'league-teams', leagueId] as const,
    /** One team (#1165). Under `byLeague`, so a write that refreshes the list refreshes it too. */
    detail: (leagueId: QueryKeyId, squadId: QueryKeyId) => ['poolmaster', 'league-teams', leagueId, squadId] as const,
  },
  /** Every plan's caps and features: the commissioner's comparison table (#945). */
  plans: {
    list: ['poolmaster', 'plans'] as const,
    sportLeaguesUsedAll: (leagueId: QueryKeyId) => ['poolmaster', 'plans', 'sport-leagues-used', leagueId] as const,
    /** One championship year's sports leagues used, and which of the offered sports leagues are over the cap (#2021). */
    sportLeaguesUsed: (leagueId: QueryKeyId, championshipYear: number | null, offeredSportLeagueIds: readonly string[]) =>
      ['poolmaster', 'plans', 'sport-leagues-used', leagueId, championshipYear, [...offeredSportLeagueIds].sort().join(',')] as const,
    /** What a league uses of its plan's caps now (#972): the commissioner Plan page. */
    usage: (leagueId: QueryKeyId) => ['poolmaster', 'plans', 'usage', leagueId] as const,
  },
  championship: {
    all: ['poolmaster', 'championship'] as const,
    byYear: (leagueId: QueryKeyId, year: number) => ['poolmaster', 'championship', leagueId, year] as const,
    /** The league's championship years open and closed, and the one it is in now (#2021). */
    calendar: (leagueId: QueryKeyId) => ['poolmaster', 'championship', leagueId, 'calendar'] as const,
    /** What the league's championship settings pick from, counted for one year (#2035). */
    profiles: (leagueId: QueryKeyId, year: number | null) => ['poolmaster', 'championship', leagueId, 'profiles', year] as const,
    summary: (leagueId: QueryKeyId) => ['poolmaster', 'championship', leagueId, 'summary'] as const,
    records: (leagueId: QueryKeyId) => ['poolmaster', 'championship', leagueId, 'records'] as const,
    perpetualTrophies: (leagueId: QueryKeyId) => ['poolmaster', 'championship', leagueId, 'perpetual-trophies'] as const,
    squadYear: (leagueId: QueryKeyId, squadId: QueryKeyId, year: number | null) =>
      ['poolmaster', 'championship', leagueId, year, 'squad', squadId] as const,
    squadHistory: (leagueId: QueryKeyId, squadId: QueryKeyId) =>
      ['poolmaster', 'championship', leagueId, 'squad', squadId] as const,
    squadRecurringContests: (leagueId: QueryKeyId, squadId: QueryKeyId) =>
      ['poolmaster', 'championship', leagueId, 'squad', squadId, 'recurring-contests'] as const,
    contests: (leagueId: QueryKeyId, year: number | null, squadId: QueryKeyId | null, place: number | null, enteredBy: QueryKeyId | null = null) =>
      ['poolmaster', 'championship', leagueId, year, 'contests', squadId, place, enteredBy] as const,
    /** A team's newest past contests and whether All shows more (#3135). */
    squadLatestContests: (leagueId: QueryKeyId, squadId: QueryKeyId) =>
      ['poolmaster', 'championship', leagueId, 'squad', squadId, 'latest-contests'] as const,
    /** League Home's recently final contests (#3135), each with `finishOf`'s finish. */
    recentlyFinal: (leagueId: QueryKeyId, finishOf: QueryKeyId | null) =>
      ['poolmaster', 'championship', leagueId, 'recently-final', finishOf] as const,
  },
  cups: {
    all: ['poolmaster', 'cups'] as const,
    bySeason: (leagueId: QueryKeyId, championshipYear: number) =>
      ['poolmaster', 'cups', leagueId, championshipYear] as const,
    /** One squad's points in a cup (#2036), by the cup's id. */
    squadPoints: (leagueId: QueryKeyId, cupId: QueryKeyId, squadId: QueryKeyId) =>
      ['poolmaster', 'cups', leagueId, 'squad-points', cupId, squadId] as const,
    projection: (leagueId: QueryKeyId, cupId: QueryKeyId) =>
      ['poolmaster', 'cups', leagueId, 'projection', cupId] as const,
  },
  leagueInvitations: {
    byLeague: (leagueId: QueryKeyId) => ['poolmaster', 'league-invitations', leagueId] as const,
  },
  leagueTeamOwnerInvitations: {
    all: ['poolmaster', 'league-team-owner-invitations'] as const,
    byLeague: (leagueId: QueryKeyId) =>
      ['poolmaster', 'league-team-owner-invitations', leagueId] as const,
  },
  invitations: {
    all: ['poolmaster', 'invitation-preview'] as const,
    leaguePreview: (inviteCode: QueryKeyId) =>
      ['poolmaster', 'invitation-preview', inviteCode] as const,
    teamOwnerPreview: (inviteCode: QueryKeyId) =>
      ['poolmaster', 'team-owner-invitation-preview', inviteCode] as const,
  },
  auth: {
    all: ['poolmaster', 'auth'] as const,
    me: ['poolmaster', 'auth', 'me'] as const,
    refresh: ['poolmaster', 'auth', 'refresh'] as const,
  },
  emailPreferences: {
    detail: (userId: QueryKeyId) => ['poolmaster', 'email-preferences', userId] as const,
  },
  users: {
    all: ['poolmaster', 'admin', 'user-detail'] as const,
    detail: (userId: QueryKeyId) => ['poolmaster', 'admin', 'user-detail', userId] as const,
  },
  rootAdmin: {
    all: ['poolmaster', 'root-admin'] as const,
    eventSyncEvents: (sportLeagueSeasonId: QueryKeyId) =>
      ['poolmaster', 'root-admin', 'event-sync-events', sportLeagueSeasonId] as const,
    // The Manage sport screens (golf's first, every sport's since #623). Lists of one sport take
    // the sport; invalidating the bare prefix (`leagues`, `events`, `participants`) refreshes every
    // sport's.
    manageSport: {
      all: ['poolmaster', 'root-admin', 'manage-sport'] as const,
      leagues: ['poolmaster', 'root-admin', 'manage-sport', 'leagues'] as const,
      sportLeagues: (sport: QueryKeyId) => ['poolmaster', 'root-admin', 'manage-sport', 'leagues', sport] as const,
      // Every sport league's overview row (the Sports page, #1848), under `leagues` so a league's
      // change refreshes it.
      overviews: ['poolmaster', 'root-admin', 'manage-sport', 'leagues', 'overview'] as const,
      sportLeague: (sportLeagueId: QueryKeyId) => ['poolmaster', 'root-admin', 'manage-sport', 'leagues', 'one', sportLeagueId] as const,
      // A sport league's participants (#1853). Under the `participants` prefix, so a participant's
      // create or edit refreshes its league's roster, and NOT under `leagues`: a league rename
      // must not wipe every league's roster cache, since TanStack invalidation is prefix-match.
      // Its test participants (#2096), which a test event's field takes, sit under the roster's key.
      leagueRoster: (sportLeagueId: QueryKeyId, testData = false) => (testData
        ? ['poolmaster', 'root-admin', 'manage-sport', 'participants', 'league', sportLeagueId, 'test-data'] as const
        : ['poolmaster', 'root-admin', 'manage-sport', 'participants', 'league', sportLeagueId] as const),
      // The League page's Participants grid (#1866), under `participants` like the roster.
      leagueParticipantOverviews: (sportLeagueId: QueryKeyId) =>
        ['poolmaster', 'root-admin', 'manage-sport', 'participants', 'league', sportLeagueId, 'overview'] as const,
      // The League page's Syncs card (#1866), under `leagues` so a league's change refreshes it.
      leagueSyncs: (sportLeagueId: QueryKeyId) => ['poolmaster', 'root-admin', 'manage-sport', 'leagues', 'syncs', sportLeagueId] as const,
      // The League page's Structure tab (#2002), under `leagues`: its phase and slot definitions.
      leagueStructure: (sportLeagueId: QueryKeyId) => ['poolmaster', 'root-admin', 'manage-sport', 'leagues', 'structure', sportLeagueId] as const,
      // The Structure tab's positions (#2001), under `leagues`.
      leaguePositions: (sportLeagueId: QueryKeyId) => ['poolmaster', 'root-admin', 'manage-sport', 'leagues', 'positions', sportLeagueId] as const,
      leagueConferences: (sportLeagueId: QueryKeyId) => ['poolmaster', 'root-admin', 'manage-sport', 'leagues', 'conferences', sportLeagueId] as const,
      events: ['poolmaster', 'root-admin', 'manage-sport', 'events'] as const,
      // The League page's Events grid (#1866), every year, under `events` like each year's list.
      leagueEventOverviews: (sportLeagueId: QueryKeyId) =>
        ['poolmaster', 'root-admin', 'manage-sport', 'events', 'league', sportLeagueId, 'overview'] as const,
      // The prefix of the root admin's own reads of one event (overview, contests, rounds, ...); the
      // event itself is `sportEvents.detail` (#2635), so a write names both (`eventWriteKeys`).
      event: (eventId: QueryKeyId) =>
        ['poolmaster', 'root-admin', 'manage-sport', 'event', eventId] as const,
      // The Event page's header and sync rows (#1890), under the event so any event write refreshes them.
      eventOverview: (eventId: QueryKeyId) =>
        ['poolmaster', 'root-admin', 'manage-sport', 'event', eventId, 'overview'] as const,
      // The Event page's Contests grid (#1890), under the event like its overview.
      eventContests: (eventId: QueryKeyId) =>
        ['poolmaster', 'root-admin', 'manage-sport', 'event', eventId, 'contests'] as const,
      rounds: (eventId: QueryKeyId) =>
        ['poolmaster', 'root-admin', 'manage-sport', 'event', eventId, 'rounds'] as const,
      // The Slots tab's tiebreaker games (#2048), under the event so any event write refreshes them.
      slotTiebreakers: (eventId: QueryKeyId) =>
        ['poolmaster', 'root-admin', 'manage-sport', 'event', eventId, 'slot-tiebreakers'] as const,
      // A Season slot's bracket seats (#2053), set before or after its event exists.
      seasonSlotBracketSeats: (seasonSlotId: QueryKeyId) =>
        ['poolmaster', 'root-admin', 'manage-sport', 'season-slot', seasonSlotId, 'bracket-seats'] as const,
      seasonSlotGames: (seasonSlotId: QueryKeyId) =>
        ['poolmaster', 'root-admin', 'manage-sport', 'season-slot', seasonSlotId, 'games'] as const,
      // The field's player rows (#2025), under the event so any event write refreshes them, each
      // with its tier in one slot's player set when a slot is named (#2054).
      playerField: (eventId: QueryKeyId, seasonSlotId: QueryKeyId = '') =>
        ['poolmaster', 'root-admin', 'manage-sport', 'event', eventId, 'player-field', seasonSlotId] as const,
      // The event, its field and its slots' fields and tiers are read under `sportEvents` (#2635):
      // one key per read, shared with Commissioner tools and the contest page.
      // What pricing the slot's field with these values would charge (#2107), under the slot's field.
      slotPricePreview: (eventId: QueryKeyId, seasonSlotId: QueryKeyId, values: SportEventPricePreviewQuery) =>
        ['poolmaster', 'root-admin', 'manage-sport', 'event', eventId, 'field', seasonSlotId, 'price-preview', values] as const,
      bracket: (eventId: QueryKeyId) =>
        ['poolmaster', 'root-admin', 'manage-sport', 'event', eventId, 'bracket'] as const,
      // Under the bracket, so a result that changes who is left refreshes the suggestion too.
      reseedProposal: (eventId: QueryKeyId, roundNumber: number) =>
        ['poolmaster', 'root-admin', 'manage-sport', 'event', eventId, 'bracket', 'reseed', roundNumber] as const,
      participants: ['poolmaster', 'root-admin', 'manage-sport', 'participants'] as const,
      participant: (participantId: QueryKeyId) =>
        ['poolmaster', 'root-admin', 'manage-sport', 'participant', participantId] as const,
      participantMappings: (participantId: QueryKeyId) =>
        ['poolmaster', 'root-admin', 'manage-sport', 'participant', participantId, 'provider-mappings'] as const,
    },
    // Customers › Leagues (#1883): every league, which any league's plan or gift change refreshes.
    manageLeagues: ['poolmaster', 'root-admin', 'manage-leagues'] as const,
    providers: ['poolmaster', 'root-admin', 'providers'] as const,
    // The provider leagues a sport league may sync from (#2064): under `providers`, so a provider save refreshes them.
    syncableProviderLeagues: (sportLeagueId: QueryKeyId) => ['poolmaster', 'root-admin', 'providers', 'syncable', sportLeagueId] as const,
    // The platform's tier and pricing profiles (#1844), which sport leagues name.
    platformTierProfiles: ['poolmaster', 'root-admin', 'tier-profiles'] as const,
    platformPricingProfiles: ['poolmaster', 'root-admin', 'pricing-profiles'] as const,
    platformScoringProfiles: ['poolmaster', 'root-admin', 'scoring-profiles'] as const,
    platformRatingProfiles: ['poolmaster', 'root-admin', 'rating-profiles'] as const,
    // The platform's points and championship profiles (#2483), which leagues pick for their championship.
    platformPointsProfiles: ['poolmaster', 'root-admin', 'points-profiles'] as const,
    platformChampionshipProfiles: ['poolmaster', 'root-admin', 'championship-profiles'] as const,
    platformChampionshipYears: ['poolmaster', 'root-admin', 'championship-years'] as const,
    // The prefix every settings group's reads sit under (#450), so any save refreshes them all.
    settings: ['poolmaster', 'root-admin', 'settings'] as const,
    // One group, for a screen that edits or reads only it; under `settings`, so any save refreshes it.
    settingsGroup: (key: QueryKeyId) => ['poolmaster', 'root-admin', 'settings', key] as const,
    // Every Activity read (#1887) sits under this prefix, so a queued job refreshes each grid.
    activity: ['poolmaster', 'root-admin', 'activity'] as const,
    activityWindow: (scope: QueryKeyId, from: string, to: string | null) =>
      ['poolmaster', 'root-admin', 'activity', scope, from, to] as const,
    // Every system email (#1872), under `settings`, so an EMAIL_CONFIG save refreshes its On/Off status.
    systemEmails: ['poolmaster', 'root-admin', 'settings', 'system-emails'] as const,
    // The ingestion schedule read (#2086), with whether each sync runs and has a switch; under
    // `settings`, so a schedule save refreshes it.
    ingestionSchedule: ['poolmaster', 'root-admin', 'settings', 'ingestion-schedule'] as const,
    systemEmailLatestSend: (templateKey: QueryKeyId) =>
      ['poolmaster', 'root-admin', 'settings', 'system-emails', templateKey, 'latest-send'] as const,
    // The prefix of every sync run's details (there is no run list): Run event sync invalidates it
    // so an open run's details refresh.
    providerSyncRuns: ['poolmaster', 'root-admin', 'provider-sync-runs'] as const,
    providerSyncRun: (syncRunId: QueryKeyId) =>
      ['poolmaster', 'root-admin', 'provider-sync-runs', syncRunId] as const,
    // The sync findings (#1999); one finding sits under the list's prefix, so a change refreshes both.
    syncFindings: ['poolmaster', 'root-admin', 'sync-findings'] as const,
    syncFinding: (findingId: QueryKeyId) => ['poolmaster', 'root-admin', 'sync-findings', findingId] as const,
    // Upcoming starts (#3067): every synced slot and Game starting soon, read whole each minute.
    upcomingStarts: ['poolmaster', 'root-admin', 'upcoming-starts'] as const,
    // The slots a tournament name finding can be linked to (#2011), under its finding.
    syncFindingSlotChoices: (findingId: QueryKeyId) => ['poolmaster', 'root-admin', 'sync-findings', findingId, 'slot-choices'] as const,
    // The contests a Re-settle of a Season slot would reach (18.B), by slot: every finding on it shares it.
    slotResettlePlan: (seasonSlotId: QueryKeyId) => ['poolmaster', 'root-admin', 'slot-resettle-plan', seasonSlotId] as const,
    // Customers › Users (#1883): every user, which any user's edit or account action refreshes.
    users: ['poolmaster', 'root-admin', 'users'] as const,
  },
} as const;
