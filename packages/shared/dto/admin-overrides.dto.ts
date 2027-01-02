/**
 * Root admin override DTOs (#3281): one override of a fact the feed also writes, what its fact
 * holds now, and what each action it offers now would do. Root admin only.
 */
import { z } from 'zod';
import {
  ADMIN_FACT_ENTRY_REFUSALS,
  ADMIN_RESULT_ENTRY_REFUSALS,
  AdminOverrideCloseReason,
  AdminOverrideFact,
  AdminOverrideKind,
  AdminOverrideRemoval,
  AdminOverrideStatus,
  AdminOverrideSubject,
  FactValueSource,
  GameSideStatus,
  ParticipantStatus,
  MatchStatus,
  SportStat,
  PeriodKind,
  ProviderSyncFindingAction,
  SeasonScheduleState,
  SlotKind,
  Sport,
  SportEventParticipantStatus,
  StartPrecision,
  NOTE_MAX_LENGTH,
} from '@poolmaster/shared/domain';
import { AutomaticResettleDtoSchema } from './admin-consequence.dto';
import { DateTimeSchema, EVENT_NAME_FIELDS } from './common.dto';
import { registerSchema } from './schema-registry';

const AdminOverridePeriodSchema = z.object({
  kind: z.enum(PeriodKind).describe('REGULAR for a period of regulation, OVERTIME for one of overtime.'),
  periodNumber: z.number().int().min(1).describe('The period\'s number within its kind.'),
});

