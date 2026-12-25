/**
 * The states no production code makes, written straight to the database for the tests that need
 * them (rules/testing-rules.md §1B *Test data sets inputs, never computed values*). Every other
 * state a test reads is built through the code that owns it.
 *
 * A state belongs here for one of four reasons, which each function's comment names:
 * - **refused**: the database refuses the row, and the test proves the refusal;
 * - **race**: another connection writes it mid-race, inside a lock the owner cannot be paused in;
 * - **earlier deploy**: a stored format an earlier deploy wrote, which current code no longer writes;
 * - **guarded**: a corrupt state production code refuses or repairs, with that guard named.
 *
 * Test code only.
 */
import type { Prisma, PrismaClient } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

// ── refused: the database refuses the row ────────────────────────────────────────────────────

/** Refused: a player stat row naming a side of another Game's Match (`sport_event_round_match_game_player_stats_side_fkey`). */
export function playerStatOnAnotherMatchSide(prisma: Db, data: Prisma.SportEventRoundMatchGamePlayerStatUncheckedCreateInput) {
  return prisma.sportEventRoundMatchGamePlayerStat.create({ data });
}

/** Refused: a second standing for one event participant (the standing's unique key). */
export function secondParticipantStanding(prisma: Db, sportEventParticipantId: string) {
  return prisma.sportEventParticipantStanding.create({ data: { sportEventParticipantId, status: 'IN_PROGRESS' } });
}

/** Refused: a player row naming another event's team row (`sport_event_participants_team_row_fkey`). */
export function playerRowOfAnotherEventsTeam(prisma: Db, data: { sportEventId: string; participantId: string; teamSportEventParticipantId: string }) {
  return prisma.sportEventParticipant.create({ data });
}

/** Refused: a round in a slot of another event (the round's composite event-slot key). */
export function roundInAnotherEventsSlot(prisma: Db, data: { sportEventId: string; sportEventSlotId: string; roundNumber: number; scheduledDate: Date }) {
  return prisma.sportEventRound.create({ data });
}

/**
 * Refused: a match row written straight to the table, for the match table's own checks under test
 * (`sport_event_round_matches_*`), plus the plain base row those checks start from. Only a defect in
 * the match writer could write either.
 */
export function matchRowForTableChecks(prisma: Db, data: Prisma.SportEventRoundMatchUncheckedCreateInput) {
  return prisma.sportEventRoundMatch.create({ data });
}

/**
 * Refused: a match side written straight to the table, for the side table's own checks under test
 * (`sport_event_round_match_sides_*`, its unique keys and its field key), plus the plain sides those
 * checks start from. Only a defect in the match writer could write either.
 */
export function matchSideForTableChecks(prisma: Db, data: Prisma.SportEventRoundMatchSideUncheckedCreateInput) {
  return prisma.sportEventRoundMatchSide.create({ data });
}

/** Refused: a match whose winner advances into itself (`sport_event_round_matches_advances_elsewhere`). */
export function matchAdvancingIntoItself(prisma: Db, matchId: string) {
  return prisma.sportEventRoundMatch.update({ where: { id: matchId }, data: { advancesToMatchId: matchId, advancesToSideNumber: 1 } });
}

/** Refused: a match whose loser advances into itself (`sport_event_round_matches_loser_advances_elsewhere`). */
export function matchSendingItsLoserIntoItself(prisma: Db, matchId: string) {
  return prisma.sportEventRoundMatch.update({ where: { id: matchId }, data: { loserAdvancesToMatchId: matchId, loserAdvancesToSideNumber: 1 } });
}

/** Refused: squares digits that are not 0 to 9 once each (`contest_squares_draws_digits_check`). */
export function squaresDrawWithRepeatedDigits(prisma: Db, contestId: string) {
  return prisma.contestSquaresDraw.create({
    data: { contestId, seed: 'bad', rowDigits: [0, 0, 1, 2, 3, 4, 5, 6, 7, 8], columnDigits: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] },
  });
}

// ── race: another connection writes it mid-race ──────────────────────────────────────────────

/** Race: a random draw recorded on another connection, holding the contest's lock while its row is written. */
export function drawRecordedOnAnotherConnection(tx: Prisma.TransactionClient, input: { contestId: string; drawnByUserId: string }) {
  return tx.contestDraw.create({ data: { ...input, seed: 'held-seed', fieldOrder: [], entryOrder: [] } });
}

/** Race: a squares draw recorded on another connection, holding the contest's lock while its row is written. */
export function squaresDrawOnAnotherConnection(tx: Prisma.TransactionClient, input: { contestId: string; drawnByUserId: string }) {
  const digits = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  return tx.contestSquaresDraw.create({ data: { ...input, seed: 'held-seed', rowDigits: digits, columnDigits: digits } });
}

/** Race: a pick change on another connection, holding the entry's lock while its pick is written. */
export function pickChangeOnAnotherConnection(tx: Prisma.TransactionClient, data: { entryId: string; sportEventParticipantId: string; lineupSlot: number }) {
  return tx.contestEntryPick.create({ data });
}

/** Race: a standings email position recorded and held open before its commit, which the recorder cannot be paused inside. */
export function standingsEmailPositionHeldOpen(tx: Prisma.TransactionClient, data: { contestEntryId: string; position: number }) {
  return tx.contestEntryStandingsEmailPosition.create({ data });
}

// ── guarded: a corrupt state production code refuses ─────────────────────────────────────────

/** Guarded: an event on no Season slot, which every create path refuses; the slot actions answer it `SPORT_EVENT_HAS_NO_SLOT`. */
export function eventOnNoSlot(prisma: Db, data: Prisma.SportEventUncheckedCreateInput) {
  return prisma.sportEvent.create({ data });
}

/**
 * Guarded: a team the Season does not hold, on a released event's field. No route adds a field
 * row once the field is loaded, and a Season's feed names only its own teams; a pick of the row is
 * refused for holding no tier (TIER_MISSING).
 */
export async function strangerOnReleasedField(prisma: Db, data: { sportLeagueId: string; sportEventId: string; name: string }) {
  const stranger = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: data.sportLeagueId, participantType: 'TEAM', name: data.name, status: 'ACTIVE' } });
  return prisma.sportEventParticipant.create({ data: { sportEventId: data.sportEventId, participantId: stranger.id } });
}

/**
 * Guarded: a vendor re-map's unmatched player, the REMAP_PLAYER_UNMATCHED finding a re-map onto
 * another network provider raises for a player that provider's roster sends and none of the
 * league's matches, beside the league's own player a root admin maps it to. No route raises it
 * today: a re-map reads a roster only when it moves to another network provider, and BALLDONTLIE is
 * the only one (#2517). A test data document can't stand in for a vendor's roster, as a league
 * takes its feed or test data, never both. The finding offers "map to" (MAP_PARTICIPANT).
 */
export async function vendorRemapUnmatchedPlayer(prisma: Db, data: { sportLeagueId: string; providerId: string; playerName: string; providerValue: string; providerValueName: string }) {
  const player = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: data.sportLeagueId, name: data.playerName, participantType: 'INDIVIDUAL' }, select: { id: true } });
  const seen = new Date();
  const finding = await prisma.providerSyncFinding.create({
    data: {
      sportLeagueId: data.sportLeagueId,
      kind: 'REMAP_PLAYER_UNMATCHED',
      severity: 'WARNING',
      providerId: data.providerId,
      providerValue: data.providerValue,
      providerValueName: data.providerValueName,
      firstSeenAt: seen,
      lastSeenAt: seen,
      statusChangedAt: seen,
    },
    select: { id: true },
  });
  return { playerId: player.id, findingId: finding.id };
}
