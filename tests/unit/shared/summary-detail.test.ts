/**
 * The Summary and Detail builders (#4085, `packages/shared/dto/summary-detail.ts`): what each
 * refuses at compile time, what each refuses when a module loads, and the descriptions they write.
 * The compile-time cases are checked when the tests are type-checked (`npm run typecheck:tests`);
 * removing a `@ts-expect-error` line makes that check fail.
 */
import { z } from 'zod';
import {
  LIST_ROUTE_DESCRIPTION,
  detailSchema,
  listResponse,
  listResponseRef,
  namedRef,
  oneShapeSchema,
  summarySchema,
} from '../../../packages/shared/dto/summary-detail';

const SUMMARY_DOC = { what: 'A probe', holds: 'its id and its name', leavesOut: 'parts', detail: 'ProbeDetailDto' } as const;
const DETAIL_DOC = { adds: 'its parts', returnedBy: ['getProbe'] } as const;
const LIST_DOC = { purpose: 'The probes of a bench, for the bench page.', detail: 'getProbe', dontUseFor: [] } as const;

const ProbeSummary = summarySchema(
  'ProbeSummaryDto',
  { id: z.string(), name: z.string(), retiredAt: z.string().nullable(), bench: namedRef('The bench it sits on.') },
  {
    closesAt: { kind: 'CHILD_JOIN', from: 'ContestSeasonSlot', why: 'the list is sorted by it', schema: z.string().nullable() },
    partCount: { kind: 'AGGREGATE', from: 'ContestEntry', why: 'the row prints it', decision: '2026-12-28, decisions log', schema: z.number() },
  },
  SUMMARY_DOC,
);
const ProbeDetail = detailSchema('ProbeDetailDto', ProbeSummary, { parts: z.array(z.string()), note: z.string().nullable() }, DETAIL_DOC);
const ProbeList = listResponse('ProbeListResponse', 'probes', ProbeSummary, { ...LIST_DOC, dontUseFor: [{ what: 'the bench itself', use: 'getBench' }] });
const Gauge = oneShapeSchema('GaugeDto', { code: z.string(), name: z.string() }, {}, { what: 'A gauge', holds: 'its code and its name' });
const GaugeList = listResponse('GaugeListResponse', 'gauges', Gauge, { purpose: 'Every gauge, for a menu.', detail: 'ONE_SHAPE', dontUseFor: [] });