const AdminOverrideValueDtoSchema = z.discriminatedUnion('fact', [
  z.object({
    fact: z.literal(AdminOverrideFact.GAME_KICKOFF),
    kickoff: DateTimeSchema.describe('The Game\'s kickoff.'),
    precision: z.enum(StartPrecision).describe('Whether the kickoff is a time of day or a day only.'),
  }).describe('A Game\'s kickoff.'),
  z.object({
    fact: z.literal(AdminOverrideFact.GAME_PERIOD_SCORES),
    periods: z.array(AdminOverridePeriodSchema.extend({ score: z.number().int().min(0).describe('The side\'s points in the period.') })).describe('The side\'s points in each period, in the order played.'),
  }).describe('One side\'s whole set of period scores in a Game.'),
  z.object({
    fact: z.literal(AdminOverrideFact.GAME_SIDE_SCORE),
    score: z.number().int().min(0).describe('The side\'s final score in the Game.'),
    shootoutScore: z.number().int().min(0).nullable().describe('The kicks the side scored in the shoot-out that settled a level Game; null where none did.'),
  }).describe('One side\'s final score in a Game.'),
  z.object({
    fact: z.literal(AdminOverrideFact.STROKE_PLAY_ROUND),
    strokes: z.number().int().min(0).describe('The competitor\'s strokes in the round.'),
    scoreToPar: z.number().int().describe('The round\'s score to par: negative under par.'),
    thru: z.number().int().min(0).nullable().describe('The holes played so far; null when not stated.'),
    status: z.enum(GameSideStatus).nullable().describe('How the round ended; null while it is being played.'),
  }).describe('One competitor\'s round of stroke play.'),
  z.object({
    fact: z.literal(AdminOverrideFact.RACE_RESULT),
    status: z.enum(GameSideStatus).describe('How the runner\'s race ended.'),
    position: z.number().int().min(1).nullable().describe('The runner\'s finishing place (1 the winner; a dead heat shares one); null for a runner that did not finish, or a finisher not yet placed.'),
  }).describe('One runner\'s result in a race.'),
  z.object({
    fact: z.literal(AdminOverrideFact.GAME_PLAYER_STAT),
    value: z.number().int().describe('The stat\'s value in the player\'s box score line (rushing yards can be below zero).'),
  }).describe('One stat of a player\'s box score in a Game.'),
  z.object({
    fact: z.literal(AdminOverrideFact.FIELD_ROW_RANKING),
    ranking: z.number().int().describe('The field row\'s ranking in its event (1 is best).'),
  }).describe('A field row\'s ranking.'),
  z.object({
    fact: z.literal(AdminOverrideFact.FIELD_ROW_SEED),
    seedNumber: z.number().int().describe('The field row\'s seed in its event.'),
  }).describe('A field row\'s seed.'),
  z.object({
    fact: z.literal(AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN),
    oddsToWin: z.number().describe('The field row\'s odds to win its event.'),
  }).describe('A field row\'s odds to win.'),
  z.object({
    fact: z.literal(AdminOverrideFact.FIELD_ROW_STATUS),
    status: z.enum(SportEventParticipantStatus).describe('The field row\'s status in its event.'),
  }).describe('A field row\'s status.'),
  z.object({
    fact: z.literal(AdminOverrideFact.FIELD_ROW_PLACE),
    position: z.number().int().min(1).describe('The field row\'s place in its event: 1 is best, and a tie shares a place.'),
    displayPosition: z.string().describe('The place as shown: "3", or "T3" when shared.'),
  }).describe('A field row\'s place in its event, as its feed states it.'),
  z.object({
    fact: z.literal(AdminOverrideFact.SEASON_SCHEDULE_STATE),
    scheduleState: z.enum(SeasonScheduleState).describe('COMPLETE when the Season\'s schedule is final; INCOMPLETE while more is to be announced.'),
  }).describe('Whether a Season\'s schedule is complete.'),
  z.object({
    fact: z.literal(AdminOverrideFact.SEASON_SLOT_START),
    startsAt: DateTimeSchema.describe('The Season slot\'s start.'),
    precision: z.enum(StartPrecision).describe('Whether the start is a time of day or a day only.'),
  }).describe('A Season slot\'s start where no Game carries it (#3498).'),
  z.object({
    fact: z.literal(AdminOverrideFact.WEEK_POLL),
    ranks: z.array(z.object({
      participantId: z.uuid().describe('The ranked team, by our participant id.'),
      rank: z.number().int().min(1).describe('Its rank: 1 is best, and teams the poll ties share a rank.'),
    })).describe('The week\'s poll, best rank first.'),
  }).describe('A week\'s poll where its feed sent none (#3898).'),
  z.object({
    fact: z.literal(AdminOverrideFact.PARTICIPANT_NAME),
    name: z.string().describe('The participant\'s name as screens show it.'),
    firstName: z.string().nullable().describe('Its first name, where it is a person who has one.'),
    lastName: z.string().nullable().describe('Its last name, where it is a person who has one.'),
  }).describe('A participant\'s name with its first and last names, as one value (#3285).'),
  z.object({
    fact: z.literal(AdminOverrideFact.PARTICIPANT_NATIONALITY),
    nationality: z.string().describe('The participant\'s nationality or country code.'),
  }).describe('A participant\'s nationality (#3285).'),
  z.object({
    fact: z.literal(AdminOverrideFact.PARTICIPANT_STATUS),
    status: z.enum(ParticipantStatus).describe('The participant\'s status in its sport league.'),
  }).describe('A participant\'s status in its sport league (#3285).'),
  z.object({
    fact: z.literal(AdminOverrideFact.SLOT_VALUATION_TIER),
    tierKey: z.string().describe('The key of the tier the field row is in, in its slot\'s tier set (SportEventTierDto tierKey).'),
  }).describe('A field row\'s tier in one slot\'s tier set.'),
  z.object({
    fact: z.literal(AdminOverrideFact.EVENT_NAME),
    name: z.string().describe('The event\'s own name, as its league\'s events sync writes it from the feed.'),
  }).describe('An event\'s own name, where the feed sets it (#3285).'),
  z.object({
    fact: z.literal(AdminOverrideFact.EVENT_VENUE),
    venue: z.string().describe('Where the event is played.'),
  }).describe('An event\'s venue (#3285).'),
  z.object({
    fact: z.literal(AdminOverrideFact.EVENT_LOCATION),
    location: z.string().describe('Where the event is played: its town, region or country, as one line.'),
  }).describe('An event\'s location (#3710).'),
  z.object({
    fact: z.literal(AdminOverrideFact.GAME_STATUS),
    status: z.enum(MatchStatus).describe('The Game\'s status: CANCELLED when an admin calls the game off.'),
  }).describe('A Game\'s status.'),
]).describe('A value of the fact an override is about, in that fact\'s own shape.');
export type AdminOverrideValueDto = z.infer<typeof AdminOverrideValueDtoSchema>;

