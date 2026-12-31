/**
 * Sports league cups (#841, #2036): a sport league Season's cups in a league, one per cup
 * definition ("2026 PGA TOUR Season Cup", "2026 PGA TOUR Majors Cup"). Every finishing place in a
 * contest the cup counts earns points from the league's points profile, and a squad scores from
 * its best entry. Standings are worked out from the contests' frozen places on every read, until
 * the cup crowns on its own once its season is over; a crowned cup reads what its crowning saved (#3971).
 */
import { z } from 'zod';
import {
  CupContestCount,
  CupName,
  CupStatus,
  CupTrophy,
  PodiumPlace,
  ContestType,
  SquadStatus,
  TeamIconKey,
  type TeamIconKey as TeamIconKeyValue,
} from '@poolmaster/shared/domain';
import { registerSchema } from './schema-registry';
import { DateTimeSchema, EVENT_NAME_FIELDS } from './common.dto';

const TeamIconKeyValues = Object.values(TeamIconKey) as [TeamIconKeyValue, ...TeamIconKeyValue[]];
const SquadStatusValues = Object.values(SquadStatus) as [SquadStatus, ...SquadStatus[]];

const PointsSchema = z.number().int().describe('Points in tenths of a point: 725 is 72.5. Show to one decimal.');

export const ListCupsQuerySchema = z.object({
  championshipYear: z.number().int().describe('The championship year whose cups to list, such as 2026: the year a season\'s title is won, which for a season spanning two years is the later one.'),
}).describe('Which season\'s cups to list.');
export type ListCupsQuery = z.infer<typeof ListCupsQuerySchema>;

export const CupPlaceDtoSchema = z.object({
  squadId: z.uuid(),
  squadName: z.string().describe('The squad\'s current name.'),
  squadIconKey: z.enum(TeamIconKeyValues).describe('The squad\'s built-in team icon.'),
  squadStatus: z.enum(SquadStatusValues).describe('The squad\'s status: INACTIVE for one shown because it placed in a counted contest.'),
  position: z.number().int().min(1).describe('Place in the cup, 1 best. Squads equal on points, wins and podiums share it.'),
  tied: z.boolean().describe('Whether another squad shares this place.'),
  displayPosition: z.string().describe('The place as shown: "T2" for a shared 2nd.'),
  points: PointsSchema,
  wins: z.number().int().describe('Counted contests the squad won, alone or tied.'),
  podiums: z.number().int().describe('Counted contests the squad finished 1st, 2nd or 3rd.'),
  contestsCounted: z.number().int().describe('Counted contests the squad placed in.'),
  movement: z.number().int().nullable().describe('Places gained (positive) or lost (negative) since before the latest counted contest went final; null until two contests have counted, and once the cup is crowned.'),
  trophy: z.enum(CupTrophy).nullable().describe('The trophy the squad took from a crowned cup: CHAMPION, RUNNER_UP or THIRD, shared on a tie. Null while the cup is open, below 3rd, and at 0 points.'),
}).describe('One squad\'s place in a cup. Every active squad has a row, at 0 points until it places; a crowned cup\'s rows are frozen at crowning.');
export type CupPlaceDto = z.infer<typeof CupPlaceDtoSchema>;

const CupStandingRowDtoSchema = CupPlaceDtoSchema.extend({
  podiumPlace: z.enum(PodiumPlace).nullable().describe('Its place on the podium, FIRST, SECOND or THIRD, which squads sharing a place share: FIRST is who leads, or won once the cup is crowned. Null below 3rd and at 0 points, so nobody leads until a contest has counted. Show who leads, won or is on the podium from this; never from `position` and `points`.'),
  leadMargin: z.number().int().nullable().describe('How far the one squad in 1st is ahead of the next, in tenths of a point; 0 when only a tie-break separates them. Null on every other row, while 1st is shared, and when no other squad is listed.'),
  pointsAfter: z.array(PointsSchema).describe('The squad\'s running total after each counted contest, in the order they went final (tenths): the race chart\'s line. Empty until a contest counts.'),
}).describe('One squad\'s row of a cup\'s standings, with its podium place and its race chart\'s line.');
export type CupStandingRowDto = z.infer<typeof CupStandingRowDtoSchema>;

export const CupWinnerDtoSchema = z.object({
  squadId: z.uuid(),
  squadName: z.string(),
}).describe('A squad that won a contest; a tie for 1st lists each.');
export type CupWinnerDto = z.infer<typeof CupWinnerDtoSchema>;

