# ADR 0015: Plans Live On The Epic Issue, Not In The Repo

- **Status:** Accepted
- **Date:** 2026-12-09
- **Supersedes:** ADR-0002 (plans are narrative and deleted when the epic closes); the narrative-only part stands

## Context

ADR-0002 kept plans as narrative files in `plans/`, deleted when their epic closed. By December
2026 that had drifted three ways at once:

- `plans/` held 25 files, 11 of them for epics already closed. Nothing enforced the deletion.
- Planning threads had stopped writing to `plans/` and wrote about 100 plan and plan-review files
  to the project's shared files (`designs/`) instead. Agents working in the repo could not see
  those, and they were not on the list of places searched before raising a Model question, which
  is how a settled decision was re-raised as an open one (#2749).
- Code comments cited plan sections as the reason for a behaviour, so a deleted or unseen plan
  left the reason dangling.

## Decision

- A plan is the narrative of an epic and lives **on the epic issue**: its body, or one comment the
  body links to. The sub-issues stay the task list. Agents read it through the GitHub API.
- **No plan files in the repo.** `plans/` is empty, and `rules:check:no-plan-files` fails on any
  file there.
- **Drafts and mockups** are worked out in project files (`designs/`). An approved plan is posted
  on its epic; a mockup the plan relies on is shown in the epic as an image, with its HTML kept as
  the editable original.
- Before an epic closes, a decision that must outlast it moves to its permanent home: the schema's
  `///` comments, a rule, an ADR, or a code comment at the implementation site.

## Consequences

- A plan closes with its epic: there is nothing to delete later and nothing stale in the tree.
- The repo carries only permanent documents, so everything an agent finds there is current.
- The 14 plans of open epics were posted on their epics on 2026-12-09; code comments that cited
  them now name the epic's plan (`the #931 plan §3`).
- Plan text is no longer versioned in git. Issue edits keep their own history on GitHub.

## Alternatives considered

- **Keep `plans/` and enforce deletion with a CI check on closed epics.** Fixes the stale files but
  not the split with `designs/`, and plans in the repo still outlive their usefulness between
  closing and cleanup.
- **Make `designs/` the home.** Already in use, but outside the repo: invisible to repo agents,
  tied to no epic, and its deletes cannot be undone.
