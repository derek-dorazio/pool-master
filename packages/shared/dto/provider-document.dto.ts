/**
 * Provider documents (#3282): what a provider whose reads return loaded documents answers, one
 * schema per sync kind. These schemas are the one definition of the normalized shapes
 * `SportDataProvider` returns: the types its reads name (`ProviderEvent`, `ProviderEventDetail`,
 * `ProviderParticipant`, `ProviderRosterPlayer`, `ProviderPlayerGameStats`,
 * `ProviderRegularSeasonGame`) are inferred from them, so a licensed feed's adapter and a loaded
 * document are held to the same shape by the compiler.
 *
 * Each schema has two sides. Its wire side is JSON: what the load route takes and the template
 * download answers, with every date an ISO 8601 string. Its decoded side is what the sync reads,
 * with every date a `Date`. One codec, `WireDateSchema`, is every date leaf. A route that takes or
 * answers a document converts the schema with `zodToWireJsonSchema`, never `zodToJsonSchema`.
 *
 * A document of a kind holds every read that kind's sync makes for its scope: a Season for EVENTS
 * and ROSTER, an event for FIELD, SCORES and BOX_SCORES. Every id in one is the provider's own and
 * opaque to the API. A slot's place, a position and a conference are the provider's own values,
 * mapped to our rows by the league's provider mapping rows, as any provider's are.
 *
 * Each kind's schema carries one example document as its OpenAPI `example` (#3283). These are
 * documentation examples, served to a root admin as such by the sample download
 * (`getSampleProviderDocument`) and refused by a load when sent back unchanged: never a default,
 * never a fallback, and nothing else may import them (`providerDocumentExampleOf`). Their values
 * read as examples ("Example Participant One"), so a half-edited document is plain to see.
 * `docs/PROVIDER-DOCUMENT-LOADING.md` shows the same values, and its test compares the page with them.
 */
import { z } from 'zod';
import {
  CompetitionFormat,
  ProviderCode,
  ProviderEventIdKind,
  ProviderSeasonType,
  ProviderSyncKind,
  SeasonScheduleState,
  SlotProviderMatchType,
  Sport,
  SportEventParticipantStatus,
  SportStat,
  StartPrecision,
  samePlace,
  type ProviderPlace,
  type ProviderSession,
  type ProviderSlotPlay,
  type StartWithPrecision,
  CODE_MAX_LENGTH,
} from '@poolmaster/shared/domain';
import { LiveScoreResultSchema } from './live-score.dto';
import { registerSchema, registerWireSchema } from './schema-registry';

/**
 * A date in a provider document: an ISO 8601 string on the wire, a `Date` once decoded. The one
 * codec every date leaf of these schemas uses.
 */
const WireDateSchema = z.codec(z.iso.datetime(), z.date(), {
  decode: (wire) => new Date(wire),
  encode: (date) => date.toISOString(),
}).describe('ISO 8601 datetime string.');

/** One of the provider's own ids, opaque to the API; as long as the longest mapping column that holds one. */
const ProviderIdSchema = z.string().min(1).max(255);

// --- Shapes whose types the domain owns; `DomainShapes` below proves each schema equal to its type ---

const StartWithPrecisionSchema = z.object({
  at: WireDateSchema,
  precision: z.enum(StartPrecision).describe('DATE when the source states a day only; DATE_TIME when it states a time of day.'),
}).describe('A start and how precisely the source states it.');

const ProviderPlaceSchema = z.discriminatedUnion('matchType', [
  z.object({
    matchType: z.literal(SlotProviderMatchType.SEASON_PLACE),
    seasonType: z.enum(ProviderSeasonType),
    place: z.number().int().nullable().describe('The provider\'s own week or round within the season type; null where it names none.'),
  }),
  z.object({
    matchType: z.literal(SlotProviderMatchType.PROVIDER_CODE),
    code: z.string().min(1).describe('The provider\'s own code for the place, such as a tournament id.'),
  }),
]).describe('The place the provider puts a game in, by its own values; the league\'s slot provider mappings map it to a Season slot.');

