# PoolMaster

Fantasy sports pool management platform. Create leagues, configure contests across any sport,
enter them with a squad, make picks, and compete on live leaderboards.

Sport-agnostic by design: sports are configured through the domain model rather than
hard-coded sport logic. What is actually supported today is what the `Sport` enum and the
contest-format validity matrices in code say.

## Getting started

Prerequisites: Node.js (the version in `package.json` `engines`) and Docker, which
`dev:start` needs running before it starts.

```bash
npm install
npm run dev:start
```

`npm run dev:start` is the whole setup path. It starts the Docker services, applies
migrations (which also seed the reference data), starts both dev servers, and prints every
local URL it started. Copy `.env.example` to `.env` first if you need non-default settings.

`npm install` also installs a pre-commit hook that lints the files you stage; see
`docs/CI-AND-QUALITY-GATES.md` *Pre-commit hook*.

`npm install` also builds the contract output: the OpenAPI spec and the SDK under
`packages/contract/generated/`, which are built from the API's routes and are not in git. Every
root build, typecheck, lint and test script rebuilds it first when a route, DTO or the schema
changed (a cached step, under a second when nothing did). Your editor reads the last build, so
after a pull that changed a route, run `npm run api:refresh` (or any of those scripts) to bring
its types up to date. See `docs/CI-AND-QUALITY-GATES.md` *Detail: the contract output*.

This README deliberately does not restate commands, the stack, or the directory layout:
`package.json` scripts are the command reference, the manifests are the stack, and the
filesystem is the layout. A copy of any of those in prose drifts, and the drifted copy is
the one people read.

## Where things are documented

| You want | Read |
|---|---|
| How to work in this repo — agents and humans alike | [`AGENTS.md`](AGENTS.md), which routes to the right file in [`rules/`](rules/) by task |
| Architecture, layers, and what each is forbidden to hold | [`rules/architecture-rules.md`](rules/architecture-rules.md) |
| The gates to run before a push | [`rules/workflow-rules.md`](rules/workflow-rules.md) §3 *Required Local Validation Before Push* |
| What the model means: one table or column, and concepts and product choices that span tables | the `///` comments in [`schema.prisma`](packages/core-api/prisma/schema.prisma), and [`rules/domain-model-concepts.md`](rules/domain-model-concepts.md) |
| Why an architecture choice was made | [`docs/adr/`](docs/adr/) |
| What each domain object permits, and to whom | [`docs/DOMAIN-OPERATIONS.md`](docs/DOMAIN-OPERATIONS.md) |
| CI jobs, branch protection, and gate failures | [`docs/CI-AND-QUALITY-GATES.md`](docs/CI-AND-QUALITY-GATES.md) |
| Querying an environment's database from a laptop (tunnel, psql aliases, read-only user) | [`docs/DATABASE-ACCESS.md`](docs/DATABASE-ACCESS.md) |
| Runtime logs and how to query them | [`docs/LOGGING-OPERATIONS.md`](docs/LOGGING-OPERATIONS.md) |
| Email providers by environment | [`docs/EMAIL-DELIVERY.md`](docs/EMAIL-DELIVERY.md) |
| Background jobs: work a request hands off, how it runs, retries and is cleaned up | [`docs/BACKGROUND-JOBS.md`](docs/BACKGROUND-JOBS.md) |
| Setting up an event by hand and running it through its lifecycle (a golf tournament on a simulated live round, a knockout bracket, cancelling an event) | [`docs/EVENT-SETUP-PROCEDURES.md`](docs/EVENT-SETUP-PROCEDURES.md) |
| Setting up a race's odds, tiers and contests, and entering its result | [`docs/RACE-SETUP-PROCEDURES.md`](docs/RACE-SETUP-PROCEDURES.md) |
| Loading the committed test data sets for trying contests | [`docs/PROVIDER-DOCUMENT-LOADING.md`](docs/PROVIDER-DOCUMENT-LOADING.md) *Loading the committed sets* |
| Where each sport's real schedules and fields come from | [`docs/SPORT-DATA-SOURCES.md`](docs/SPORT-DATA-SOURCES.md) |
| Which contest templates to offer a new sport or sport league, and why (recommendations, not rules) | [`docs/CONTEST-TEMPLATE-GUIDELINES.md`](docs/CONTEST-TEMPLATE-GUIDELINES.md) |
| What the market calls each contest type, where it is popular and who offers it (research for marketing) | [`docs/CONTEST-MARKET-NAMES.md`](docs/CONTEST-MARKET-NAMES.md) |
| How a provider sync works end to end: which leagues sync, the events, field and scores syncs, triggers and each league's reader | [`docs/LIVE-SPORTS-DATA-SYNC.md`](docs/LIVE-SPORTS-DATA-SYNC.md) |
| The backend modules | [`packages/README.md`](packages/README.md) |
| The web app | [`clients/poolmaster/README.md`](clients/poolmaster/README.md) |
| Deploying, and Terraform state hygiene | [`infrastructure/terraform/README.md`](infrastructure/terraform/README.md). The promotion model: QA deploys when someone runs CI by hand on `main` (pushes to `main` test but do not deploy); staging and prod are a manual `workflow_dispatch` of `deploy.yml` promoting an immutable QA image tag |
| The live API | `/apidoc` on any running backend |

## License

Private. All rights reserved.
