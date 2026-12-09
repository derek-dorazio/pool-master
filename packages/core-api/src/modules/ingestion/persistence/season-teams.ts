/**
 * A Season's teams (#2052, #2336), written from a team payload:
 * the league's own team list, read by each events sync (#2182, 10h.2c.3), and the teams an event's
 * field sync reads. A listed team gets its Season row only when a game of that Season names it
 * (#2907): the feed's games are who plays a Season, never the teams list, which also holds folded
 * franchises and all-star sides. Where the league has conferences, the feed's conference and
 * division codes place the team through the league's conference provider mappings.
 */

import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import {
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  requireProviderCodeOfSourceId,
  type ProviderSyncFindingRaise,
} from '@poolmaster/shared/domain';
import type { ProviderParticipant } from '../core/provider-interface';

/** A team the feed listed, with its participant id in the league. */
export interface SeasonTeamOfFeed {
  participantId: string;
  participant: ProviderParticipant;
}

/**
 * What the write did, the codes it could not place, and the codes it did place: a code placed now
 * is mapped, so an open CONFERENCE_UNMAPPED or DIVISION_UNMAPPED finding about it is settled.
 */
export interface SeasonTeamWrite {
  created: number;
  findings: Array<Omit<ProviderSyncFindingRaise, 'providerId'>>;
  placedCodes: { conference: string[]; division: string[] };
}

type Finding = SeasonTeamWrite['findings'][number];
type Placement = { conferenceId: string | null; divisionId: string | null };

const NOTHING: SeasonTeamWrite = { created: 0, findings: [], placedCodes: { conference: [], division: [] } };

/**
 * Who plays a Season, as far as some of its games show (#2907): the feed ids of the teams the
 * games name, each once. The one test of a team's place in a Season; every Season team writer
 * passes its games through it, whatever the league.
 */
export function seasonTeamIdsOfGames(games: Iterable<{ readonly teams: readonly string[] }>): Set<string> {
  const playing = new Set<string>();
  for (const game of games) for (const team of game.teams) playing.add(team);
  return playing;
}

/**
 * Writes the Season rows of the teams that have none, in a fixed number of statements whatever the
 * number of teams: the league's conferences with their codes at this provider in one read, the
 * teams' rows in the Season in one, and the new rows in one `createMany`.
 *
 * The first write stands (#2336): a team's row, its conference and division included, is never
 * changed by a later sync. The feed's team object is the team as it is today, not as it was that
 * Season, so a later sync of an older event must not rewrite the Season; a wrong first write is
 * corrected through the root admin's Season team PUT.
 *
 * A league with no conferences gives every listed team a row with no conference. A league with
 * conferences places a team only by the feed's code, never by a guess: inclusion only, as for
 * positions. A conference code with no row leaves the team without a row and raises
 * CONFERENCE_UNMAPPED, a division code with no row in the team's conference writes the team with
 * its conference alone and raises DIVISION_UNMAPPED, and a team the feed names no conference for,
 * or every team when the league's mappings at this provider code no conference yet, is left for a
 * later sync that does or for the root admin's Season team PUT. Nothing is deleted.
 *
 * Only the listed teams in `playing` (`seasonTeamIdsOfGames`, #2907) are written or judged: a team
 * no game of the Season names (a folded franchise, an all-star side) gets no row and raises nothing.
 */
export async function writeSeasonTeams(
  prisma: PrismaClient,
  input: { sportLeagueId: string; sportLeagueSeasonId: string; providerSourceId: string; teams: readonly SeasonTeamOfFeed[]; playing: ReadonlySet<string> },
): Promise<SeasonTeamWrite> {
  const { sportLeagueId, sportLeagueSeasonId, providerSourceId, playing } = input;
  const teams = input.teams.filter(({ participant }) => playing.has(participant.externalId));
  if (teams.length === 0) return NOTHING;

  const providerCode = requireProviderCodeOfSourceId(providerSourceId);
  const atProvider = { sportLeagueProviderMapping: { providerLeague: { provider: { code: providerCode } } } };
  const conferences = await prisma.sportLeagueConference.findMany({
    where: { sportLeagueId },
    select: {
      id: true,
      name: true,
      providerCodes: { where: atProvider, select: { providerCode: true, sportLeagueProviderMappingId: true } },
      divisions: { select: { id: true, providerCodes: { where: atProvider, select: { providerCode: true, sportLeagueProviderMappingId: true } } } },
    },
  });

  const { wanted, findings, placedCodes } = conferences.length === 0
    ? { wanted: new Map(teams.map(({ participantId }) => [participantId, { conferenceId: null, divisionId: null }] as const)), findings: [], placedCodes: NOTHING.placedCodes }
    : placeByCodes(sportLeagueId, conferences, teams);
  if (wanted.size === 0) return { ...NOTHING, findings, placedCodes };

  const existing = new Set((await prisma.sportLeagueSeasonTeam.findMany({
    where: { sportLeagueSeasonId, participantId: { in: [...wanted.keys()] } },
    select: { participantId: true },
  })).map((row) => row.participantId));
  const created: Prisma.SportLeagueSeasonTeamCreateManyInput[] = [...wanted]
    .filter(([participantId]) => !existing.has(participantId))
    .map(([participantId, row]) => ({ id: randomUUID(), sportLeagueId, sportLeagueSeasonId, participantId, ...row }));
  // A concurrent sync of the same Season may have written a row since the read: its first write stands too.
  if (created.length > 0) await prisma.sportLeagueSeasonTeam.createMany({ data: created, skipDuplicates: true });
  return { created: created.length, findings, placedCodes };
}