const ProviderSlotPlaySchema = z.object({
  place: ProviderPlaceSchema.nullable().describe('Null for a game the provider names no place for.'),
  startsAt: WireDateSchema,
  startsAtPrecision: z.enum(StartPrecision).describe('DATE when the earliest of its games is stated as a day only (stored at 00:00 UTC of that day); DATE_TIME when it has a time of day.'),
  endsAt: WireDateSchema,
  endsAtPrecision: z.enum(StartPrecision).describe('DATE when the latest of its games, or its last day, is stated as a day only (stored at 00:00 UTC of that day, read as the end of that day in the sport league\'s time zone); DATE_TIME when it has a time of day.'),
  teams: z.array(ProviderIdSchema).readonly().optional().describe('For a game with no place: the provider\'s ids of the teams playing it.'),
  gameIds: z.array(ProviderIdSchema).readonly().optional().describe('The provider\'s ids for the play\'s games, where it names them.'),
}).describe('One place the event\'s games are in, with its games\' earliest and latest start.');

const ProviderSessionSchema = z.object({
  providerSessionId: ProviderIdSchema.describe('The provider\'s own id for the session.'),
  sessionType: z.string().min(1).describe('The session\'s type exactly as the provider names it ("Race"): a label carried through. A vendor\'s session type mappings name the types its league plays; a document\'s sessions are all played, whatever their type.'),
  startsAt: WireDateSchema.nullable().describe('When the session starts; null while it is not scheduled.'),
}).describe('One session of an event, where the provider lists them.');

/** `true` when two types are assignable to each other. */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

/**
 * Compiler proof that each schema above decodes to exactly the domain's type: a schema that drifts
 * from its type turns its entry to `false`, which `true` does not satisfy, and this file stops compiling.
 */
({ startWithPrecision: true, providerPlace: true, providerSlotPlay: true, providerSession: true }) satisfies {
  startWithPrecision: Same<z.output<typeof StartWithPrecisionSchema>, StartWithPrecision>;
  providerPlace: Same<z.output<typeof ProviderPlaceSchema>, ProviderPlace>;
  providerSlotPlay: Same<z.output<typeof ProviderSlotPlaySchema>, ProviderSlotPlay>;
  providerSession: Same<z.output<typeof ProviderSessionSchema>, ProviderSession>;
};

// --- Participants ---

const ProviderTeamConferenceSchema = z.object({
  providerCode: z.string().min(1).describe('The provider\'s own code for the conference, read through the league\'s conference provider mappings.'),
  divisionProviderCode: z.string().min(1).optional().describe('The provider\'s own code for the division, read within the conference.'),
}).describe('A team\'s conference, and its division within it, by the provider\'s own codes.');
export type ProviderTeamConference = z.output<typeof ProviderTeamConferenceSchema>;

const ProviderParticipantOddsSchema = z.object({
  toWin: z.number(),
  eventExternalId: ProviderIdSchema.describe('The provider\'s id of the event the odds were quoted for.'),
}).describe('A participant\'s odds to win, valid only for the event they were quoted for.');
export type ProviderParticipantOdds = z.output<typeof ProviderParticipantOddsSchema>;

/** A participant as a provider's adapter returns it: the document's participant, with whose it is. */
const ProviderParticipantSchema = z.object({
  externalId: ProviderIdSchema.describe('The provider\'s own id for the participant.'),
  providerCode: z.enum(ProviderCode).describe('The adapter\'s id, as its events and sync runs name it.'),
  sport: z.enum(Sport),
  name: z.string().min(1),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  nationality: z.string().optional(),
  abbreviation: z.string().optional().describe('A team\'s abbreviation as the provider states it; none for a player.'),
  status: z.enum(SportEventParticipantStatus).optional().describe(
    'The participant\'s status as the provider states it: ACTIVE, or how it went out. Left out, the stored status is kept and a new row starts ACTIVE.',
  ),
  ranking: z.number().int().optional().describe('The participant\'s ranking as the provider\'s field reports it. Left out, the stored ranking is kept.'),
  seed: z.number().int().optional().describe('The participant\'s seed in the event, where the provider seeds the field.'),
  odds: ProviderParticipantOddsSchema.optional(),
  conference: ProviderTeamConferenceSchema.optional().describe('A team\'s conference and division; left out where the provider names none.'),
});
export type ProviderParticipant = z.output<typeof ProviderParticipantSchema>;

/** What a document states of a participant: the provider and the sport are its provider league's. */
const DocumentParticipantSchema = ProviderParticipantSchema.omit({ providerCode: true, sport: true })
  .describe('One participant (a team, a golfer, a driver) as the provider states it.');