/**
 * Where an override's value is, by the kind of row it is keyed by (#3286): the ids a screen links
 * out by, each subject's own. `event` is how a member names the event its subject is in, `season`
 * how the Season's member names its Season (#2644), `participant` how the participant's member
 * names its participant (#3285), `slot` how a Season slot's member names its slot (#3498); those three are in no event. An event's own member is named as its event.
 */
function adminOverrideWhereSchema<Event extends z.ZodRawShape, Season extends z.ZodRawShape, Slot extends z.ZodRawShape, Participant extends z.ZodRawShape>(event: Event, season: Season, slot: Slot, participant: Participant) {
  return z.discriminatedUnion('subject', [
    // The side's branch first: its fields are a superset of the Game's, so no generated client's
    // union strips its side number.
    z.object({
      subject: z.literal(AdminOverrideSubject.GAME_SIDE),
      ...event,
      gameId: z.uuid().describe('The Game whose side it is about.'),
      sideNumber: z.number().int().describe('Which side of the Game.'),
    }).describe('A fact of one side of a Game: its period scores.'),
    // A player's stat before the Game's own branch too: its fields are a superset of the Game's.
    z.object({
      subject: z.literal(AdminOverrideSubject.GAME_PLAYER_STAT),
      ...event,
      gameId: z.uuid().describe('The Game whose box score it is in.'),
      participantId: z.uuid().describe('The player (SportLeagueParticipantDto id) whose stat it is.'),
      stat: z.enum(SportStat).describe('Which stat of the player\'s box score line.'),
    }).describe('One stat of a player\'s box score in a Game (#3284).'),
    z.object({
      subject: z.literal(AdminOverrideSubject.GAME),
      ...event,
      gameId: z.uuid().describe('The Game whose fact it is.'),
    }).describe('A Game\'s own fact: its kickoff.'),
    // A slot valuation's branch before the field row's: its fields are a superset of the row's.
    z.object({
      subject: z.literal(AdminOverrideSubject.SLOT_VALUATION),
      ...event,
      sportEventParticipantId: z.uuid().describe('The field row (SportEventParticipantDto id) whose tier it is.'),
      seasonSlotId: z.uuid().describe('The Season slot whose tier set the value is in.'),
    }).describe('A fact of one field row in one slot\'s tier set: its tier.'),
    z.object({
      subject: z.literal(AdminOverrideSubject.FIELD_ROW),
      ...event,
      sportEventParticipantId: z.uuid().describe('The field row (SportEventParticipantDto id) whose fact it is.'),
    }).describe('A fact of one row of an event\'s field: its ranking, seed, odds or status.'),
    // The slot's branch before the Season's: its fields are a superset of the Season's, so no
    // generated client's union strips its slot.
    z.object({
      subject: z.literal(AdminOverrideSubject.SEASON_SLOT),
      ...slot,
    }).describe('A Season slot\'s fact (#3498): its start, where no Game carries it. It is in no event.'),
    z.object({
      subject: z.literal(AdminOverrideSubject.SEASON),
      ...season,
    }).describe('A Season\'s own fact: whether its schedule is complete. It is in no event.'),
    z.object({
      subject: z.literal(AdminOverrideSubject.PARTICIPANT),
      sportLeagueId: z.uuid().describe('The participant\'s sport league.'),
      ...participant,
    }).describe('A participant\'s own fact: its name, nationality or status. It is in no event.'),
    z.object({
      subject: z.literal(AdminOverrideSubject.EVENT),
      ...event,
    }).describe('An event\'s own fact: its name or venue (#3285).'),
  ]).describe('Where the override\'s value is, by the kind of row it is keyed by.');
}

const AdminOverrideWhereDtoSchema = adminOverrideWhereSchema(
  { sportEventId: z.uuid().describe('The event its row is in.') },
  { sportLeagueId: z.uuid().describe('The Season\'s sport league.'), sportLeagueSeasonId: z.uuid().describe('The Season (SportLeagueSeasonDto id) whose fact it is.') },
  {
    sportLeagueId: z.uuid().describe('The slot\'s sport league.'),
    sportLeagueSeasonId: z.uuid().describe('The slot\'s Season (SportLeagueSeasonDto id).'),
    seasonSlotId: z.uuid().describe('The Season slot whose fact it is.'),
  },
  { participantId: z.uuid().describe('The participant (SportLeagueParticipantDto id) whose fact it is.') },
);