describe('summarySchema', () => {
  it('builds a row of its own fields and its declared loaded fields, every one required', () => {
    expect(Object.keys(ProbeSummary.shape).sort()).toEqual(['bench', 'closesAt', 'id', 'name', 'partCount', 'retiredAt']);
    expect(ProbeSummary.safeParse({ id: 'p', name: 'P', retiredAt: null, bench: { id: 'b', name: 'B' }, closesAt: null }).success).toBe(false);
    expect(ProbeSummary.safeParse({ id: 'p', name: 'P', retiredAt: null, bench: { id: 'b', name: 'B' }, closesAt: null, partCount: 2 }).success).toBe(true);
  });

  it('writes a description that names the Detail, what the row leaves out, and each loaded field with its table, reason and decision', () => {
    expect(ProbeSummary.description).toBe(
      'A probe, as a list row: its id and its name. No parts: those are on `ProbeDetailDto`. The row of every list of these.'
      + ' Loads: `closesAt`, a join to its child rows in ContestSeasonSlot: the list is sorted by it;'
      + ' `partCount`, worked out from ContestEntry: the row prints it (approved 2026-12-28, decisions log).',
    );
  });

  it('refuses at compile time an array, an optional field and a nested object among a row\'s own fields', () => {
    const refused = () => {
      // @ts-expect-error An array is not a row's own field: declare it in loadedFromElsewhere or leave it to the Detail.
      summarySchema('ArraySummaryDto', { id: z.string(), parts: z.array(z.string()) }, {}, SUMMARY_DOC);
      // @ts-expect-error An optional field: a row always holds each field.
      summarySchema('OptionalSummaryDto', { id: z.string(), note: z.string().optional() }, {}, SUMMARY_DOC);
      // @ts-expect-error A nested object that is not a namedRef.
      summarySchema('NestedSummaryDto', { id: z.string(), bench: z.object({ id: z.string(), size: z.number() }) }, {}, SUMMARY_DOC);
    };
    expect(refused).toBeInstanceOf(Function);
  });

  it('refuses at compile time a loaded field with no decision, with a table that is not a model, or that is optional', () => {
    const refused = () => {
      // @ts-expect-error An aggregate needs the decision that approved it.
      summarySchema('UndecidedSummaryDto', { id: z.string() }, { count: { kind: 'AGGREGATE', from: 'ContestEntry', why: 'shown', schema: z.number() } }, SUMMARY_DOC);
      // @ts-expect-error `from` is a model's name.
      summarySchema('NowhereSummaryDto', { id: z.string() }, { count: { kind: 'CHILD_JOIN', from: 'NotAModel', why: 'shown', schema: z.number() } }, SUMMARY_DOC);
      // @ts-expect-error A loaded field is always present too.
      summarySchema('MaybeSummaryDto', { id: z.string() }, { count: { kind: 'CHILD_JOIN', from: 'ContestEntry', why: 'shown', schema: z.number().optional() } }, SUMMARY_DOC);
    };
    expect(refused).toBeInstanceOf(Function);
  });

  it('takes a nullable named reference as a row\'s own field, since a 1:1 name may be absent', () => {
    const Cup = summarySchema('CupProbeSummaryDto', { id: z.string(), champion: namedRef('The team that won it.').nullable() }, {}, SUMMARY_DOC);
    expect(Cup.safeParse({ id: 'c', champion: null }).success).toBe(true);
    expect(Cup.safeParse({ id: 'c', champion: { id: 't', name: 'T' } }).success).toBe(true);
    expect(Cup.safeParse({ id: 'c' }).success).toBe(false);
  });

  it('refuses at compile time a name that does not end in SummaryDto', () => {
    const refused = () => {
      // @ts-expect-error A Summary is named FooSummaryDto.
      summarySchema('ProbeRowDto', { id: z.string() }, {}, SUMMARY_DOC);
    };
    expect(refused).toBeInstanceOf(Function);
  });

  it('throws when a field is both the row\'s own and declared as loaded, and when a declaration gives a blank reason or decision', () => {
    expect(() => summarySchema('TwiceSummaryDto', { id: z.string(), count: z.number() }, { count: { kind: 'CHILD_JOIN', from: 'ContestEntry', why: 'shown', schema: z.number() } }, SUMMARY_DOC))
      .toThrow('TwiceSummaryDto: "count" is both one of the row\'s own fields and declared as loaded from elsewhere.');
    expect(() => summarySchema('BlankWhySummaryDto', { id: z.string() }, { count: { kind: 'CHILD_JOIN', from: 'ContestEntry', why: ' ', schema: z.number() } }, SUMMARY_DOC))
      .toThrow('BlankWhySummaryDto: a field loaded from ContestEntry gives no reason or no decision.');
    expect(() => summarySchema('BlankDecisionSummaryDto', { id: z.string() }, { count: { kind: 'BRANCH', from: 'ContestEntry', why: 'shown', decision: '', schema: z.number() } }, SUMMARY_DOC))
      .toThrow('BlankDecisionSummaryDto: a field loaded from ContestEntry gives no reason or no decision.');
  });
});