// --- Events ---

const ProviderGameTeamsSchema = z.object({
  homeExternalId: ProviderIdSchema,
  awayExternalId: ProviderIdSchema,
}).describe('A scheduled game\'s two teams by the provider\'s ids.');
export type ProviderGameTeams = z.output<typeof ProviderGameTeamsSchema>;

const ProviderScheduledGameIdSchema = z.object({
  providerGameId: ProviderIdSchema,
  gameNumber: z.number().int().min(1).describe('1 for a single game and a series\' first; a series\' games in the order they are played.'),
  startsAt: StartWithPrecisionSchema.optional().describe(
    'A series\' later game\'s own scheduled start. Left out for Game 1, whose start is its match\'s scheduledAt, and for a later game with no start.',
  ),
}).describe('The provider\'s id for one game of a match, with the game\'s number in it.');
export type ProviderScheduledGameId = z.output<typeof ProviderScheduledGameIdSchema>;

const ProviderScheduledGameSchema = z.object({
  games: z.array(ProviderScheduledGameIdSchema).min(1).describe('The provider\'s games of the match: one for a single game, a series\' games scheduled so far, Game 1 first.'),
  slotPlace: ProviderPlaceSchema.optional().describe(
    'The place the provider puts the game in, where it names one: the match is in the event\'s round whose Season slot that place maps to. Left out where it names none.',
  ),
  teams: ProviderGameTeamsSchema.nullable().describe('Both teams, or null while the game is listed with its teams still to come. Never one without the other.'),
  scheduledAt: StartWithPrecisionSchema.nullable().describe('Game 1\'s kickoff and how precisely it is stated; null when none is.'),
  roundInPlace: z.number().int().min(1).optional().describe(
    'The round the match is played in within the place it is in (#3653): 1 for the first of the rounds that place\'s Season slot plays, counted in the order they are played, as a tennis draw\'s one slot plays its seven rounds. '
    + 'Needed exactly where that slot plays more than one of the event\'s rounds: a game there that states none is left out and raises GAMES_UNPLACED. On a slot that plays one round it may be left out, or 1. '
    + 'A game naming a round the slot does not have is not used (a FAILED row of its sync\'s run, SYNC_ROWS_FAILED), and the rest are: nothing is worked out from dates or results.',
  ),
}).describe('One match of an event as its provider schedules it.');
export type ProviderScheduledGame = z.output<typeof ProviderScheduledGameSchema>;

const SportEventCommonSchema = z.object({
  externalId: ProviderIdSchema.describe('The provider\'s own id for the event.'),
  providerCode: z.enum(ProviderCode).describe('The adapter\'s id, as its events and sync runs name it.'),
  sport: z.enum(Sport),
  venue: z.string().optional(),
  location: z.string().optional(),
  startDate: WireDateSchema,
  end: StartWithPrecisionSchema.optional().describe('The event\'s end and how precisely it is stated (#3570): a day only (stored at 00:00 UTC of its last day, read as the end of that day in the sport league\'s time zone) or a time of day. Left out where the provider states none.'),
  rounds: z.number().int().min(1).optional(),
  providerLeagueCode: z.string().min(1).optional().describe('The provider\'s own code for the league the event belongs to.'),
  providerSlots: z.array(ProviderSlotPlaySchema).describe(
    'The places the event\'s games are in, as the provider names them, each with its games\' earliest and latest start. Empty where it names no place.',
  ),
  teams: z.array(ProviderIdSchema).readonly().optional().describe(
    'The provider\'s ids of the teams the event\'s games name, each once. Left out where the event has no games with teams (a golf tournament, a race).',
  ),
  sessions: z.array(ProviderSessionSchema).optional().describe('The event\'s sessions, where the provider lists them; left out where it lists none. Every session a document sends is played as a Round of the event, numbered in the order they start: a set converted from a vendor\'s data leaves out the sessions not played (practice, qualifying).'),
  format: z.enum(CompetitionFormat).optional().describe('How the event is decided, where the provider names it.'),
});

const ProviderOwnEventSchema = SportEventCommonSchema.extend({
  idKind: z.literal(ProviderEventIdKind.EVENT).describe('The id names one of our events.'),
  name: z.string().min(1).describe('The provider\'s own name for the event.'),
});
/** A provider event that is one of our events: the provider names it. */
export type ProviderOwnEvent = z.output<typeof ProviderOwnEventSchema>;