/** Where an override's value is, with its event's shown name: what a list of overrides links out by. */
export const AdminOverrideNamedWhereDtoSchema = adminOverrideWhereSchema(
  { sportEvent: z.object({ id: z.uuid().describe('The event (SportEventDto id).'), ...EVENT_NAME_FIELDS }).describe('The event its row is in, with its shown name: where its value is seen and changed.') },
  { sportLeagueSeason: z.object({ id: z.uuid().describe('The Season (SportLeagueSeasonDto id).'), name: z.string().describe('The Season\'s name ("2026").') }).describe('The Season whose fact it is, with its name: where its value is seen and changed.') },
  {
    sportLeagueSeason: z.object({ id: z.uuid().describe('The Season (SportLeagueSeasonDto id).'), name: z.string().describe('The Season\'s name ("2026").') }).describe('The slot\'s Season, with its name.'),
    seasonSlot: z.object({
      id: z.uuid().describe('The Season slot whose fact it is.'),
      name: z.string().nullable().describe('The league\'s proper name for the slot, or a test slot\'s label; null: screens use the word for its kind.'),
      slotKind: z.enum(SlotKind).describe('What kind of slot it is, for the word a screen shows when it has no name.'),
      weekNumber: z.number().int().nullable().describe('For a WEEK slot, its week; null otherwise.'),
    }).describe('The Season slot whose fact it is, with its name: where its value is seen and changed.'),
  },
  { participant: z.object({ id: z.uuid().describe('The participant (SportLeagueParticipantDto id).'), name: z.string().describe('The participant\'s name as screens show it.') }).describe('The participant whose fact it is, with its name: where its value is seen and changed.') },
);
export type AdminOverrideNamedWhereDto = z.infer<typeof AdminOverrideNamedWhereDtoSchema>;
export type AdminOverrideWhereDto = z.infer<typeof AdminOverrideWhereDtoSchema>;

const RemovalResettleDtoSchema = AutomaticResettleDtoSchema.nullable();

/**
 * What removing an override does, by how the feed's value comes back (#3502): each removal carries
 * only what it has, so a written feed value always names the value and when the feed sent it. The
 * widest member first, so no earlier branch strips a later one's fields (`rules/service-rules.md` §4).
 */
const AdminOverrideRemovalDtoSchema = z.discriminatedUnion('removal', [
  z.object({
    action: z.literal(ProviderSyncFindingAction.REMOVE_OVERRIDE),
    removal: z.literal(AdminOverrideRemoval.WRITES_HELD_FEED_VALUE).describe('A correction whose event\'s sync would not run now: the feed\'s value the correction held out is written now, as that feed\'s value.'),
    feedValue: AdminOverrideValueDtoSchema.describe('The feed\'s value written now: what the feed last said against the correction.'),
    feedValueAt: DateTimeSchema.describe('When the feed sent feedValue.'),
    automaticResettle: RemovalResettleDtoSchema.describe('The automatic Re-settle the written value is followed by, at once. Null where no contest has settled on the value.'),
  }),
  z.object({
    action: z.literal(ProviderSyncFindingAction.REMOVE_OVERRIDE),
    removal: z.literal(AdminOverrideRemoval.WRITES_UNSTATED_VALUE).describe('A correction holding out no feed value, of a fact a row always holds (a field row\'s status): the fact\'s unstated value is written now, the one the row is created with.'),
    valueBecomes: AdminOverrideValueDtoSchema.describe('The value written now: the fact\'s unstated value.'),
    syncQueued: z.boolean().describe('Whether the feed\'s sync of the event is queued too, as the event can still be synced: a feed that states the fact then writes its value.'),
    automaticResettle: RemovalResettleDtoSchema.describe('The automatic Re-settle the written value is followed by, at once. Null where no contest has settled on the value.'),
  }),
  z.object({
    action: z.literal(ProviderSyncFindingAction.REMOVE_OVERRIDE),
        removal: z.literal(AdminOverrideRemoval.SYNCS_FEED).describe('A correction whose sync would run now (the event\'s, or for an event\'s own name or venue with no feed value held, its league\'s events sync of the event\'s Season): the value stays until the feed\'s sync, queued by the removal, writes the feed\'s.'),
    feedValue: AdminOverrideValueDtoSchema.nullable().describe('What the feed last said against the correction; null where no sync has held a value out.'),
    automaticResettle: RemovalResettleDtoSchema.describe('The automatic Re-settle that follows once the feed\'s sync writes its value. Null where no contest has settled on the value.'),
  }),
  z.object({
    action: z.literal(ProviderSyncFindingAction.REMOVE_OVERRIDE),
    removal: z.literal(AdminOverrideRemoval.CLEARS_VALUE).describe('A fill: its value is cleared, and the feed\'s next run writes whatever it states.'),
    contestCount: z.number().int().min(0).nullable().describe('How many contests run on what the cleared value sets: for a week\'s poll, the contests on the week\'s event, whose ranked slate the removal takes away until the feed\'s poll arrives. Null for a value no contest is played on before it settles.'),
    automaticResettle: RemovalResettleDtoSchema.describe('The automatic Re-settle the cleared value is followed by, at once. Null where no contest has settled on the value.'),
  }),
  z.object({
    action: z.literal(ProviderSyncFindingAction.REMOVE_OVERRIDE),
    removal: z.literal(AdminOverrideRemoval.FEEDS_NEXT_WRITE).describe('A correction of a fact no sync can be queued for (a participant\'s name, nationality or status), with no feed value held: the value stays until the feed\'s next write of it, by a sync selected for the league. No time is known.'),
    automaticResettle: RemovalResettleDtoSchema.describe('The automatic Re-settle that follows once the feed writes its value. Null where no contest has settled on the value.'),
  }),
  z.object({
    action: z.literal(ProviderSyncFindingAction.REMOVE_OVERRIDE),
    removal: z.literal(AdminOverrideRemoval.RECALCULATES).describe('A value a calculation writes (a tier): the calculation runs again for the row in the removal, and its value is written.'),
    automaticResettle: RemovalResettleDtoSchema.describe('The automatic Re-settle the calculated value is followed by, at once. Null where no contest has settled on the value.'),
  }),
]).describe('What removing the override does, by how the feed\'s value comes back.');

