import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readDocumentSet } from '@poolmaster/test-data-documents/read-set';

const SETS = join(__dirname, '../../../packages/test-data-documents/sets');
const setFolders = readdirSync(SETS).flatMap((file) => readdirSync(join(SETS, file)).map((league) => join(SETS, file, league))).filter((folder) => statSync(folder).isDirectory());

describe('the committed test data document sets', () => {
  it('has at least one set', () => {
    expect(setFolders.length).toBeGreaterThan(0);
  });

  it.each(setFolders)('%s holds only documents the API takes, in load order: its EVENTS document first, each event\'s FIELD document before its scores', (folder) => {
    const set = readDocumentSet(folder);
    expect(set.documents[0]?.document.kind).toBe('EVENTS');
    const fielded = new Set<string>();
    for (const { document, dueAt } of set.documents) {
      if (document.kind === 'FIELD') fielded.add(document.eventReadId);
      if (document.kind === 'SCORES') {
        expect(fielded.has(document.eventReadId)).toBe(true);
        expect(dueAt).not.toBeNull();
      }
    }
  });

  it.each(setFolders)('%s sends a moment\'s SCORES before a FIELD due at the same moment, as a feed names a round\'s winners only once their games are final (#3715)', (folder) => {
    const set = readDocumentSet(folder);
    const fieldedAt = new Set<string>();
    for (const { document, dueAt } of set.documents) {
      if (dueAt === null) continue;
      if (document.kind === 'FIELD') fieldedAt.add(dueAt);
      else expect([document.kind, dueAt, fieldedAt.has(dueAt)]).toEqual([document.kind, dueAt, false]);
    }
  });

  it.each(setFolders)('%s seats only events its EVENTS document makes, and only teams among its league\'s teams', (folder) => {
    const set = readDocumentSet(folder);
    const events = set.documents.at(0)?.document;
    if (events?.kind !== 'EVENTS') throw new Error('The first document is the EVENTS one');
    const eventIds = new Set(events.events.map((event) => event.externalId));
    const teamIds = new Set((events.leagueParticipants ?? []).map((team) => team.externalId));
    for (const seated of set.seats) {
      expect(eventIds.has(seated.eventExternalId)).toBe(true);
      expect(seated.seats.filter((seat) => !teamIds.has(seat.teamExternalId))).toEqual([]);
    }
  });
});