const ProviderSeasonSlateSchema = SportEventCommonSchema.extend({
  idKind: z.literal(ProviderEventIdKind.SEASON_SLATE).describe('The id names a Season\'s slate of games; its events are named by their competitions.'),
  name: z.never().optional(),
});
/** A provider event that is a Season's slate of games: the provider names none of our events by it. */
export type ProviderSeasonSlate = z.output<typeof ProviderSeasonSlateSchema>;

/**
 * A provider's event, discriminated on what its id names: one of our events carries the provider's
 * own name for it; a Season's slate carries none.
 */
export type ProviderEvent = ProviderOwnEvent | ProviderSeasonSlate;

const SportEventDetailPartsSchema = z.object({
  participants: z.array(ProviderParticipantSchema),
  games: z.array(ProviderScheduledGameSchema).optional().describe(
    'The event\'s games as the provider schedules them, for an event whose games it lists up front. Left out where it does not.',
  ),
});
/** One event with its field and, where the provider lists them, its games. */
export type ProviderEventDetail = ProviderEvent & z.output<typeof SportEventDetailPartsSchema>;

/** What a document's event leaves out: the provider, the sport and the league code are its provider league's, which the document names once. */
const NOT_STATED_IN_A_DOCUMENT = { providerCode: true, sport: true, providerLeagueCode: true } as const;

const DocumentEventSchema = z.discriminatedUnion('idKind', [
  ProviderOwnEventSchema.omit(NOT_STATED_IN_A_DOCUMENT),
  ProviderSeasonSlateSchema.omit(NOT_STATED_IN_A_DOCUMENT),
]).describe('One event as the provider states it.');

const DocumentEventDetailPartsSchema = z.object({
  participants: z.array(DocumentParticipantSchema).describe('The event\'s field.'),
  games: SportEventDetailPartsSchema.shape.games,
});
const DocumentEventDetailSchema = z.discriminatedUnion('idKind', [
  ProviderOwnEventSchema.omit(NOT_STATED_IN_A_DOCUMENT).extend(DocumentEventDetailPartsSchema.shape),
  ProviderSeasonSlateSchema.omit(NOT_STATED_IN_A_DOCUMENT).extend(DocumentEventDetailPartsSchema.shape),
]).describe('One event with its field and, where the provider lists them, its games.');

const ProviderRegularSeasonGameSchema = z.object({
  providerGameId: ProviderIdSchema,
  startsAt: WireDateSchema,
  startsAtPrecision: z.enum(StartPrecision).describe('DATE when the start is stated as a day only (stored at 00:00 UTC of that day); DATE_TIME when it has a time of day.'),
  completed: z.boolean(),
  teams: z.tuple([ProviderIdSchema, ProviderIdSchema]).readonly().describe('The two teams by the provider\'s ids, home first.'),
}).describe('A regular-season game: its start, whether it is completed, and its two teams.');
export type ProviderRegularSeasonGame = z.output<typeof ProviderRegularSeasonGameSchema>;

// --- Roster and box scores ---

const ProviderRosterPlayerSchema = z.object({
  externalId: ProviderIdSchema.describe('The provider\'s own id for the player.'),
  name: z.string().min(1),
  teamExternalId: ProviderIdSchema.nullable().describe('The provider\'s id for the player\'s team; null when they are on no team, or on several with none stated (teamsUnstated).'),
  teamsUnstated: z.literal(true).optional().describe('True when the provider lists the player on several teams and does not say which is theirs now. Left out otherwise.'),
  teamName: z.string().nullable().describe('The team\'s name as the provider states it with the player; null when it states none.'),
  positionCode: z.string().nullable().describe('The provider\'s code for the player\'s position, mapped by the league\'s position provider mappings; null when it states none.'),
  crossReferenceIds: z.array(z.object({ providerCode: z.enum(ProviderCode), externalId: ProviderIdSchema })).readonly().optional().describe(
    'The player\'s ids at other providers, where this provider states them. Left out where it states none.',
  ),
}).describe('One player of a provider league\'s roster.');
export type ProviderRosterPlayer = z.output<typeof ProviderRosterPlayerSchema>;