const AdminOverrideConsequenceDtoSchema = z.discriminatedUnion('action', [
  AdminOverrideRemovalDtoSchema,
  z.object({
    action: z.literal(ProviderSyncFindingAction.KEEP_OVERRIDE),
    keptAgainst: AdminOverrideValueDtoSchema.describe('The feed\'s value the correction is kept over: the sync stays quiet until the feed sends another.'),
  }),
  z.object({
    action: z.literal(ProviderSyncFindingAction.PUT_VALUE_BACK),
    valueBecomes: AdminOverrideValueDtoSchema.describe('The fill\'s value, written back as a correction.'),
    replaces: AdminOverrideValueDtoSchema.nullable().describe('What the fact holds now, the feed\'s value; null for none.'),
    automaticResettle: AutomaticResettleDtoSchema.nullable().describe('The automatic Re-settle the value written back is followed by. Null where no contest has settled on the value.'),
  }),
  z.object({
    action: z.literal(ProviderSyncFindingAction.ACKNOWLEDGE_REPLACED_FILL),
  }),
]).describe('What one action on an override does, by the action\'s code: the answer a confirm shows before the action and the action sends after it.');
export type AdminOverrideConsequenceDto = z.infer<typeof AdminOverrideConsequenceDtoSchema>;

const AdminOverrideDtoSchema = z.object({
  id: z.uuid(),
  fact: z.enum(AdminOverrideFact).describe('Which fact it overrides.'),
  kind: z.enum(AdminOverrideKind).describe('FILL where the feed had stated no full value when it was entered; CORRECTION where it had.'),
  status: z.enum(AdminOverrideStatus).describe('OPEN while it stands; KEPT_OVER_FEED once a root admin kept it over a feed value; CLOSED once the feed\'s value or a newer entry replaced it, or it was removed.'),
  where: AdminOverrideWhereDtoSchema,
  note: z.string().describe('Why the root admin entered it.'),
  enteredBy: z.object({
    id: z.uuid(),
    displayName: z.string().describe('Their name, for display.'),
  }).nullable().describe('The root admin who entered it; null when that account was deleted.'),
  enteredAt: DateTimeSchema,
  value: AdminOverrideValueDtoSchema.nullable().describe('What the fact holds now; null for none. While the override stands this is the admin\'s value.'),
  heldFeedValue: AdminOverrideValueDtoSchema.nullable().describe('What the feed last said while the correction held it out; null until a sync holds one out.'),
  heldFeedValueAt: DateTimeSchema.nullable().describe('When the feed first sent the value now held out; null with heldFeedValue.'),
  periodsDifferingFromFeed: z.array(AdminOverridePeriodSchema).describe('For a side\'s period scores with a held feed value: the periods whose points differ between the value now and the feed\'s, or that only one of them has. Empty otherwise.'),
  keptAgainstFeedValue: AdminOverrideValueDtoSchema.nullable().describe('The feed\'s value a root admin kept this over; null unless it was ever kept.'),
  closeReason: z.enum(AdminOverrideCloseReason).nullable().describe('Why it closed; null while it stands.'),
  closedValue: AdminOverrideValueDtoSchema.nullable().describe('What it held when it closed and the fact stopped holding it; null while it stands, and when the feed came to agree.'),
  actions: z.array(AdminOverrideConsequenceDtoSchema).describe('Each action it offers now with what it would do, in the order to offer them. Empty for an override nothing can be done with.'),
  yearClosed: z.boolean().describe('Whether its value can no longer be changed because the championship year of its event or Season is closing or settled: REMOVE_OVERRIDE and PUT_VALUE_BACK are then not offered, and refused 409 CHAMPIONSHIP_YEAR_CLOSED.'),
}).describe('One root admin override of a fact the feed also writes.');

