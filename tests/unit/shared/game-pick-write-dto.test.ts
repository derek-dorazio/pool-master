/**
 * A game pick as it is saved (10h.2f.2, #3847): its holder, a team or in a bracket a play-in-fed
 * seat, which the type makes exactly one, and each game picked at most once per request.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { SaveGamePicksRequestSchema } from '@poolmaster/shared/dto';

const game = randomUUID();
const parse = (picks: object[]) => SaveGamePicksRequestSchema.safeParse({ picks }).success;

describe('SaveGamePicksRequestSchema', () => {
  it('takes a pick naming a team, and one naming a fed seat', () => {
    expect(parse([{ sportEventRoundMatchId: game, holder: { kind: 'TEAM', sportEventParticipantId: randomUUID() } }])).toBe(true);
    expect(parse([{ sportEventRoundMatchId: game, holder: { kind: 'FED_SEAT', seasonSeatId: randomUUID() } }])).toBe(true);
  });

  it('refuses a pick with no holder, a holder of one kind naming the other kind\'s id, and the two old fields', () => {
    expect(parse([{ sportEventRoundMatchId: game }])).toBe(false);
    expect(parse([{ sportEventRoundMatchId: game, holder: { kind: 'TEAM', seasonSeatId: randomUUID() } }])).toBe(false);
    expect(parse([{ sportEventRoundMatchId: game, holder: { kind: 'FED_SEAT', sportEventParticipantId: randomUUID() } }])).toBe(false);
    expect(parse([{ sportEventRoundMatchId: game, sportEventParticipantId: randomUUID() }])).toBe(false);
  });

  it('refuses one game picked twice in a request', () => {
    const pick = { sportEventRoundMatchId: game, holder: { kind: 'TEAM', sportEventParticipantId: randomUUID() } };
    expect(parse([pick, pick])).toBe(false);
  });
});