describe('detailSchema', () => {
  it('holds every field of its Summary and its extension, so a Detail parses as its Summary', () => {
    expect(Object.keys(ProbeDetail.shape).sort()).toEqual(['bench', 'closesAt', 'id', 'name', 'note', 'partCount', 'parts', 'retiredAt']);
    const detail = { id: 'p', name: 'P', retiredAt: null, bench: { id: 'b', name: 'B' }, closesAt: null, partCount: 1, parts: ['x'], note: null };
    expect(ProbeDetail.safeParse(detail).success).toBe(true);
    expect(ProbeSummary.safeParse(detail).success).toBe(true);
  });

  it('writes a description that names its Summary, what it adds, the operations that return it, and that a list does not', () => {
    expect(ProbeDetail.description).toBe(
      'A probe, whole: every field of `ProbeSummaryDto`, and its parts. Returned by `getProbe`. Don\'t use for: a list page. A list returns `ProbeSummaryDto` rows.',
    );
  });

  it('throws when its extension names a field its Summary already holds, so a Detail cannot replace one', () => {
    // @ts-expect-error A field of the Summary is refused in the extension by type too.
    expect(() => detailSchema('ReplacingDetailDto', ProbeSummary, { name: z.number(), parts: z.array(z.string()) }, DETAIL_DOC))
      .toThrow('ReplacingDetailDto: "name" is already a field of ProbeSummaryDto. A Detail adds to its Summary and replaces nothing.');
  });

  it('refuses at compile time an optional field, a base no summarySchema made, and a name that does not end in DetailDto', () => {
    const refused = () => {
      // @ts-expect-error A Detail's field is nullable or empty, never optional.
      detailSchema('MaybeDetailDto', ProbeSummary, { note: z.string().optional() }, DETAIL_DOC);
      // @ts-expect-error A Detail extends a Summary, not a plain object.
      detailSchema('PlainDetailDto', z.object({ id: z.string() }), { note: z.string() }, DETAIL_DOC);
      // @ts-expect-error Nor a one-shape row: an entity with one shape has no Detail.
      detailSchema('GaugeDetailDto', Gauge, { note: z.string() }, DETAIL_DOC);
      // @ts-expect-error A Detail is named FooDetailDto.
      detailSchema('ProbeWholeDto', ProbeSummary, { note: z.string() }, DETAIL_DOC);
    };
    expect(refused).toBeInstanceOf(Function);
  });
});

describe('oneShapeSchema', () => {
  it('writes a description that says the entity has one shape, and refuses at compile time what a Summary refuses and a Summary\'s or a Detail\'s name', () => {
    expect(Gauge.description).toBe('A gauge: its code and its name. It has one shape, as a list row and by id.');
    const refused = () => {
      // @ts-expect-error An array is refused here as on a Summary.
      oneShapeSchema('DialDto', { code: z.string(), marks: z.array(z.number()) }, {}, { what: 'A dial', holds: 'its code' });
      // @ts-expect-error A one-shape entity is not named as a Summary.
      oneShapeSchema('DialSummaryDto', { code: z.string() }, {}, { what: 'A dial', holds: 'its code' });
      // @ts-expect-error Nor as a Detail.
      oneShapeSchema('DialDetailDto', { code: z.string() }, {}, { what: 'A dial', holds: 'its code' });
    };
    expect(refused).toBeInstanceOf(Function);
  });
});