const AdminOverrideResponseSchema = z.object({
  adminOverride: AdminOverrideDtoSchema,
}).describe('One root admin override.');
export type AdminOverrideResponse = z.infer<typeof AdminOverrideResponseSchema>;

const StandingAdminOverrideDtoSchema = z.object({
  id: z.uuid().describe('The override: getAdminOverride reads it with each action it offers now.'),
  fact: AdminOverrideDtoSchema.shape.fact,
  kind: AdminOverrideDtoSchema.shape.kind,
  status: z.enum([AdminOverrideStatus.OPEN, AdminOverrideStatus.KEPT_OVER_FEED]).describe('OPEN while it stands; KEPT_OVER_FEED once a root admin kept it over a feed value.'),
  sportLeague: z.object({ id: z.uuid(), name: z.string(), sport: z.enum(Sport), sportUrlSegment: z.string().describe('The URL segment of its sport: what a link to one of its events names the sport by.') }).describe('The sport league of its event or Season.'),
  where: AdminOverrideNamedWhereDtoSchema,
  note: AdminOverrideDtoSchema.shape.note,
  enteredBy: AdminOverrideDtoSchema.shape.enteredBy,
  enteredAt: DateTimeSchema,
  value: AdminOverrideValueDtoSchema.nullable().describe('What the fact holds now: the admin\'s value, which stands over the feed\'s; null for none.'),
  heldFeedValue: AdminOverrideDtoSchema.shape.heldFeedValue,
  heldFeedValueAt: AdminOverrideDtoSchema.shape.heldFeedValueAt,
  keptAgainstFeedValue: AdminOverrideDtoSchema.shape.keptAgainstFeedValue,
  lastSyncRunId: z.uuid().nullable().describe('The latest sync run that raised a finding about it, the run that last met it with a different value (getProviderSyncRun); null when none has.'),
  openFindingId: z.uuid().nullable().describe('Its open finding (FEED_DISAGREES_WITH_OVERRIDE): the flag a root admin closes with removeAdminOverride or keepAdminOverride; null while none is open.'),
}).describe('One standing root admin override: a value held by hand over the feed, or in place of a value it has not sent.');

/** One of our rows overrides hang on (#3284 slices 7+8): the kind of row and its id, as a subject row is read and acted on by. */
const AdminOverrideSubjectShape = {
  subject: z.enum(AdminOverrideSubject).describe('The kind of row its overrides hang on: a Game (its kickoff), one side\'s result in a Game (its period scores and final score), a field row (its ranking, seed, odds and status) or a Season (whether its schedule is complete).'),
  subjectId: z.uuid().describe('The row\'s id: the Game, the side\'s result, the field row or the Season. getAdminOverrideSubjectRow reads the row with what each of its values offers.'),
};

