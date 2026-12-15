/**
 * The root admin's League page (#1865): one sport league's syncs, events and participants, each
 * read whole and never paged.
 */
import type {
  FieldOrderBasis,
  ParticipantAddedBy,
  ProviderCode,
  ParticipantType,
  ProviderSyncKind,
  ProviderSyncRunOutcomeCode,
  ProviderSyncRunStatus,
  SlotKind,
  SportEventReleaseAtKind,
  SportEventReleaseMode,
  SportEventStatus,
  SportLeagueSyncHealth,
  SportLeagueSyncMode,
  SportLeagueSyncOffReason,
} from './enums';
import type { AutoReleaseCheck, SportLeagueIssue } from './sport-league-overview';
import type { EventNameFields } from './event-name';

/** A sync's latest run, as the Syncs card shows it. */
export interface SportLeagueSyncLastRun {
  id: string;
  status: ProviderSyncRunStatus;
  /** When it was queued. */
  createdAt: Date;
  /** When it started; null while it waits. */
  startedAt: Date | null;
  /** Why it ended as it did, where its status alone does not say; null otherwise (#2095). */
  outcomeCode: ProviderSyncRunOutcomeCode | null;
  /** Its error, when it failed; null otherwise. */
  errorMessage: string | null;
  /** Rows it created or updated; null when it failed, has not finished, or counted none. */
  changedCount: number | null;
}

/** One of a sport league's syncs: event list, fields, or live scores and results. */
export interface SportLeagueSync {
  kind: ProviderSyncKind;
  health: SportLeagueSyncHealth;
  mode: SportLeagueSyncMode;
  /** Why it is off, whenever its health is OFF; null otherwise. */
  offReason: SportLeagueSyncOffReason | null;
  lastRun: SportLeagueSyncLastRun | null;
}

/** One event on the League page's Events grid. */
export interface SportLeagueEventOverview extends EventNameFields {
  id: string;
  /** The Season it is played in. */
  sportLeagueSeasonId: string;
  startDate: Date;
  endDate: Date | null;
  status: SportEventStatus;
  releaseMode: SportEventReleaseMode;
  /** With its kind: when it was released, or for an automatic draft when its window opens. Null otherwise. */
  releaseAt: Date | null;
  releaseAtKind: SportEventReleaseAtKind | null;
  lastReleaseCheck: AutoReleaseCheck | null;
  /** Its field's size; null until a field loads. */
  fieldSize: number | null;
  issues: SportLeagueIssue[];
  /** When a sync last ran on it; null before any. */
  lastSyncedAt: Date | null;
}

/** One participant on the League page's Participants grid. */
export interface SportLeagueParticipantOverview {
  id: string;
  name: string;
  participantType: ParticipantType;
  shortName: string | null;
  nationality: string | null;
  /** A team's abbreviation as its feed sends it; null for a player and a team with none. */
  abbreviation: string | null;
  ranking: number | null;
  /** Its provider's id for it; null when it has no provider mapping. */
  feedId: string | null;
  /** When a sync last saw it in the feed; null when none has. */
  lastInFeedAt: Date | null;
  addedBy: ParticipantAddedBy;
  createdAt: Date;
  /** A player's team and position in the league's current Season, from their roster row (#2025); null for a team and a player on none. */
  roster: {
    /** The team (a TEAM participant), read through its row in the Season (#2337). */
    teamId: string;
    teamName: string;
    positionCode: string;
    lastSeenAt: Date;
    /** The stored rating (#2028); null until rated. */
    rating: number | null;
    /** The Season slot it is as of, as a screen names it; null before any slot completed. */
    ratingAsOf: { seasonSlotId: string; name: string | null; slotKind: SlotKind; weekNumber: number | null } | null;
  } | null;
}

/** One field row's place in its provider's feed (#1889): the Event page's Last in feed column. */
export interface SportEventFieldFeedRow {
  sportEventParticipantId: string;
  /** Its participant's provider id in the event's sport league; null when it has no provider mapping. */
  feedId: string | null;
  /** When a sync last saw its participant in the feed; null when none has. */
  lastInFeedAt: Date | null;
}

/**
 * The root admin's Event page header and sync rows (#1889), by the League page's rules applied
 * to one event: its field and scores syncs, their health, its issues, its release and the value
 * its field is ordered by.
 */
export interface SportEventOverview {
  syncHealth: SportLeagueSyncHealth;
  /** Its FIELD and SCORES syncs, in kind order. */
  syncs: SportLeagueSync[];
  issues: SportLeagueIssue[];
  releaseMode: SportEventReleaseMode;
  releaseAt: Date | null;
  releaseAtKind: SportEventReleaseAtKind | null;
  /** The value that orders its active field for tiers and prices; null while it has no active field, or no participant has any of `tierOrderSources`. */
  tierOrderBasis: FieldOrderBasis | null;
  /** False when no value covers the whole active field, so `tierOrderBasis` is the first value anyone has. */
  tierOrderCoversField: boolean;
  /** The league's tier profile's sources, in order (#2160). */
  tierOrderSources: FieldOrderBasis[];
  /** One per field row, active or withdrawn. */
  fieldFeed: SportEventFieldFeedRow[];
  /** The address of the event page offering its series (`/play/<sport>/<league>/<page>`); null when none does. */
  eventPagePath: string | null;
}

/** One provider's code for a sport league position (#2001), with the provider league it is from. */
export interface SportLeaguePositionProviderCode {
  providerCode: string;
  provider: ProviderCode;
  providerLeagueCode: string;
  providerLeagueName: string;
}

/**
 * One of a sport league's playing positions (#2001), as the League page's Structure tab lists
 * it: set by migration, never edited on screen.
 */
export interface SportLeaguePosition {
  id: string;
  code: string;
  /** Where it sits in the list; display only. */
  displayOrder: number;
  /** Whether its players can be picked into an event's field. */
  isFieldEligible: boolean;
  /** Each provider's codes for it, by provider league then code. */
  providerCodes: SportLeaguePositionProviderCode[];
}

/** One division of a conference (#2052), as the Structure tab lists it. */
export interface SportLeagueConferenceDivision {
  id: string;
  code: string;
  /** Its proper name: AFC East. */
  name: string;
  /** Plain English for agents and root admins. */
  description: string;
  /** Where it sits among its conference's divisions; display only. */
  displayOrder: number;
  /** Each provider's codes for it, by provider league then code. */
  providerCodes: SportLeaguePositionProviderCode[];
}

/**
 * One of a sport league's conferences (#2052), with its divisions, as the League page's Structure
 * tab lists it: set by migration, never edited on screen.
 */
export interface SportLeagueConference {
  id: string;
  code: string;
  /** Its proper name: American Football Conference. */
  name: string;
  /** Plain English for agents and root admins. */
  description: string;
  /** Where it sits among the league's conferences; display only. */
  displayOrder: number;
  /** Each provider's codes for it, by provider league then code. */
  providerCodes: SportLeaguePositionProviderCode[];
  /** By display order; empty where the conference has none. */
  divisions: SportLeagueConferenceDivision[];
}