const ProviderPlayerGameStatsSchema = z.object({
  providerGameId: ProviderIdSchema.describe('The provider\'s own id for the game.'),
  playerExternalId: ProviderIdSchema.describe('The provider\'s own id for the player.'),
  playerName: z.string().nullable().describe('The player\'s name as the provider states it with the line; null where it states none.'),
  teamExternalId: ProviderIdSchema.nullable().describe('The provider\'s id for the team the player played for in this game; null where it names none.'),
  stats: z.array(z.object({ stat: z.enum(SportStat), value: z.number() })).readonly().describe('Each stat the provider states a value for; a stat it leaves out is not here.'),
}).describe('One player\'s line in one game\'s box score.');
export type ProviderPlayerGameStats = z.output<typeof ProviderPlayerGameStatsSchema>;

// --- The documents ---

/**
 * The version of each kind's document shape. A change to a kind's schema that a stored document
 * of the old shape would not satisfy raises its number; a load or a read of another version is
 * refused.
 */
export const PROVIDER_DOCUMENT_SHAPE_VERSIONS = {
  [ProviderSyncKind.EVENTS]: 4,
  [ProviderSyncKind.FIELD]: 4,
  [ProviderSyncKind.SCORES]: 1,
  [ProviderSyncKind.ROSTER]: 1,
  [ProviderSyncKind.BOX_SCORES]: 1,
} as const satisfies Record<ProviderSyncKind, number>;

/** The kinds whose documents cover one event; every other kind's documents cover a Season. */
type EventScopedDocumentKind = typeof ProviderSyncKind.FIELD | typeof ProviderSyncKind.SCORES | typeof ProviderSyncKind.BOX_SCORES;

/**
 * Whether each kind's document covers one event (true) or a Season (false): the one statement of
 * it outside the schemas below, which a compile-time check holds to them.
 */
const DOCUMENT_COVERS_ONE_EVENT = {
  [ProviderSyncKind.EVENTS]: false,
  [ProviderSyncKind.FIELD]: true,
  [ProviderSyncKind.SCORES]: true,
  [ProviderSyncKind.ROSTER]: false,
  [ProviderSyncKind.BOX_SCORES]: true,
} as const satisfies { [Kind in ProviderSyncKind]: Kind extends EventScopedDocumentKind ? true : false };

/** Whether a document of this kind covers one event, read by its `eventReadId`, rather than a Season. */
export function documentCoversOneEvent(kind: ProviderSyncKind): kind is EventScopedDocumentKind {
  return DOCUMENT_COVERS_ONE_EVENT[kind];
}

const SourceShape = {
  providerCode: z.enum(ProviderCode).describe('The provider the document is loaded for.'),
  providerLeagueCode: z.string().min(1).max(CODE_MAX_LENGTH).describe('That provider\'s own code for the league (a ProviderLeague\'s code).'),
} as const;

const SeasonScopeShape = { providerSeasonId: z.string().min(1).max(64).describe('The provider\'s own id for the Season the document covers (a Season\'s provider id).') } as const;
const EventScopeShape = {
  eventReadId: ProviderIdSchema.describe(
    'The id the event\'s syncs read it by: the provider\'s own id for the event, or, for a league whose events are found by their Season\'s slots, the provider\'s id for the Season. '
    + 'A document keyed by a Season\'s id holds the Season\'s games, and each event takes the games its slots place.',
  ),
} as const;

function shapeVersionOf<Kind extends ProviderSyncKind>(kind: Kind) {
  return z.literal(PROVIDER_DOCUMENT_SHAPE_VERSIONS[kind]).describe('The version of this kind\'s shape the document is written in. Another version is refused with 422 PROVIDER_DOCUMENT_SHAPE_VERSION.');
}

const DocumentWeekPollSchema = z.object({
  place: ProviderPlaceSchema.describe('The week the poll is for, by the place the document\'s games name it by.'),
  ranks: z.array(z.object({
    teamExternalId: ProviderIdSchema.describe('The provider\'s own id for the team, as the document\'s games name it.'),
    rank: z.number().int().min(1).describe('Its rank in the poll, 1 the best; teams tied share a rank.'),
  })).min(1).describe('The poll\'s ranked teams. Ranks past the league\'s poll size (ProviderLeague.pollRankCount) are not stored.')
    .refine((ranks) => new Set(ranks.map((rank) => rank.teamExternalId)).size === ranks.length, { error: 'A poll ranks a team once.' }),
}).describe('One week\'s poll as the provider published it before that week\'s games (#2165).');