const StandingAdminOverrideRowDtoSchema = z.object({
  ...AdminOverrideSubjectShape,
  standingOverrides: z.array(StandingAdminOverrideDtoSchema).min(1).describe('The row\'s standing overrides, one per fact it holds, oldest entry first: only the values still held.'),
}).describe('One row a root admin holds values of by hand (#3284 slices 7+8): every standing override of one Game side, Game, field row or Season, as one row.');

const StandingAdminOverridesResponseSchema = z.object({
  rows: z.array(StandingAdminOverrideRowDtoSchema).describe('Every row with a standing override in every league, one per row however many of its values are held, in the order of each row\'s oldest entry.'),
}).describe('What a root admin holds by hand.');
export type StandingAdminOverridesResponse = z.infer<typeof StandingAdminOverridesResponseSchema>;

const AdminOverrideNoteRequestSchema = z.object({
  note: z.string().trim().min(1).max(NOTE_MAX_LENGTH).describe('Why: kept with the override.'),
}).describe('A root admin\'s reason for keeping a correction over the feed, or for putting a replaced value back.');
export type AdminOverrideNoteRequest = z.infer<typeof AdminOverrideNoteRequestSchema>;

const AdminOverrideActionResponseSchema = z.object({
  adminOverrideId: z.uuid().describe('The override the action was taken on.'),
  where: AdminOverrideWhereDtoSchema.describe('Where its value is: what a screen reads again (its event, or its Season).'),
  consequence: AdminOverrideConsequenceDtoSchema,
  resettleQueued: z.object({
    seasonSlotId: z.uuid().describe('The settled Season slot (SportLeagueSeasonSlotDto.id).'),
    dueAt: DateTimeSchema.describe('When the Re-settle is due: the end of the correction\'s quiet window after the change, or the time of the Re-settle already waiting that it joined.'),
  }).nullable().describe('The automatic Re-settle the change left waiting. Null where the action wrote no change to a settled result now: one that reaches no settled contest, keeping or acknowledging, and removing a correction the feed\'s sync then writes, whose value changes when the sync writes it.'),
}).describe('What an action on an override did.');
export type AdminOverrideActionResponse = z.infer<typeof AdminOverrideActionResponseSchema>;

const AdminOverrideSubjectRowValueDtoSchema = AdminOverrideDtoSchema.extend({
  openFindingId: z.uuid().nullable().describe('Its open finding (FEED_DISAGREES_WITH_OVERRIDE, or ADMIN_FILL_REPLACED for a replaced fill); null while none is open.'),
}).describe('One value of a row as its override\'s own read has it (getAdminOverride), with its open finding.');

const AdminOverrideTogetherDtoSchema = z.object({
  action: z.enum([ProviderSyncFindingAction.REMOVE_OVERRIDE, ProviderSyncFindingAction.KEEP_OVERRIDE]).describe('The action the row takes together: removeAdminOverrideSubjectRow or keepAdminOverrideSubjectRow.'),
  adminOverrideIds: z.array(z.uuid()).min(1).describe('The row\'s overrides that offer it now, each named in values with what it would do: what the confirm names and the action is sent.'),
}).describe('What one action takes on together across a row.');

const AdminOverrideSubjectRowResponseSchema = z.object({
  ...AdminOverrideSubjectShape,
  where: AdminOverrideWhereDtoSchema.describe('Where the row is: its event (with its Game and side, or its field row), or its Season.'),
  values: z.array(AdminOverrideSubjectRowValueDtoSchema).min(1).describe('Every override of the row that offers something now, oldest entry first: its standing overrides (only the values still held) and its fills the feed replaced while their finding is open. Each carries its own actions.'),
  together: z.array(AdminOverrideTogetherDtoSchema).describe('For Remove and for Keep, the values each acts on together, where any offers it; empty when neither is offered.'),
}).describe('One row a root admin reads and acts on together (#3284 slices 7+8): the values of one Game side, Game, field row or Season, each with its own actions, and what Remove and Keep take together.');
export type AdminOverrideSubjectRowResponse = z.infer<typeof AdminOverrideSubjectRowResponseSchema>;

const AdminOverrideTogetherRequestSchema = z.object({
  adminOverrideIds: z.array(z.uuid()).min(1).describe('The overrides the row\'s read named for the action (together[].adminOverrideIds): the action takes exactly these, or nothing.'),
}).describe('A root admin\'s Remove across a row, naming the values its confirm showed.');
export type AdminOverrideTogetherRequest = z.infer<typeof AdminOverrideTogetherRequestSchema>;

