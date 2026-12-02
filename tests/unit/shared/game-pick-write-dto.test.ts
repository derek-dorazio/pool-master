/**
 * A game pick as it is saved (10h.2f.2): a team, or in a bracket a play-in-fed seat, exactly one,
 * and each game picked at most once per request.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { SaveGamePicksRequestSchema } from '@poolmaster/shared/dto';

const game = randomUUID();
const parse = (picks: object[]) => SaveGamePicksRequestSchema.safeParse({ picks }).success;

describe('SaveGamePicksRequestSchema', () => {
  it('takes a pick naming a team, and one naming a fed seat', () => {
    expect(parse([{ sportEventRoundMatchId: game, sportEventParticipantId: randomUUID() }])).toBe(true);
    expect(parse([{ sportEventRoundMatchId: game, sportEventParticipantId: null, fedSeasonSeatId: randomUUID() }])).toBe(true);
  });

  it('refuses a pick naming both a team and a seat, or neither', () => {
    expect(parse([{ sportEventRoundMatchId: game, sportEventParticipantId: randomUUID(), fedSeasonSeatId: randomUUID() }])).toBe(false);
    expect(parse([{ sportEventRoundMatchId: game }])).toBe(false);
  });

  it('refuses one game picked twice in a request', () => {
    const pick = { sportEventRoundMatchId: game, sportEventParticipantId: randomUUID() };
    expect(parse([pick, pick])).toBe(false);
  });
});