const EventsProviderDocumentShape = z.object({
  kind: z.literal(ProviderSyncKind.EVENTS),
  shapeVersion: shapeVersionOf(ProviderSyncKind.EVENTS),
  ...SourceShape,
  ...SeasonScopeShape,
  events: z.array(DocumentEventSchema).describe('Every event of the Season, as the provider states them. An event left out is one the provider no longer states.'),
  leagueParticipants: z.array(DocumentParticipantSchema).optional().describe(
    'The league\'s teams, each with its conference and division codes, for a league whose participants are teams. Left out, the sync adds no Season team from a list.',
  ),
  regularSeasonGames: z.array(ProviderRegularSeasonGameSchema).optional().describe(
    'The Season\'s regular-season games, for a league whose slots are placed by calendar week. Left out, none is read.',
  ),
  weekPolls: z.array(DocumentWeekPollSchema).optional()
    .refine((polls) => polls === undefined || polls.every((poll, index) => polls.findIndex((other) => samePlace(other.place, poll.place)) === index), { error: 'A week has one poll.' })
    .describe(
      'Each week\'s poll as the provider published it before that week\'s games (#2165), for a league whose provider league\'s poll ranks teams (ProviderLeague.pollRankCount): '
      + 'a week\'s ranked contests pick from the games of its ranked teams. A week left out has no poll published yet; left out altogether, no week has one. '
      + 'A week\'s poll is stored once, by the first sync that finds every team in it mapped, and a later document cannot change it.',
    ),
  scheduleState: z.enum(SeasonScheduleState).optional().describe(
    'Whether `events` is the Season\'s whole schedule (#2644): COMPLETE when no event will be added, INCOMPLETE while more are to be announced. A cup over every slot of the Season crowns only once it is COMPLETE. Left out, the document does not say, and a root admin may state it.',
  ),
}).describe('A Season\'s schedule: what the league events sync reads.');

/** The header every example states; the sample download fills it from the scope asked for. */
const EXAMPLE_HEADER = { providerCode: ProviderCode.POOLMASTER, providerLeagueCode: 'example-league' } as const;
const EXAMPLE_SEASON_ID = 'example-season';
const EXAMPLE_EVENT_ID = 'example-event-1';
const EXAMPLE_STARTS_AT = '2027-03-04T17:00:00.000Z';
const EXAMPLE_ENDS_AT = '2027-03-07T23:00:00.000Z';
const EXAMPLE_SLOTS = [{ place: { matchType: SlotProviderMatchType.PROVIDER_CODE, code: 'example-slot' }, startsAt: EXAMPLE_STARTS_AT, startsAtPrecision: StartPrecision.DATE_TIME, endsAt: EXAMPLE_ENDS_AT, endsAtPrecision: StartPrecision.DATE_TIME }];

const EVENTS_EXAMPLE: z.input<typeof EventsProviderDocumentShape> = {
  kind: ProviderSyncKind.EVENTS,
  shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS[ProviderSyncKind.EVENTS],
  ...EXAMPLE_HEADER,
  providerSeasonId: EXAMPLE_SEASON_ID,
  events: [{ idKind: ProviderEventIdKind.EVENT, externalId: EXAMPLE_EVENT_ID, name: 'Example Event One', startDate: EXAMPLE_STARTS_AT, end: { at: EXAMPLE_ENDS_AT, precision: StartPrecision.DATE_TIME }, providerSlots: EXAMPLE_SLOTS }],
  scheduleState: SeasonScheduleState.INCOMPLETE,
};
const EventsProviderDocumentSchema = EventsProviderDocumentShape.meta({ example: EVENTS_EXAMPLE });

const FieldProviderDocumentShape = z.object({
  kind: z.literal(ProviderSyncKind.FIELD),
  shapeVersion: shapeVersionOf(ProviderSyncKind.FIELD),
  ...SourceShape,
  ...EventScopeShape,
  event: DocumentEventDetailSchema,
}).describe('One event\'s field and, where they are listed, its games: what the event field sync reads.');