describe('listResponse', () => {
  it('builds an envelope of the one list under its key and nothing else', () => {
    expect(Object.keys(ProbeList.shape)).toEqual(['probes']);
    expect(ProbeList.safeParse({ probes: [] }).success).toBe(true);
  });

  it('writes the route\'s Purpose, Returns, Detail, Don\'t use for and Loads lines, the row\'s detail first among the neighbours', () => {
    expect(listResponseRef(ProbeList)).toEqual({
      $ref: 'ProbeListResponse#',
      [LIST_ROUTE_DESCRIPTION]:
        'Purpose: The probes of a bench, for the bench page. Returns: `ProbeSummaryDto` rows: its id and its name. No parts. Detail: `getProbe`.'
        + ' Don\'t use for: one row\'s parts (use `getProbe`); the bench itself (use `getBench`).'
        + ' Loads: `closesAt`, a join to its child rows in ContestSeasonSlot: the list is sorted by it;'
        + ' `partCount`, worked out from ContestEntry: the row prints it (approved 2026-12-28, decisions log).',
    });
  });

  it('writes for an entity with one shape that it has no detail, and no Don\'t use for line when it has no neighbour', () => {
    expect(listResponseRef(GaugeList)[LIST_ROUTE_DESCRIPTION]).toBe(
      'Purpose: Every gauge, for a menu. Returns: `GaugeDto` rows: its code and its name. Detail: none: a gauge has one shape.',
    );
  });

  it('carries beside its one list the plain values it declares, each required, and says in the route\'s description where each comes from', () => {
    const Counted = listResponse('CountedProbeListResponse', 'probes', ProbeSummary, LIST_DOC, {
      fromRows: { benchCount: { why: 'two probes of one bench count once', schema: z.number() } },
      loadedFromElsewhere: { roomSize: { kind: 'AGGREGATE', from: 'Squad', why: 'the page prints it', decision: '2026-12-28, decisions log', schema: z.number().nullable() } },
    });

    expect(Object.keys(Counted.shape)).toEqual(['probes', 'benchCount', 'roomSize']);
    expect(Counted.safeParse({ probes: [], benchCount: 0, roomSize: null }).success).toBe(true);
    expect(Counted.safeParse({ probes: [] }).success).toBe(false);
    expect(Counted.description).toBe('The answer of a list route: `ProbeSummaryDto` rows and beside them `benchCount` and `roomSize`.');
    const description = listResponseRef(Counted)[LIST_ROUTE_DESCRIPTION];
    expect(description).toContain('Detail: `getProbe`. Beside the rows, worked out from them: `benchCount` (two probes of one bench count once). Don\'t use for:');
    expect(description).toContain('; `roomSize`, worked out from Squad: the page prints it (approved 2026-12-28, decisions log).');
    expect(ProbeList.description).toBe('The answer of a list route: `ProbeSummaryDto` rows and nothing else.');
  });

  it('writes one member for every list whose views are different reads, required, and says in the route\'s description that it is asked only when the view is empty', () => {
    const Viewed = listResponse('ViewedProbeListResponse', 'probes', ProbeSummary, LIST_DOC, { noneInAnyView: { from: 'Squad', of: 'the bench\'s probes' } });

    expect(Object.keys(Viewed.shape)).toEqual(['probes', 'noneInAnyView']);
    expect(Viewed.safeParse({ probes: [], noneInAnyView: true }).success).toBe(true);
    expect(Viewed.safeParse({ probes: [] }).success).toBe(false);
    expect(listResponseRef(Viewed)[LIST_ROUTE_DESCRIPTION]).toContain(
      ' `noneInAnyView` says whether there are none of the bench\'s probes in any view: one exists read of Squad, made only when this view has no rows.',
    );
  });

  it('gives one list both a value worked out from its rows and whether any view holds one, and says both in the route\'s description', () => {
    const Both = listResponse('BothProbeListResponse', 'probes', ProbeSummary, LIST_DOC, {
      fromRows: { soonest: { why: 'the page waits for it', schema: z.string().nullable() } },
      loadedFromElsewhere: {},
      noneInAnyView: { from: 'Squad', of: 'the bench\'s probes' },
    });

    expect(Both.parse({ probes: [], soonest: null, noneInAnyView: true })).toEqual({ probes: [], soonest: null, noneInAnyView: true });
    expect(listResponseRef(Both)[LIST_ROUTE_DESCRIPTION]).toContain('soonest');
    expect(listResponseRef(Both)[LIST_ROUTE_DESCRIPTION]).toContain('`noneInAnyView` says whether');
  });

  it('says in both descriptions that noneInAnyView counts rows some viewers are not shown, for a list that has them', () => {
    const Viewed = listResponse('UnseenProbeListResponse', 'probes', ProbeSummary, LIST_DOC, { noneInAnyView: { from: 'Squad', of: 'the bench\'s probes', countsUnseen: 'a hidden probe' } });
    const warning = 'It counts a hidden probe for every viewer, also one whose list leaves it out, so never use it to tell such a viewer that there is nothing here yet.';

    expect(listResponseRef(Viewed)[LIST_ROUTE_DESCRIPTION]).toContain(warning);
    expect(Viewed.shape.noneInAnyView.description).toContain(warning);
  });

  it('throws when a list declares its own noneInAnyView among the values it words itself', () => {
    expect(() => listResponse('OwnViewListResponse', 'probes', ProbeSummary, LIST_DOC, { fromRows: { noneInAnyView: { why: 'shown', schema: z.boolean() } }, loadedFromElsewhere: {} }))
      .toThrow('OwnViewListResponse: "noneInAnyView" is a member of its own, never one of fromRows or loadedFromElsewhere.');
  });

  it('refuses at compile time a second list, an object or an optional value beside its list, a value from the rows with no reason and a loaded aggregate with no decision', () => {
    const refused = () => {
      // @ts-expect-error A list answer has one list: an array beside it is a second one.
      listResponse('TwoListResponse', 'probes', ProbeSummary, LIST_DOC, { fromRows: { benches: { why: 'shown', schema: z.array(z.string()) } }, loadedFromElsewhere: {} });
      // @ts-expect-error Nor an object.
      listResponse('ObjectListResponse', 'probes', ProbeSummary, LIST_DOC, { fromRows: {}, loadedFromElsewhere: { bench: { kind: 'CHILD_JOIN', from: 'Squad', why: 'shown', schema: z.object({ id: z.string() }) } } });
      // @ts-expect-error A value beside the list is always present: nullable, never optional.
      listResponse('MaybeListResponse', 'probes', ProbeSummary, LIST_DOC, { fromRows: { size: { why: 'shown', schema: z.number().optional() } }, loadedFromElsewhere: {} });
      // @ts-expect-error A value from the rows says what it means that counting the rows does not.
      listResponse('SilentListResponse', 'probes', ProbeSummary, LIST_DOC, { fromRows: { size: { schema: z.number() } }, loadedFromElsewhere: {} });
      // @ts-expect-error A count read from another table needs the decision that approved it.
      listResponse('UndecidedListResponse', 'probes', ProbeSummary, LIST_DOC, { fromRows: {}, loadedFromElsewhere: { size: { kind: 'AGGREGATE', from: 'Squad', why: 'shown', schema: z.number() } } });
    };
    expect(refused).toBeInstanceOf(Function);
  });

  it('throws when a value beside the list gives a blank reason or decision, or takes the list\'s key or another value\'s', () => {
    const size = { why: 'shown', schema: z.number() } as const;
    const loadedSize = { kind: 'AGGREGATE', from: 'Squad', why: 'shown', decision: 'decided', schema: z.number() } as const;
    expect(() => listResponse('BlankWhyListResponse', 'probes', ProbeSummary, LIST_DOC, { fromRows: { size: { ...size, why: ' ' } }, loadedFromElsewhere: {} }))
      .toThrow('BlankWhyListResponse: "size" is worked out from the rows and gives no reason.');
    expect(() => listResponse('BlankDecisionListResponse', 'probes', ProbeSummary, LIST_DOC, { fromRows: {}, loadedFromElsewhere: { size: { ...loadedSize, decision: '' } } }))
      .toThrow('BlankDecisionListResponse: a field loaded from Squad gives no reason or no decision.');
    expect(() => listResponse('SameKeyListResponse', 'probes', ProbeSummary, LIST_DOC, { fromRows: { probes: size }, loadedFromElsewhere: {} }))
      .toThrow('SameKeyListResponse: "probes" is both the list and a value beside it.');
    expect(() => listResponse('TwiceListResponse', 'probes', ProbeSummary, LIST_DOC, { fromRows: { size }, loadedFromElsewhere: { size: loadedSize } }))
      .toThrow('TwiceListResponse: "size" is both');
  });

  it('refuses at compile time a list of Details, a list of plain objects, a name that does not end in ListResponse, and a reference to a hand-built envelope', () => {
    const refused = () => {
      // @ts-expect-error A list returns Summary rows, never Details.
      listResponse('ProbeDetailListResponse', 'probes', ProbeDetail, LIST_DOC);
      // @ts-expect-error Nor rows no builder made.
      listResponse('PlainListResponse', 'rows', z.object({ id: z.string() }), LIST_DOC);
      // @ts-expect-error A list envelope is named FooListResponse.
      listResponse('ProbesAnswer', 'probes', ProbeSummary, LIST_DOC);
      // @ts-expect-error The reference is made only from what listResponse built.
      listResponseRef(z.object({ probes: z.array(ProbeSummary), total: z.number() }));
    };
    expect(refused).toBeInstanceOf(Function);
  });
});