const AdminOverrideKeepTogetherRequestSchema = AdminOverrideTogetherRequestSchema.extend({
  note: AdminOverrideNoteRequestSchema.shape.note,
}).describe('A root admin\'s Keep across a row, naming the values its confirm showed, with one note kept on each.');
export type AdminOverrideKeepTogetherRequest = z.infer<typeof AdminOverrideKeepTogetherRequestSchema>;

const AdminOverrideTogetherResponseSchema = z.object({
  results: z.array(AdminOverrideActionResponseSchema).describe('What the action did to each value, in the row\'s order.'),
  resettlesQueued: z.array(AdminOverrideActionResponseSchema.shape.resettleQueued.unwrap()).describe('The automatic Re-settles the row\'s changes left waiting, one per settled slot: one for a row in one slot, however many of its values changed. Empty where no change reached a settled contest.'),
}).describe('What an action taken together across a row did.');
export type AdminOverrideTogetherResponse = z.infer<typeof AdminOverrideTogetherResponseSchema>;

/** One value a root admin may enter, as a page that shows it with its source reads it (#3284). */
export const EnterableValueDtoSchema = z.object({
  fact: z.enum(AdminOverrideFact).describe('Which fact it is.'),
  value: AdminOverrideValueDtoSchema.nullable().describe('What the fact holds now, in its own shape; null while it holds none.'),
  source: z.enum(FactValueSource).nullable().describe('Where the value came from: ADMIN exactly while `adminOverride` stands, else FEED, or SYSTEM for a value we calculate; null where there is no value and no override.'),
  adminOverride: StandingAdminOverrideDtoSchema
    .pick({ id: true, kind: true, note: true, enteredBy: true, enteredAt: true, heldFeedValue: true, heldFeedValueAt: true })
    .extend({
      subject: z.enum(AdminOverrideSubject).describe('The kind of row it hangs on: with `subjectId`, what getAdminOverrideSubjectRow reads the row\'s overrides by.'),
      subjectId: z.uuid().describe('That row\'s id.'),
    })
    .nullable()
    .describe('The root admin\'s standing override of it; null while none stands. What Remove and Keep would do is read when one is pressed (getAdminOverride).'),
  entryRefusal: z.enum([...new Set([...ADMIN_FACT_ENTRY_REFUSALS, ...ADMIN_RESULT_ENTRY_REFUSALS])]).nullable().describe('Why no entry of it can be made now, whatever value is typed: the code the entry\'s write refuses with, by the same rule. Null when it can be: only then is Edit offered. A refusal the value typed decides is the write\'s alone. SPORT_EVENT_NOT_BRACKET on the status of a round the field plays: the round is called off whole, which getEventRoundCallOff offers.'),
}).describe('One value with where it came from, and the override that stands on it.');
export type EnterableValueDto = z.infer<typeof EnterableValueDtoSchema>;

registerSchema('EnterableValueDto', EnterableValueDtoSchema);
registerSchema('AdminOverrideValueDto', AdminOverrideValueDtoSchema);
registerSchema('AdminOverrideWhereDto', AdminOverrideWhereDtoSchema);
registerSchema('AdminOverrideNamedWhereDto', AdminOverrideNamedWhereDtoSchema);
registerSchema('AdminOverrideConsequenceDto', AdminOverrideConsequenceDtoSchema);
registerSchema('AdminOverrideDto', AdminOverrideDtoSchema);
registerSchema('AdminOverrideResponse', AdminOverrideResponseSchema);
registerSchema('StandingAdminOverrideDto', StandingAdminOverrideDtoSchema);
registerSchema('StandingAdminOverridesResponse', StandingAdminOverridesResponseSchema);
registerSchema('AdminOverrideNoteRequest', AdminOverrideNoteRequestSchema);
registerSchema('AdminOverrideActionResponse', AdminOverrideActionResponseSchema);
registerSchema('AdminOverrideSubjectRowResponse', AdminOverrideSubjectRowResponseSchema);
registerSchema('AdminOverrideTogetherRequest', AdminOverrideTogetherRequestSchema);
registerSchema('AdminOverrideKeepTogetherRequest', AdminOverrideKeepTogetherRequestSchema);
registerSchema('AdminOverrideTogetherResponse', AdminOverrideTogetherResponseSchema);