const FIELD_EXAMPLE: z.input<typeof FieldProviderDocumentShape> = {
  kind: ProviderSyncKind.FIELD,
  shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS[ProviderSyncKind.FIELD],
  ...EXAMPLE_HEADER,
  eventReadId: EXAMPLE_EVENT_ID,
  event: {
    idKind: ProviderEventIdKind.EVENT,
    externalId: EXAMPLE_EVENT_ID,
    name: 'Example Event One',
    startDate: EXAMPLE_STARTS_AT,
    end: { at: EXAMPLE_ENDS_AT, precision: StartPrecision.DATE_TIME },
    providerSlots: EXAMPLE_SLOTS,
    participants: [
      { externalId: 'example-participant-1', name: 'Example Participant One' },
      { externalId: 'example-participant-2', name: 'Example Participant Two' },
    ],
  },
};
const FieldProviderDocumentSchema = FieldProviderDocumentShape.meta({ example: FIELD_EXAMPLE });

const ScoresProviderDocumentShape = z.object({
  kind: z.literal(ProviderSyncKind.SCORES),
  shapeVersion: shapeVersionOf(ProviderSyncKind.SCORES),
  ...SourceShape,
  ...EventScopeShape,
  scores: LiveScoreResultSchema,
}).describe('One event\'s scores so far: what the event scores sync reads.');

const SCORES_EXAMPLE: z.input<typeof ScoresProviderDocumentShape> = {
  kind: ProviderSyncKind.SCORES,
  shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS[ProviderSyncKind.SCORES],
  ...EXAMPLE_HEADER,
  eventReadId: EXAMPLE_EVENT_ID,
  scores: {
    category: 'GOLF',
    externalEventId: EXAMPLE_EVENT_ID,
    rounds: [
      { participantExternalId: 'example-participant-1', round: 1, strokes: 70, scoreToPar: -2, thru: 18, status: 'FINISHED' },
      { participantExternalId: 'example-participant-2', round: 1, strokes: 72, scoreToPar: 0, thru: 18, status: 'FINISHED' },
    ],
  },
};
const ScoresProviderDocumentSchema = ScoresProviderDocumentShape.meta({ example: SCORES_EXAMPLE });

const RosterProviderDocumentShape = z.object({
  kind: z.literal(ProviderSyncKind.ROSTER),
  shapeVersion: shapeVersionOf(ProviderSyncKind.ROSTER),
  ...SourceShape,
  ...SeasonScopeShape,
  players: z.array(ProviderRosterPlayerSchema).describe('Every player of the league\'s roster for the Season.'),
}).describe('A league\'s roster for one Season: what the roster sync reads.');

const ROSTER_EXAMPLE: z.input<typeof RosterProviderDocumentShape> = {
  kind: ProviderSyncKind.ROSTER,
  shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS[ProviderSyncKind.ROSTER],
  ...EXAMPLE_HEADER,
  providerSeasonId: EXAMPLE_SEASON_ID,
  players: [
    { externalId: 'example-player-1', name: 'Example Player One', teamExternalId: 'example-team-1', teamName: 'Example Team One', positionCode: 'example-position' },
    { externalId: 'example-player-2', name: 'Example Player Two', teamExternalId: 'example-team-1', teamName: 'Example Team One', positionCode: 'example-position' },
  ],
};
const RosterProviderDocumentSchema = RosterProviderDocumentShape.meta({ example: ROSTER_EXAMPLE });

const BoxScoresProviderDocumentShape = z.object({
  kind: z.literal(ProviderSyncKind.BOX_SCORES),
  shapeVersion: shapeVersionOf(ProviderSyncKind.BOX_SCORES),
  ...SourceShape,
  ...EventScopeShape,
  lines: z.array(ProviderPlayerGameStatsSchema).describe('Every player\'s line in each of the event\'s games the provider has a box score for.'),
}).describe('One event\'s box scores: what the box score sync reads.');

const BOX_SCORES_EXAMPLE: z.input<typeof BoxScoresProviderDocumentShape> = {
  kind: ProviderSyncKind.BOX_SCORES,
  shapeVersion: PROVIDER_DOCUMENT_SHAPE_VERSIONS[ProviderSyncKind.BOX_SCORES],
  ...EXAMPLE_HEADER,
  eventReadId: EXAMPLE_EVENT_ID,
  lines: [
    { providerGameId: 'example-game-1', playerExternalId: 'example-player-1', playerName: 'Example Player One', teamExternalId: 'example-team-1', stats: [{ stat: SportStat.POINTS, value: 21 }] },
  ],
};
const BoxScoresProviderDocumentSchema = BoxScoresProviderDocumentShape.meta({ example: BOX_SCORES_EXAMPLE });

