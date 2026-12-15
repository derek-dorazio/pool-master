# ADR 0016: Fed Values And Admin Overrides Share One Writer And One Decision

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

A provider feed and a root admin can both write the same facts: a kickoff, a score, a name, a
field row's status, a tier. The provider is not licensed in full and may not be the long-term
one, so feeds and admin corrections have to co-exist, with as little manual work as possible.

The code answered this one field at a time, and by December 2026 it held seven different
mechanisms: the sync silently overwriting an admin's edit; `??` fall-through between a fed and
an entered value; result routes that refuse a real event; an admin's value held behind a waived
finding keyed by the provider's id; first write stands; source columns that freeze a whole
event; and a per-event switch. Each new ticket asked the owner the same question again. Leagues
with no licensed feed had a second problem of the same shape: every way of loading them (paste
routes, a test data loader with its own compare engine, an earlier mock provider service) was
its own path around the sync.

## Decision

1. **One writer per fed fact, with a required source.** The sync and the admin route call the
   same writer. Its command carries a typed source (feed, admin or system), so a write that
   does not say where it came from does not compile.
2. **One model row, `AdminOverride`**, records an admin's fill or correction of one fact on one
   of our rows, with a status owned by one adapter and a transition table. It holds no copy of
   the fact's value. It is one table with a typed key per kind of subject, held correct by
   database CHECKs and a partial unique index.
3. **One pure decision function** answers what an automatic write may do given the fact's
   policy, the standing override, the stored value and the incoming value. Policies live in one
   exhaustive table per fact beside it, in the API package, where the web cannot import them.
   Each fact's entry also holds the codec and the one equality used for every comparison.
4. **A sync is never blocked.** A held correction and a replaced fill are reported as change
   rows and warnings on the existing sync run and finding tables. No new audit store.
5. **A league with no licensed feed is loaded through the push provider**: an ordinary adapter
   behind `SportDataProvider` whose reads return documents loaded through one route of the API.
   The document's shape is the API contract, defined once and shared with the adapter. The same
   jobs, writers, findings and events run. Provider selection is a model row.

The behaviour rule is `rules/domain-model-conventions-rules.md` §17 *A fed value and an admin's
override*; the provider rule is `rules/architecture-rules.md` §2 *Provider and Adapter Registry
Discipline*. This record covers only how it is built.

## Consequences

- The question "may an admin override this, and what does the sync do?" has one answer, read
  from the policy table.
- An override survives a provider switch, because it is keyed to our row and not to a provider
  id.
- Each of the seven mechanisms is deleted by the slice that moves its facts onto the writer
  (`rules/architecture-principles.md` §5 *In transition*, row G). Until then both exist, and no
  new one may be added.
- Every writer of an enterable fact reads the standing overrides of its batch once. That is one
  more query per batch on the sync path.
- An override stores three values, each in the fact's stored form and read only through the
  fact's codec: the feed value held against a standing correction (`heldFeedValue`, written by
  the fact's owner in the sync's transaction, the first time the feed sends it), the feed value
  a kept override was ruled on (`keptAgainstFeedValue`, copied from the held one by Keep mine),
  and what a closed override held when the column no longer holds it (`closedValue`). An open
  override never carries its own value.
- The two override finding kinds carry their override as their own subject and offer only the
  override's actions; a feed-fit finding on the same fact (`PERIOD_SCORES_DISAGREE`) keeps its
  own meaning and is raised whether or not an override stands.
- A new way of loading data is a document for the push provider or a single override. A route
  or loader that writes fed facts any other way is refused in review
  (`rules/architecture-principles.md` §2 principles 15 and 16).

## Alternatives considered

- **Keep deciding per field.** Rejected: it produced the seven mechanisms and a daily question.
- **A source column on every fed column.** Rejected: hundreds of columns, no history, and no
  place for the note or the decision to keep a value over the feed.
- **Hold an admin's value behind a waived finding** (what kickoffs and period scores did).
  Rejected: the hold is keyed by the provider's id, so it is lost on a provider switch, and a
  finding's status is not a model of who owns a value.
- **One override table per subject**, as the email subject tables chose. Rejected: the sync
  must read every standing override of a batch in one query, and the CHECKs make a wrong row
  impossible in the single table.
- **A load route that writes the data itself.** Rejected: it is a second loader, the fault of
  the test data loader and the paste routes.
- **A mock or simulated provider.** Rejected in November 2026 and still rejected: the push
  provider takes real data from a person, generates nothing, and the core cannot see it.
