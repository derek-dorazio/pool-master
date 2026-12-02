/**
 * A team's row in a Season's team list (#2336, #2337), as the team sync writes it: a roster row
 * names its team through this row. Made when the Season has none for the team, with no conference.
 */
import type { PrismaClient } from '@prisma/client';

export async function seasonTeamIdOf(
  prisma: Pick<PrismaClient, 'sportLeagueSeasonTeam'>,
  team: { sportLeagueId: string; sportLeagueSeasonId: string; participantId: string },
): Promise<string> {
  const row = await prisma.sportLeagueSeasonTeam.upsert({
    where: { sportLeagueSeasonId_participantId: { sportLeagueSeasonId: team.sportLeagueSeasonId, participantId: team.participantId } },
    create: team,
    update: {},
    select: { id: true },
  });
  return row.id;
}