/** A provider document of any kind, discriminated by `kind`. */
export const ProviderDocumentSchema = z.discriminatedUnion('kind', [
  EventsProviderDocumentSchema,
  FieldProviderDocumentSchema,
  ScoresProviderDocumentSchema,
  RosterProviderDocumentSchema,
  BoxScoresProviderDocumentSchema,
]).describe(
  'A provider document (#3282): what a provider whose reads return loaded documents answers for one sync kind and scope. '
  + 'Every id is the provider\'s own. For the POOLMASTER provider, a slot\'s place, a position and a conference are named by our own keys.',
);
/** A provider document as the sync reads it: every date a `Date`. */
export type ProviderDocument = z.output<typeof ProviderDocumentSchema>;
/** A provider document as JSON: what is loaded, stored and downloaded, every date an ISO string. */
export type ProviderDocumentWire = z.input<typeof ProviderDocumentSchema>;
/** One kind's document, decoded. */
export type ProviderDocumentOf<Kind extends ProviderSyncKind> = Extract<ProviderDocument, { kind: Kind }>;

registerWireSchema('ProviderDocument', ProviderDocumentSchema);

/** Each kind's example document: the one each kind's schema above carries as its OpenAPI `example`. */
const PROVIDER_DOCUMENT_EXAMPLES: { readonly [Kind in ProviderSyncKind]: Extract<ProviderDocumentWire, { kind: Kind }> } = {
  [ProviderSyncKind.EVENTS]: EVENTS_EXAMPLE,
  [ProviderSyncKind.FIELD]: FIELD_EXAMPLE,
  [ProviderSyncKind.SCORES]: SCORES_EXAMPLE,
  [ProviderSyncKind.ROSTER]: ROSTER_EXAMPLE,
  [ProviderSyncKind.BOX_SCORES]: BOX_SCORES_EXAMPLE,
};

/**
 * A copy of the example document of a kind (#3283), as its schema's OpenAPI `example` publishes
 * it. A documentation example, served as such: only the sample download and the load's refusal of
 * an unchanged sample read it, and the docs page test compares the page with it.
 */
export function providerDocumentExampleOf<Kind extends ProviderSyncKind>(kind: Kind): Extract<ProviderDocumentWire, { kind: Kind }> {
  return structuredClone(PROVIDER_DOCUMENT_EXAMPLES[kind]);
}

/** What a load reads before the document's own shape: its kind and the shape version it claims. */
export const ProviderDocumentHeaderSchema = z.object({ kind: z.enum(ProviderSyncKind), shapeVersion: z.number().int() });

const ProviderDocumentLoadResponseSchema = z.object({
  providerDocumentId: z.uuid().describe('The stored document.'),
  syncsQueued: z.number().int().min(1).describe('How many syncs of the document\'s kind the load queued: one for each Season or event it is for. Follow them on Activity.'),
  gamesNotHeld: z.array(z.string()).describe('Each game a game scores document names that no Game of a league syncing its scores from the provider league holds an id for (#3288): left out of every event\'s scores, never placed by its teams. Empty for every other document.'),
}).describe('What loading a provider document did.');
export type ProviderDocumentLoadResponse = z.infer<typeof ProviderDocumentLoadResponseSchema>;

registerSchema('ProviderDocumentLoadResponse', ProviderDocumentLoadResponseSchema);

const NewestProviderDocumentQuerySchema = z.object({
  sportLeagueId: z.uuid().describe('The sport league whose sync the document was loaded for.'),
  kind: z.enum(ProviderSyncKind).describe('The sync kind.'),
  sportEventId: z.uuid().optional().describe('The event, for a kind whose documents cover one event (FIELD, SCORES, BOX_SCORES); required for those, and not read for a kind whose documents cover a Season (EVENTS, ROSTER).'),
  sportLeagueSeasonId: z.uuid().optional().describe('The Season, for a kind whose documents cover a Season (EVENTS, ROSTER); left out, the league\'s current Season. Not read for an event\'s kind.'),
}).describe('Which of a sport league\'s loaded documents to answer.');
export type NewestProviderDocumentQuery = z.infer<typeof NewestProviderDocumentQuerySchema>;

registerSchema('NewestProviderDocumentQuery', NewestProviderDocumentQuerySchema);
