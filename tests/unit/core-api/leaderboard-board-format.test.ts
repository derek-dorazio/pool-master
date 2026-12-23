/**
 * #1761 — a stored leaderboard is served as it was stored, so a change to any leaderboard
 * response's shape must bump `LEADERBOARD_BOARD_FORMAT`, or boards stored before the deploy lack
 * the new field and answer 500 (`rules/service-rules.md` §4 *Response Rules*).
 *
 * This guard hashes the shape of the four leaderboard responses in the built contract
 * (the test script builds it from the routes first), leaving out the words (descriptions,
 * titles, examples), and compares it with the hash recorded for the current format.
 *
 * WHEN IT FAILS: bump `LEADERBOARD_BOARD_FORMAT` by one and ADD a row for the new format below
 * with the hash it prints. Never edit an existing row: each row is the shape that format stored.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { readOpenApiText } from '../../support/openapi-document';
import { describe, expect, it } from '@jest/globals';
import { LEADERBOARD_BOARD_FORMAT } from '../../../packages/core-api/src/modules/contests/leaderboard-snapshots';

const SHAPE_HASH_BY_FORMAT: Readonly<Record<number, string>> = {
  1: '904e71cf6f273fa03c7ea11a859a7ade3022ca52f6e4501cbdd3c7ca92e2f754',
  2: 'de64bb3ca1096b7392dc538f6f2a44e4d342498850cbef6a7fe9c686d6bedd38',
  3: '9662735145ab07cfb15d66492d73ec044bdfcbecad079abdde9623103e75e20b',
  4: '73a8c17ffc456c015c622801f9a74adee70ecbdbc7fb068eaa88e59e4a383b7b',
  5: '147a8f52a89a2cafcc8e6562631d477d8bd4f183a582b0c8f67a2bd49f7e3bff',
  // #1853: a participant belongs to one sport league (sportLeagueId and ranking, no sportId).
  6: 'e4195bfd7a7880779571958590df34a806cb9cf92a95c8b3d0d211a2133bf29b',
  // The old Clutch Card leagues removed: a pick carries no composite block.
  7: 'f2763f53932748563e612cd03bf7c36a7a7253c809fe7f74758b143a61f47f99',
  // #2040: AUTO_NAME leaves the valuation sources. A narrowing, so a format-7 task still serves a
  // format-8 board; participants keep their deprecated, always-empty externalIds.
  8: '4da23d0c552682230276679f528469edafebffb7a52380e4adaa408d7c9227b2',
  // League model 3 (#2000): SportEventMatchDto renamed SportEventRoundMatchDto; the fields are the same.
  9: '39e1f479550d5d8165a2637da525300e23b9c80b0b46195c5e4e89888d417fd7',
  // #2001: every event's participant type and scoring family are its sport league's, never null.
  10: '58120758bdb8bdd2699cf553d78dd39c972dbcbc73e8a49f3bb546d7bee4d5fc',
  // #2143: the sport code AMERICAN_FOOTBALL is FOOTBALL.
  11: '6df4bde63c84186efd1fd31bb5ef8f38beb5c6dcbaabe1cb1e0cb672163bc807',
  // #2184: a field row carries one status (ACTIVE, WITHDRAWN, ELIMINATED, DISQUALIFIED) in place of isActive and inactiveReason.
  12: 'f766fdcc93bc2d4505daefa55d5bed66231488e3dd0a086ed4f08b250849c8bf',
  // #2184: a field row no longer marks a play-in place (isPlayInPlace); the play-in is the event's first round.
  13: 'f071800314db17b475d3408f539cad17a261969e56214a8695831c5cff1f3326',
  // #2016: a survivor pick's game names the picked team's side number and where it played (homeAway) in place of side and isNeutralSite.
  14: '041fc703ac77df1be21a5b77c82941a903def1b8873028268b34b3d6bde2bf7c',
  // #2008: a runner's race result carries no rider (riderName removed).
  15: '6df34293138ea11a33fa7de84b80b1931a7bea35b1a39ce023b3af129cc0cb5e',
  // #2008: a golf contest's unplayed-round score (unplayedRoundToPar) and the field's current round (currentRound) on the response.
  16: '15e1a63073ea692898ecd4b9dddba7beb303fd17b120b575f54bb1dd0a502ff9',
  17: '578c8c801dffca805e3aab7759d57f97db817c785cf72d42dd1a6afdbbd7dfc5',
  // #2025: a participant carries a team's abbreviation in place of role and teamAffiliation; a player's team and position are their roster row's.
  18: 'f79911bcbdb67b8527ae175cdbe3919a4fe904e44d9cbcb3ca00dc7a30f14048',
  // #2013: a week's event status no longer takes POSTPONED, so a stored board carrying it is rebuilt.
  19: '11a6c0a22e4a9e0b6cd7c4fc6bbe48c41fb427aa83f85491b37498b6987901b8',
  // #2016: a pick'em board's missed and current-week picks always name a team (no tie picks).
  20: 'c84d49bc8ce69808f29f07e8b6654166b1666b9fdd82b2a66e8bc5468451a872',
  21: '0cfd54d998428d1bbd8fb919423861432b217d8db203176f85fc76235b73a6cf',
  // #2016: a survivor week and an entry's week are a covered slot, with no round number or count.
  22: '2398db5c201120b66fd0a4ca53671000e14341418587f9abe93b55212538e788',
  // #2028: a field row's price source takes AUTO_RATING, a price ordered by player rating.
  23: '93c15cde9c8792883abecb80f5b79c617ef5ffd304df4b92c19ae6e7d184037d',
  // #2362: a participant carries no photo (photoUrl and photoLastUpdated removed).
  24: 'e5b793e666e434fa41b1bb8b8e6faf1d0803ab26d69f7f1625ab92899b7f3c20',
  // 18.A0: a pick'em or survivor week is its covered slot; its slot id is always given and names the board's current week.
  25: 'a890a99017bbbf27eb724f663a7f98378f1c49ecc83ff0f3322a73fc16043dd2',
  // #2018: golf's scoring definition GOLF_RELATIVE_TO_PAR_TOTAL is STROKES_TO_PAR_TOTAL.
  26: 'ebd00eb8916953e1d9138f8efe92e60f8b7faf33fc79d5048e4f8b72b5ddec95',
  // #2020: a contest board names its layout (boardLayout, FIELD or MATCHUPS), read from its scoring family.
  27: '26f90a73d786de087a2455ac8616d4d18b14b2eb8201afa592957312730b22c3',
  // #2022 (20b part 3b): each board row, and each pick'em week, says whether its place is shared (tied).
  28: 'b91066d3c551c0de6f86ead2795c687936053d0010a32aef2e3bdeeed9802b6c',
  // #2030 (26.2b): a roster pick carries a composite total's points and Games counted.
  29: '884a2a2f486a80d3f6fd46752112ff6dd54dcae934854f6f9dca9e7d05c37630',
  // #2030 (26.2b2): a composite pick carries the player's stat line, each weighted stat with its points.
  30: '52d305486dfec0462d1b748ab4be56e6e8a493495194b0be238d8af2b3eb2fdb',
  31: 'be4a78af8150938cb705c961a251614706437bdb3171d65961b26c7e88f8c374',
  32: 'd53332adefe626f33857fbfbff18e12110c04583c79fc589a9db9cba18a32798',
  33: '8131547bf10fde0a4b5e02ca9e1ef291f4d2d7b3a0ef1f6dd3b146ce78766931',
  // #2632: a contest board says when it stands level before any score.
  34: 'd4afabec8f68cf2d4774ae588cff53e30bdfe02a496a8be81b7d3765682bf837',
  // #2634: the survivor board names the slot an entry went out in, not a week number.
  35: '93a41cc647a12b60459a6382b4314b87d1fea17c365c98f9c4da9adc08976c7a',
  // #2695: the survivor board names its current week and whether it is live, and each week whether it is decided.
  36: '8e2a4e7cfc7f2903bca2dc5af4041dab0b99b511b431ccc894180e21a579c940',
  // #3140: a knockout pick carries its games, the round it went out in and its next game, so the web never scans the bracket.
  37: 'b4104126d741153b596f6c28fb8529513fb7fcaf4f0dd98e46a7db95c0096dd1',
  // #3140: a contest board names the round columns it shows (roundNumbers), in round order.
  38: 'ced32e7f5aef57c0a3117eb66c0ceda8936c03d585c8ac24193e9dcdae7bb7cd',
  // #3137: ten fields no client reads become optional (still written), so #3212 can remove them once this deploys.
  39: 'e5805ad1929eb8a5c6a7df1de7c2a969a576578e5e69380c940bc6ce0fae44bd',
  // #3162: the survivor board carries the contest's rules (its lives and team reuse).
  40: '41af6fba19e40aa2b29c8e42273ff73cc73d20d37ce8b6a4f2b74c6755a6bf8c',
  // #3140: the pick'em board sends its current week's games (currentWeekGames), with teams and results.
  41: 'bd656d1395afaf65270de2aa8871b4bd36f916eba41adf24ba3a514aca44c972',
  42: '2e0468babbfb962cc1dcbe5261509e8abfeb57013656106f1424d9a01edf345a',
  43: 'ccef20d9cfa34661c699aa08f02ba2107bec5e662252c93a5fbdec5bd684db1c',
  // #3708: a field row says whether it is still in the field (inField).
  44: 'f4d18c9d429cde7df6417be1ed861b13e61a695c70caa0d29769f62b22159227',
};

const LEADERBOARD_RESPONSES = ['ContestLeaderboardResponse', 'BracketLeaderboardResponse', 'PickEmLeaderboardResponse', 'SurvivorLeaderboardResponse'];

/** Keys that word a schema rather than shape it: changing one changes nothing a stored board holds. */
const WORDING_KEYS = new Set(['description', 'title', 'example', 'examples']);