export const CupContestRowDtoSchema = z.object({
  id: z.uuid().describe('The row\'s own id, unique in the list: the contest\'s for an open cup, the cup\'s saved record of it for a crowned one.'),
  contestId: z.uuid().nullable().describe('The contest, for the link to its page; null once a crowned cup\'s contest no longer exists.'),
  name: z.string(),
  contestType: z.enum(ContestType),
  count: z.enum(CupContestCount).describe('The contest\'s status in the cup. OPEN: taking picks. LIVE: under way. COUNTED: final with places, which earned points. NO_RESULT: final with nobody placed, every event cancelled. Drafts are never listed, and a crowned cup lists only the contests final at its crowning.'),
  firstEventStartsAt: DateTimeSchema.describe('When its first event starts (instant).'),
  completedAt: DateTimeSchema.nullable().describe('When it went final (instant); null before.'),
  winners: z.array(CupWinnerDtoSchema).describe('The squads that won it; empty unless it counted.'),
}).describe('One of the league\'s contests the cup counts: its Season\'s, of a contest type the cup lists, on a slot it covers.');
export type CupContestRowDto = z.infer<typeof CupContestRowDtoSchema>;

const CupNextContestDtoSchema = CupContestRowDtoSchema.pick({ id: true, name: true, count: true, firstEventStartsAt: true })
  .describe('The contest that will count next in an open cup: a live one before one still taking picks, and of those the one whose first event starts earliest. `count` says which it is, LIVE or OPEN.');
export type CupNextContestDto = z.infer<typeof CupNextContestDtoSchema>;

export const CupDtoSchema = z.object({
  id: z.uuid(),
  leagueId: z.uuid(),
  championshipYear: z.number().int(),
  sportLeagueId: z.uuid(),
  sportLeagueName: z.string().describe('The sports league, such as "PGA TOUR".'),
  nameKind: z.enum(CupName).describe('What the cup is called: its display strings (`cupName.<KIND>`) are its name, its one line and its (?) text. NAMED fills `{{name}}` from `properName`.'),
  properName: z.string().nullable().describe('The proper part of a NAMED cup\'s name ("US Open"), never translated; null for every other kind.'),
  name: z.string().describe('The cup\'s full name in the source language: "2026 PGA TOUR Season Cup".'),
  status: z.enum(CupStatus).describe('OPEN while its standings are worked out on read; CROWNED once it crowned on its own, its standings frozen.'),
  crownedAt: DateTimeSchema.nullable().describe('When it was crowned (instant); null while open.'),
  isShown: z.boolean().describe('Whether screens show it: once a contest has counted in it. A cup is made with its first counted contest, before that contest is final.'),
  isOver: z.boolean().describe('Whether its season is behind it: crowned, or which slots it covers is known (an all-slots cup\'s Season stated complete, a listed-slots cup\'s listed slots all made), every slot it covers finished (cancelled ones too) and every contest it counts final. The calendar never decides it.'),
  expectedCrowningAt: DateTimeSchema.nullable().describe('When it is expected to crown (instant): the end of the last slot it covers; for an end stated as a day only, that is midnight of the next day in the sport league\'s time zone, so show `expectedCrowningDay` and not this. Null once crowned, while a covered slot\'s end is unknown, and while which slots it covers is not known (an all-slots cup\'s Season not yet stated complete).'),
  expectedCrowningDay: z.iso.date().nullable().describe('The day it is expected to crown (2026-02-08), when its last covered slot\'s end is stated as a day only: show this day as it is, in every time zone. Null when a time is stated, or with no expected crowning: show `expectedCrowningAt`.'),
  isRecentlyCrowned: z.boolean().describe('Crowned within the last week: League Home and the Trophy case say who won it.'),
  isProjectionOffered: z.boolean().describe('Whether getCupProjection can be asked for now: the cup is open and a contest it counts is live. Offer the projection only while true.'),
  expectedCrowningEvent: z.object(EVENT_NAME_FIELDS).nullable().describe('The name of the event that plays its last covered slot ("Tour Championship"), a week event\'s by its parts (#2314); null with no expected crowning, or before that event is made.'),
  standings: z.array(CupStandingRowDtoSchema).describe('Best first; squads sharing a place in name order.'),
  contests: z.array(CupContestRowDtoSchema).describe('Every contest it counts, drafts left out, by first event start.'),
  nextContestToCount: CupNextContestDtoSchema.nullable().describe('The contest that will count next. Null when none is waiting: every contest it counts is final, or the cup is crowned. Show it as given; never pick one from `contests`.'),
  isSportLeagueDefault: z.boolean().describe('Whether this is the cup to open when only its sports league is named, as an old Points race link does: the sports league\'s Season Cup, else the first of its cups listed. True for exactly one of each sports league\'s cups in the list.'),
}).describe('A cup in a league: one per sport league Season and cup definition, made with the league\'s first contest it counts, crowned on its own once its season is over.');
export type CupDto = z.infer<typeof CupDtoSchema>;

export const CupListResponseSchema = z.object({
  cups: z.array(CupDtoSchema).describe('The season\'s cups, by sports league and then cup (a Season Cup first).'),
}).describe('A season\'s cups.');
export type CupListResponse = z.infer<typeof CupListResponseSchema>;


