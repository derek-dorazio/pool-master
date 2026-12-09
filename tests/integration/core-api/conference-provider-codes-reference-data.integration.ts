/**
 * The reference data's conference and division provider codes against what the live feed sends
 * (#2843). A provider code is "the provider's own code, exactly as its feed sends it": a team whose
 * code matches no seeded row is written with no Season row and raises CONFERENCE_UNMAPPED, so a
 * seeded code the feed never sends leaves the league's every team out of its conferences. Every
 * league with a recorded teams response (#2797) is read through the real adapter, as its
 * participants sync reads it, and its codes are held to its seeded rows both ways. No league is
 * named here: which leagues are checked is which responses are recorded.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ProviderCode, type Sport } from '@poolmaster/shared/domain';
import { BalldontlieAdapter } from '../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { BALLDONTLIE_PATHS, isBalldontlieLeagueCode } from '../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';
import type { ProviderParticipant } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { BALLDONTLIE_FIXTURE_DIR } from '../../support/balldontlie-vendor-spec';
import { getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';

/** A recorded response (#2797): the request that fetched it and what the feed answered. */
interface Recording {
  endpoint: string;
  response: unknown;
}

/** Every recorded response under the fixtures, by the endpoint path that answered it. */
function recordingsByEndpoint(): Map<string, Recording> {
  const recordings = new Map<string, Recording>();
  for (const entry of readdirSync(BALLDONTLIE_FIXTURE_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = resolve(BALLDONTLIE_FIXTURE_DIR, entry.name);
    for (const file of readdirSync(dir).filter((name) => name.startsWith('recorded-') && name.endsWith('.json'))) {
      const parsed = JSON.parse(readFileSync(resolve(dir, file), 'utf8')) as { recording?: { endpoint?: unknown }; response?: unknown };
      const endpoint = parsed.recording?.endpoint;
      if (typeof endpoint !== 'string') throw new Error(`${entry.name}/${file} names no endpoint in its recording header`);
      recordings.set(endpoint, { endpoint, response: parsed.response });
    }
  }
  return recordings;
}

/** The provider league codes whose teams endpoint has a recorded response, with that response. */
function recordedTeamsByLeague(): Map<string, Recording> {
  const recordings = recordingsByEndpoint();
  const byLeague = new Map<string, Recording>();
  for (const [code, paths] of Object.entries(BALLDONTLIE_PATHS)) {
    const teamsPath = 'teams' in paths ? paths.teams : undefined;
    const recording = teamsPath === undefined ? undefined : recordings.get(teamsPath);
    if (recording !== undefined) byLeague.set(code, recording);
  }
  return byLeague;
}

/** The league's teams as its participants sync reads them: the real adapter, answered by the recorded response. */
async function participantsOf(league: { code: string; sport: Sport; name: string }, recording: Recording): Promise<ProviderParticipant[]> {
  const originalFetch = global.fetch;
  global.fetch = (input) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname !== recording.endpoint) return Promise.resolve(new Response('not recorded', { status: 404 }));
    return Promise.resolve(new Response(JSON.stringify(recording.response), { status: 200, headers: { 'content-type': 'application/json' } }));
  };
  try {
    const adapter = new BalldontlieAdapter({
      connection: () => ({ baseUrl: 'https://api.balldontlie.io', requestsPerMinute: 600 }),
      apiKey: 'test-api-key',
      leagues: [league],
    });
    return await adapter.getLeagueParticipants(league.sport, { providerLeagueCode: league.code });
  } finally {
    global.fetch = originalFetch;
  }
}

/** One league's seeded codes at the provider, and the codes its recorded teams carry. */
interface LeagueCodes {
  league: string;
  seededConferences: Set<string>;
  seededDivisions: Set<string>;
  sentConferences: Set<string>;
  sentDivisions: Set<string>;
}