/**
 * The schema with its wording dropped and its keys sorted, so only a change of shape changes it.
 * The names under `properties` are fields, kept whatever they are called: a field named `title` is shape.
 */
function shapeOf(schema: unknown, isPropertyMap = false): unknown {
  if (Array.isArray(schema)) return schema.map((item) => shapeOf(item));
  if (schema === null || typeof schema !== 'object') return schema;
  return Object.fromEntries(Object.entries(schema)
    .filter(([key]) => isPropertyMap || !WORDING_KEYS.has(key))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => [key, isPropertyMap ? shapeOf(value) : shapeOf(value, key === 'properties')]));
}

describe('LEADERBOARD_BOARD_FORMAT', () => {
  it('names the shape of the four leaderboard responses in the contract, so changing one without bumping the format fails here', () => {
    // Parsed as raw JSON: the hash covers every key a schema has, so none may be dropped.
    const openapi = z.object({ components: z.object({ schemas: z.record(z.string(), z.unknown()) }) }).parse(JSON.parse(readOpenApiText()));
    const shapes = LEADERBOARD_RESPONSES.map((name) => {
      const schema = openapi.components.schemas[name];
      if (schema === undefined) throw new Error(`The contract has no ${name}`);
      return [name, shapeOf(schema)];
    });
    const hash = createHash('sha256').update(JSON.stringify(shapes)).digest('hex');

    expect({ format: LEADERBOARD_BOARD_FORMAT, hash }).toEqual({ format: LEADERBOARD_BOARD_FORMAT, hash: SHAPE_HASH_BY_FORMAT[LEADERBOARD_BOARD_FORMAT] });
  });
});