export const CupSquadContestDtoSchema = z.object({
  id: z.uuid().describe('The row\'s own id, unique in the list: the contest\'s for an open cup, the cup\'s saved record of it for a crowned one.'),
  contestId: z.uuid().nullable().describe('The contest, for the link to its page; null once a crowned cup\'s contest no longer exists.'),
  name: z.string(),
  completedAt: DateTimeSchema.nullable().describe('When it went final (instant).'),
  place: z.number().int().min(1).nullable().describe('The squad\'s best entry\'s place, 1 best; null when it had no ranked entry.'),
  displayPlace: z.string().nullable().describe('The place as shown: "T2" for a shared 2nd; null when it had no ranked entry.'),
  rankedEntryCount: z.number().int().describe('Entries ranked in the contest.'),
  points: PointsSchema,
}).describe('One counted contest in a squad\'s cup points.');
export type CupSquadContestDto = z.infer<typeof CupSquadContestDtoSchema>;

export const CupSquadPointsDtoSchema = z.object({
  cupId: z.uuid(),
  cupName: z.string().describe('The cup\'s full name in the source language: "2026 PGA TOUR Season Cup".'),
  squadId: z.uuid(),
  squadName: z.string(),
  points: PointsSchema,
  contests: z.array(CupSquadContestDtoSchema).describe('Every counted contest, in the order they went final.'),
}).describe('One squad\'s cup points, contest by contest.');
export type CupSquadPointsDto = z.infer<typeof CupSquadPointsDtoSchema>;

export const CupSquadPointsResponseSchema = z.object({
  squadPoints: CupSquadPointsDtoSchema,
}).describe('One squad\'s cup points.');
export type CupSquadPointsResponse = z.infer<typeof CupSquadPointsResponseSchema>;

export const CupProjectedStandingDtoSchema = z.object({
  squadId: z.uuid(),
  position: z.number().int().min(1).describe('Place in the cup if the live contests ended now, 1 best; ties share it as in the standings.'),
  tied: z.boolean().describe('Whether another squad shares this place.'),
  displayPosition: z.string().describe('The place as shown: "T2" for a shared 2nd.'),
  points: PointsSchema.describe('Points if the live contests ended now (tenths), the counted contests\' included.'),
  movement: z.number().int().describe('Places gained (positive) or lost (negative) against the standings as they are.'),
}).describe('One squad\'s place in a cup if its live contests ended now.');
export type CupProjectedStandingDto = z.infer<typeof CupProjectedStandingDtoSchema>;

export const CupLiveContestDtoSchema = z.object({
  contestId: z.uuid(),
  name: z.string(),
}).describe('A live contest a cup projection counts.');
export type CupLiveContestDto = z.infer<typeof CupLiveContestDtoSchema>;

export const CupProjectionDtoSchema = z.object({
  cupId: z.uuid(),
  asOf: DateTimeSchema.describe('When it was worked out (instant): show it beside the projection, which does not refresh on its own.'),
  contests: z.array(CupLiveContestDtoSchema).describe('The live contests counted as if they ended now, by first event start; empty when none is live.'),
  standings: z.array(CupProjectedStandingDtoSchema).describe('Best first, one row per squad the standings show.'),
}).describe('An open cup\'s standings if every live contest it counts ended now, scored from each contest\'s leaderboard as it stands. Nothing is stored: show it greyed, as "if it ended now".');
export type CupProjectionDto = z.infer<typeof CupProjectionDtoSchema>;

export const CupProjectionResponseSchema = z.object({
  projection: CupProjectionDtoSchema,
}).describe('A cup\'s projected standings.');
export type CupProjectionResponse = z.infer<typeof CupProjectionResponseSchema>;

registerSchema('ListCupsQuery', ListCupsQuerySchema);
registerSchema('CupPlaceDto', CupPlaceDtoSchema);
registerSchema('CupStandingRowDto', CupStandingRowDtoSchema);
registerSchema('CupWinnerDto', CupWinnerDtoSchema);
registerSchema('CupContestRowDto', CupContestRowDtoSchema);
registerSchema('CupNextContestDto', CupNextContestDtoSchema);
registerSchema('CupDto', CupDtoSchema);
registerSchema('CupListResponse', CupListResponseSchema);
registerSchema('CupSquadContestDto', CupSquadContestDtoSchema);
registerSchema('CupSquadPointsDto', CupSquadPointsDtoSchema);
registerSchema('CupSquadPointsResponse', CupSquadPointsResponseSchema);
registerSchema('CupProjectedStandingDto', CupProjectedStandingDtoSchema);
registerSchema('CupLiveContestDto', CupLiveContestDtoSchema);
registerSchema('CupProjectionDto', CupProjectionDtoSchema);
registerSchema('CupProjectionResponse', CupProjectionResponseSchema);
