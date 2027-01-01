# Terraform Workflow

Terraform in this repo is remote-state-only for shared environments.

## Environment State

Initialize Terraform with the environment-specific backend config:

```bash
terraform init -backend-config=envs/qa.backend.hcl
terraform init -backend-config=envs/staging.backend.hcl
terraform init -backend-config=envs/prod.backend.hcl
```

Those backend config files select the S3 state key for each environment. Do not use ad hoc local state files for shared QA, staging, or prod work.

## Local Working Directory Rules

- `infrastructure/terraform/.terraform/` is local working state only.
- `infrastructure/terraform/.terraform/terraform.tfstate` must never be committed.
- `infrastructure/terraform/.terraform.lock.hcl` is the only Terraform artifact here that should remain tracked.

If local Terraform state appears in your worktree, delete the local `.terraform/` directory and re-run `terraform init -backend-config=...` for the environment you actually mean to target.

## Bootstrap Image Tag

Terraform creates the initial ECS task definitions using `core_api_bootstrap_image_tag`.

- Set that tag in the environment tfvars before the first service bootstrap if needed.
- After bootstrap, CI/CD registers release-specific task definition revisions from immutable image tags and digests.
- Do not revert ECS services back to mutable `latest` tags.

## Sports Data Providers

core-api reads each sports data provider from its Provider row (#2039): whether it is on, its base
URL and the requests a minute its plan allows are set on the root admin Providers page, not in
Terraform. Terraform carries only each provider's secrets. There is no mock provider in any
deployed environment; the test suites run their own.

`balldontlie_api_key` is required: a deployed core-api does not start without it. It is stored as
the `poolmaster-<env>-balldontlie-api-key` secret and passed to core-api as `BALLDONTLIE_API_KEY`.
Every apply reuses it (the `apply-terraform` skill, step 3c).

`balldontlie_webhook_secret` (#1498) is the signing secret BALLDONTLIE shows once when the webhook
endpoint is created or its secret rotated. Set, it is stored as the
`poolmaster-<env>-balldontlie-webhook-secret` secret and passed to core-api as
`BALLDONTLIE_WEBHOOK_SECRET`; left empty, the webhook route refuses every delivery with 403. It is
reused on every apply the same way as the API key.
Set, it also creates the `provider-notifications-quiet` log metric filter and alarm (#1499,
`monitoring.tf`): core-api warns when an event in play has heard nothing from the webhook for longer
than its league's normal gap between notifications, and the alarm sends that to the alerts topic.

## The Database Connection String

The `poolmaster-<env>-database-url` secret (#4468) holds the whole connection string, master password
included, and core-api and the migrate task take `DATABASE_URL` from it.

- **A deploy that does not come up** returns to the revision before it by itself (the service's
  circuit breaker). By hand, it is `aws ecs update-service` with that revision.
- **Do not revert the Terraform while the service runs a revision that names the secret.** The revert
  destroys the secret, and the next task to start cannot read it. If a revert is ever needed, deploy
  straight after it.
- **Applying again after a revert stops with "already scheduled for deletion".** Secrets Manager keeps
  a deleted name for 30 days. Run `aws secretsmanager restore-secret` on the name, then
  `terraform import` it into `aws_secretsmanager_secret.database_url`, and plan again.
- **Change the password only once a deploy that reads the secret is healthy**
  (`docs/DATABASE-ACCESS.md`). Revisions from before it carry the old password in plain text, so after
  a change the service cannot go back to them.

## The ALB Admits CloudFront Only

The ALB security group accepts port 80 from CloudFront's origin-facing prefix list
(`com.amazonaws.global.cloudfront.origin-facing`) and nothing else, so the API is reached through
CloudFront. That list covers every CloudFront distribution, other AWS accounts' included; a
distribution cannot forge the `X-Forwarded-For` entry its own edge appends, so the caller address
below stays honest, and a secret origin header checked by the ALB would close the rest (#860).
core-api relies on this: `TRUSTED_PROXY_HOPS = 2` and `TRUSTED_PROXY_NETWORK = var.vpc_cidr` make
it believe the `X-Forwarded-For` entry the ALB adds, so `request.ip`, which the per-address rate
limits key on, is the real caller (#856). Opening the ALB to anything else would let a caller pick
that address. The prefix list counts as about 55 rules against the group's quota of 60, so keep
it to one rule.

## How Terraform's Task Definition Env Reaches the Service

The ECS services ignore task definition changes (`ignore_changes = [task_definition]`), because
CI deploys every image. The deploy builds each new core-api revision from the family's **latest**
revision and overrides only the image, `NODE_ENV`, `LOG_LEVEL` and `POOLMASTER_ENVIRONMENT`. So a
`terraform apply` that changes core-api's env (for example the SES or `TRUSTED_PROXY_*`
variables) registers a newer revision, and the next deploy (CI run by hand on `main`) carries that env
to the running service. Nothing reaches the service until that deploy. A secret is different: the
revision names where it is kept, and each task reads its value as it starts.

## Public API Reads at CloudFront

The webapp distribution keeps the public, anonymous API reads (#1181): one ordered cache behavior
per path in `local.public_api_paths` (event pages, sport leagues, contest templates, plans), ahead
of `/api/*`. Its cache policy (`aws_cloudfront_cache_policy.public_api`) honours core-api's
`Cache-Control` up to an hour and keys on the query string, the Authorization header and the
`poolmaster_access` cookie, so only visitors without a session share a copy. The origin request
policy forwards every cookie and the write headers, so a root admin's writes under the same paths
still reach core-api. The list must equal `PublicReadPath` in
`packages/core-api/src/core/public-cache.ts`; `tests/unit/core-api/public-cache.test.ts` fails
when they differ.

core-api clears those reads after an admin save with `cloudfront:CreateInvalidation`, which
`aws_iam_role_policy.ecs_task_cloudfront_invalidation` grants on this distribution alone, using
the `CLOUDFRONT_DISTRIBUTION_ID` the task definition carries. Like any env change, that variable
reaches the running task on the next deploy after the apply; until then saves invalidate nothing
and the reads can be up to an hour old. The admin distribution keeps nothing.

## Redirect Domains

`redirect_domains` (set per environment in `envs/<env>.tfvars`) lists every domain we own.
`redirects.tf` sends each one's bare name, `www.` and, outside prod, the environment's prefix
(`qa.`) to the environment's site with a 301 that keeps the path and query string. The answer
comes from a CloudFront Function (`cloudfront-functions/domain-redirect.js`), so no origin is
involved, and the target is `app_domain`: when `domain_name` changes, every redirect follows it.

`domain_name` may be on its own environment's list. The host that serves the site never redirects,
so listing it covers the rest: on QA, the bare name and `www.` go to `qa.` until prod exists; on
prod, `www.` goes to the bare name.

Each domain has its own certificate and distribution, because an ACM certificate holds 10 names by
default and one shared certificate would be reissued every time the list changed. Distributions
cost nothing by themselves.

To add a domain: register it in Route 53, which also creates its hosted zone, add it to the list
and apply. A domain registered elsewhere needs a hosted zone here and its registrar's name servers
pointed at it first; without that the certificate never validates and the apply waits until it
times out.

CloudFront refuses one name on two distributions. So a domain that is to move to another
environment leaves this one's list in one apply and joins the other's in the next.
Browsers may keep a redirect for an hour, so allow that long before relying on a new target.

## Moving to Another Domain

An environment changes `domain_name` in two applies with a deploy between, so the site answers
throughout.

1. **Both hosts serve.** Set `domain_name` to the new domain and `previous_domain_name` to the one
   it leaves. Keep the old domain in `redirect_domains` and take the new one off it if it is there:
   its redirect holds the new host, and CloudFront refuses one name on two distributions. Its bare
   name and `www.` don't answer until step 3 lists it again. Before planning, move the old host's
   record to where it stays, or the apply deletes it and creates it again only at the end:

   ```bash
   terraform state mv 'aws_route53_record.app_host[0]' 'aws_route53_record.redirect["<old host> A"]'
   ```

   The plan must not create, replace or destroy that record. Normally it doesn't list it at all.
   Then apply. The certificate covers both, the site answers on both hosts, redirects point at
   the new one, and the old email identity stays, because the running core-api still sends from
   it. The new domain's hosted zone must be the one its registrar's name servers point at, or the
   certificate never validates and the apply times out with the site untouched. The admin host
   (`<environment>-admin.`) has no overlap: its old name goes in this apply.
2. **Deploy.** The running core-api takes its new `APP_BASE_URL` and `SES_FROM_EMAIL` only then.
   Wait for the new SES identity to show DKIM *Successful* first, or its email is refused.
3. **The old host redirects.** Move whatever posts to the old host (the BALLDONTLIE webhook): a
   redirect answers GET and HEAD only. Check that the running task has the new settings, and wait
   an hour after the deploy: an email keeps the sender it was queued with, and one from the old
   domain can't be sent or retried after this apply. Then remove `previous_domain_name`, list the
   new domain in `redirect_domains` and apply. The old host shows errors for the few minutes
   between the site letting go of it and its redirect taking it.

Everyone signs in again on the new host, because a session cookie belongs to one host.

### Backing out

Never just swap the two domain settings: that deletes both hosts' DNS records before it builds the
certificate that has to come first, so neither host answers.

- **The first apply stopped halfway, or something looks wrong after it.** The old host still serves,
  and core-api keeps its old settings until a deploy. Fix the cause and apply again, or stop there
  and hold the deploy.
- **Really going back, before the second apply.** Move the two hosts' records in the state, then
  swap the settings and plan. The plan must not create, replace or destroy either A record.
  Normally it lists neither. After a deploy, going back needs another deploy too.

  ```bash
  terraform state mv 'aws_route53_record.app_host[0]' 'aws_route53_record.redirect["<new host> A"]'
  terraform state mv 'aws_route53_record.redirect["<old host> A"]' 'aws_route53_record.app_host[0]'
  ```

- **Once the second apply has started,** go forward by applying again. The old host's redirect may
  hold its name by then, and CloudFront refuses one name on two distributions.

## Database Connection Pool

`DATABASE_URL` carries `connection_limit` and `pool_timeout`, from the `db_connection_limit`
(default 10) and `db_pool_timeout_seconds` (default 20) variables, set per environment in
`envs/<env>.tfvars`. Without them Prisma sizes its pool from the CPUs the container reports,
which on Fargate is 3 to 5 connections, and a burst of queries stalls every other request.

10 per task fits the smallest instance with room to spare. A `db.t3.micro` allows roughly 80
connections and a `db.t3.small` roughly 180. Prod's two core-api tasks, doubled for the minutes a
deploy runs old and new tasks side by side, take 40; the migrate task, which shares the URL but
uses one or two, and the operator tunnel fit in what is left. Raise the limit only after
checking the instance's `max_connections` against that sum. Past that scale the next step is RDS
Proxy, not bigger pools.

Each core-api task also opens one more connection of its own, whatever `connection_limit` says:
the background job locks (`packages/core-api/src/core/job-lock.ts`) are Postgres session locks,
held on one connection for as long as the task runs. That makes 11 per task. A pooler in front of
`DATABASE_URL` that hands a session's queries to different server connections (pgbouncer in
transaction mode) would break those locks, so the lock connection has to bypass it.

Since #3005 every write route and job runs in one transaction (a unit of work), which holds one
pooled connection from its first query to its commit: a write route for its whole handler (up to
30 seconds), and a job for up to 120 seconds. A job's lease renewal takes a second connection
while that one is held. At today's traffic 10 per task leaves room; if write routes or jobs start
waiting on `pool_timeout`, look at long units of work first (`rules/architecture-rules.md` §5
*What shares a transaction*), then at the pool size. A write route whose unit of work gets no
connection within its 10 second wait answers 503 `BUSY_TRY_AGAIN` (#3071), and a job's attempt is
tried again, so a busy pool shows as those answers rather than as hung requests.

`pool_timeout` is how long a query waits for a free connection before Prisma fails it with
P2024. A query that hits it is a sign of a fan-out to fix, not a timeout to raise.

The URL reaches the running service on the next deploy after an apply (*How Terraform's Task
Definition Env Reaches the Service*).

## Direct QA Database Access

RDS lives in the private subnets, whose only route out is the NAT gateway, so nothing outside the
VPC can connect to it, whatever `db_publicly_accessible` says. Operators reach it through a small
SSM port forwarding host (`db-access.tf`), turned on with `db_access_host_enabled = true`. The
host has no inbound rules and no SSH key; Session Manager authorises each session with the
operator's own IAM credentials, and the database security group admits only that host and the
ECS tasks.

`docs/DATABASE-ACCESS.md` has the operator steps: the tunnel (`scripts/db-tunnel.sh`), the psql
aliases and a GUI client.

The read-only role is created once per environment, as the master user, through the tunnel. Set
its password with psql's `\password`, which sends it already hashed, so it never lands in shell
history or the server log. Keep it in a password manager and never commit it:

```sql
CREATE ROLE <read-only user> LOGIN;
GRANT pg_read_all_data TO <read-only user>;
ALTER ROLE <read-only user> SET default_transaction_read_only = on;
\password <read-only user>
```

`pg_read_all_data` grants reads only, and covers tables that later migrations create, so the
grant never needs refreshing. `default_transaction_read_only` is just a default a session can
switch off; the role is read-only because it has no write privileges. It can still read every
table, password hashes and reset and refresh tokens included, so treat its password like the
master's. The master user's password is the `db_password` Terraform variable; it is also part
of `DATABASE_URL`, which the core-api and migrate tasks get from Secrets Manager
(`poolmaster-<env>-database-url`), never from their plain environment.

`db_publicly_accessible` and `db_allowed_cidr_blocks` remain for a future environment with
public subnets for its database. Leave both off.

## System email (SES)

Terraform owns the SES side of system email for each environment: the sending domain identity
(`qa.<domain_name>` on QA, the bare domain on prod), Easy DKIM, the custom MAIL FROM domain
`bounce.<sending domain>`, SPF and DMARC records in Route 53, and a configuration set that
suppresses addresses that bounced or complained. `docs/EMAIL-DELIVERY.md` describes what each
one is for.

One apply creates all of it. The DKIM CNAMEs are created with a count of three (Easy DKIM always
issues three tokens), so the old two-pass `-target` apply (#120) is no longer needed.

Set `dmarc_report_email` in the environment tfvars to receive DMARC aggregate reports. Leave it
empty to publish DMARC without reports.

After the first apply, by hand in the AWS console (SES, in the environment's region):

1. **Check the identity.** Identities → the sending domain should show DKIM *Successful* and MAIL
   FROM *Successful* within an hour of the records appearing.
2. **Leave the sandbox** (once per AWS account and region). Account dashboard → Request
   production access: mail type *Transactional*, the site URL, and a short description: members
   of office pools get invitations, entry receipts and contest updates; bounces and complaints
   are suppressed through the account suppression list and the app's own records; members can
   turn off notification emails, and smoke users at reserved domains are never emailed. AWS
   usually answers within a day.
3. **Until then**, verify a few tester addresses under Identities, since a sandbox account sends
   only to verified addresses (200 a day, one a second). The task role's policy allows sends to any identity
   in the account (from this environment's domain only), because a sandbox send is also
   authorized against the recipient's identity.
4. **Turn email on** from the app, not Terraform: `/manage/notifications` → Email settings. On QA, fill in
   "Only send to" first (`docs/EMAIL-DELIVERY.md`, *Testing on QA Without Emailing Real People*).

### Delivery events (bounces and complaints)

The configuration set publishes delivery, bounce, complaint and reject events to the SNS topic
`<name prefix>-ses-events`, and core-api receives them at `/api/v1/email/ses-events` (it learns the
topic from `SES_EVENTS_TOPIC_ARN`). SNS confirms an https subscription once, when it is created,
and core-api can only answer once its running task has that variable, so subscribing takes two
applies:

1. **Apply with `ses_events_subscribed = false`** (the default). This creates the topic and the
   event destination and adds `SES_EVENTS_TOPIC_ARN` to the core-api task definition.
2. **Let CI deploy core-api** (the next merge to `main`), so the running task has the variable.
3. **Set `ses_events_subscribed = true` and apply again.** SNS posts a confirmation and core-api
   confirms it; the apply waits for that and fails if it doesn't come within a minute. If it
   fails, check core-api's log for `email.deliveryEvent.unverified`, then apply again to send
   another confirmation.

Until step 3, SES still sends; the app just doesn't hear about bounces, and the account
suppression list still stops repeat sends to a bad address.