/** A division code is only a code inside its conference: kept as "conference / division". */
const divisionKey = (conferenceCode: string, divisionCode: string): string => `${conferenceCode} / ${divisionCode}`;

async function codesOfRecordedLeagues(): Promise<LeagueCodes[]> {
  const recorded = recordedTeamsByLeague();
  const mappings = await getPrisma().sportLeagueProviderMapping.findMany({
    where: { providerLeague: { provider: { code: ProviderCode.BALLDONTLIE }, code: { in: [...recorded.keys()] } } },
    select: {
      sportLeague: { select: { name: true, _count: { select: { conferences: true } } } },
      providerLeague: { select: { code: true, name: true, sport: { select: { sport: true } } } },
      conferenceCodes: { select: { providerCode: true, conferenceId: true } },
      divisionCodes: { select: { providerCode: true, conferenceId: true } },
    },
  });
  const codes: LeagueCodes[] = [];
  for (const mapping of mappings) {
    const { code, name, sport } = mapping.providerLeague;
    const recording = recorded.get(code);
    // A league with no conferences writes every team with none, whatever the feed sends: its codes
    // are never read. That is also every league another suite makes on the same provider league.
    if (recording === undefined || !isBalldontlieLeagueCode(code) || mapping.sportLeague._count.conferences === 0) continue;
    const conferenceCodeOf = new Map(mapping.conferenceCodes.map((row) => [row.conferenceId, row.providerCode]));
    const participants = await participantsOf({ code, sport: sport.sport, name }, recording);
    codes.push({
      league: mapping.sportLeague.name,
      seededConferences: new Set(mapping.conferenceCodes.map((row) => row.providerCode)),
      seededDivisions: new Set(mapping.divisionCodes.map((row) => divisionKey(conferenceCodeOf.get(row.conferenceId) ?? '(no conference code)', row.providerCode))),
      sentConferences: new Set(participants.flatMap((team) => (team.conference === undefined ? [] : [team.conference.providerCode]))),
      sentDivisions: new Set(participants.flatMap((team) => (team.conference?.divisionProviderCode === undefined ? [] : [divisionKey(team.conference.providerCode, team.conference.divisionProviderCode)]))),
    });
  }
  return codes;
}

/** Each league's codes in `from` that are not in `within`, as "league: code" lines. */
function missing(codes: readonly LeagueCodes[], from: (league: LeagueCodes) => Set<string>, within: (league: LeagueCodes) => Set<string>): string[] {
  return codes.flatMap((league) => [...from(league)].filter((code) => !within(league).has(code)).map((code) => `${league.league}: ${code}`)).sort();
}

let leagues: LeagueCodes[];

beforeAll(async () => {
  await setupIntegrationTests();
  leagues = await codesOfRecordedLeagues();
});
afterAll(async () => {
  await teardownIntegrationTests();
});

describe('Reference data conference provider codes against the recorded feed', () => {
  it('reads every league with a recorded teams response and conferences, so the check below covers every league it can', () => {
    expect(leagues.length).toBeGreaterThan(0);
  });

  it('maps every conference code a recorded team carries to a seeded conference of its league, so no synced team is left out of its conference', () => {
    expect(missing(leagues, (league) => league.sentConferences, (league) => league.seededConferences)).toEqual([]);
  });

  it('seeds no conference code the recorded feed never sends, so every seeded conference can be matched', () => {
    expect(missing(leagues, (league) => league.seededConferences, (league) => league.sentConferences)).toEqual([]);
  });

  it('maps every division code a recorded team carries to a seeded division of its conference, so no synced team loses its division', () => {
    expect(missing(leagues, (league) => league.sentDivisions, (league) => league.seededDivisions)).toEqual([]);
  });

  it('seeds no division code the recorded feed never sends within its conference, so every seeded division can be matched', () => {
    expect(missing(leagues, (league) => league.seededDivisions, (league) => league.sentDivisions)).toEqual([]);
  });
});