/**
 * Each team's conference and division from the feed's codes, through the league's conference
 * mappings at the provider; a league whose mappings there code no conference places no team.
 */
function placeByCodes(
  sportLeagueId: string,
  conferences: ReadonlyArray<{
    id: string;
    name: string;
    providerCodes: ReadonlyArray<{ providerCode: string; sportLeagueProviderMappingId: string }>;
    divisions: ReadonlyArray<{ id: string; providerCodes: ReadonlyArray<{ providerCode: string; sportLeagueProviderMappingId: string }> }>;
  }>,
  teams: readonly SeasonTeamOfFeed[],
): Pick<SeasonTeamWrite, 'findings' | 'placedCodes'> & { wanted: Map<string, Placement> } {
  const conferenceByCode = new Map(conferences.flatMap((conference) => conference.providerCodes.map((code) => [code.providerCode, {
    id: conference.id,
    name: conference.name,
    // A division code counts only on the mapping that named the conference's code.
    divisionByCode: new Map(conference.divisions.flatMap((division) => division.providerCodes
      .filter((divisionCode) => divisionCode.sportLeagueProviderMappingId === code.sportLeagueProviderMappingId)
      .map((divisionCode) => [divisionCode.providerCode, division.id] as const))),
  }] as const)));
  const wanted = new Map<string, Placement>();
  if (conferenceByCode.size === 0) return { wanted, findings: [], placedCodes: NOTHING.placedCodes };

  // One finding per kind and code, however many teams sent it.
  const unmappedConferences = new Map<string, Finding>();
  const unmappedDivisions = new Map<string, Finding>();
  const placedConferences = new Set<string>();
  const placedDivisions = new Set<string>();
  for (const { participantId, participant } of teams) {
    if (participant.conference === undefined) continue;
    const { providerCode: code, divisionProviderCode } = participant.conference;
    const conference = conferenceByCode.get(code);
    if (conference === undefined) {
      // Named by the first team the feed sent in it.
      if (!unmappedConferences.has(code)) unmappedConferences.set(code, {
        kind: ProviderSyncFindingKind.CONFERENCE_UNMAPPED,
        severity: ProviderSyncFindingSeverity.WARNING,
        sportLeagueId,
        sportEventId: null,
        providerValue: code,
        providerValueName: participant.name,
      });
      continue;
    }
    placedConferences.add(code);
    const divisionId = divisionProviderCode === undefined ? null : conference.divisionByCode.get(divisionProviderCode) ?? null;
    if (divisionProviderCode !== undefined && divisionId !== null) placedDivisions.add(divisionProviderCode);
    if (divisionProviderCode !== undefined && divisionId === null && !unmappedDivisions.has(divisionProviderCode)) {
      unmappedDivisions.set(divisionProviderCode, {
        kind: ProviderSyncFindingKind.DIVISION_UNMAPPED,
        severity: ProviderSyncFindingSeverity.WARNING,
        sportLeagueId,
        sportEventId: null,
        providerValue: divisionProviderCode,
        providerValueName: conference.name,
      });
    }
    wanted.set(participantId, { conferenceId: conference.id, divisionId });
  }
  return {
    wanted,
    findings: [...unmappedConferences.values(), ...unmappedDivisions.values()],
    placedCodes: { conference: [...placedConferences], division: [...placedDivisions] },
  };
}
