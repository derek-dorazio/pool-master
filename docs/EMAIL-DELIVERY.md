# Email Delivery

PoolMaster sends every system email through one call, `EmailService.send(templateKey, input)`
in `packages/core-api/src/modules/email`. It checks `EMAIL_CONFIG` and who may be emailed,
renders the template for the recipient, picks the sender, and records one email to one person
in the outbox; the sender sends it a moment later. Callers never render or call a transport
themselves.

An email to many people at once, such as a contest notice to a whole league, goes through
`EmailService.sendMany(templateKey, inputs)` instead (#1173). It makes the same checks and
renders each email the same way, in about four queries however many recipients there are:
one read of the suppressed addresses, one of who turned the email's category off, and one
write of every row, answering each email's id and status without reading its content back.
A failed read or write fails the whole batch, so the caller logs it once.

A caller that must keep its emails with the rows they are about passes `sendMany` a third
argument that writes the outbox rows in its own transaction. League email invites do (#1357):
the paste's invitations and their invite emails commit together, so a failed outbox write
keeps no invitation, and the same paste again invites everyone instead of skipping them as
pending. The sender is woken only after that transaction commits.

A clock-driven notice that asks whether its subject was told before it sends (`toldAbout`,
`leaguesToldAbout`) writes all of its recipients' emails with one `sendMany` (#3003): the
draft event warning to the root admins, C1, C2, the digest and C4 to a league's commissioners,
the Premium preview reminder and the next day "more joined" email. The told check answers for
the subject, not the person, so a send that took some recipients and then failed would leave
the rest untold for good: the retry finds the subject told and sends nothing. One transaction (the message rows and their subject rows) either
records every recipient's email or none, and the next sweep then tells them all.

## Outbox

Every email is a row in `email_messages` (#844 slice 3), one per recipient:

- **Queued** (`QUEUED`) with its subject and bodies rendered at queue time, so what is sent is
  what was stored; or **skipped** (`SKIPPED`) with the reason and no content.
- **Once per subject** (#2418). Each caller passes what the email is about as a typed subject
  (`EmailSubject`: an invitation and its code, an entry's submission, a contest), recorded in
  that kind's own `email_subject_*` table. The table's unique key, the template, the recipient
  (`recipient_key`: their user id, or the lowercased address for an invite) and the subject's
  columns, records the same email once. A retried action, a second sweep or a double click
  records nothing new. A resend is a new invite code, so a new email. An email about nothing
  (`NONE`) is never refused as a repeat; only a password-changed email, a test email and an
  admin's copy may be about nothing, and the database refuses any other template about nothing.
  An admin's copy is deleted with the email it copies. Emails recorded before #2418 are about
  nothing and are never matched; they age out under retention.
- **Already told?** (#1169, #2418). A sweep asks whether each of its subjects was told in one
  read per subject kind, on the template and the subject whole (`findTold`), or, for a
  league-scoped subject, which leagues were told of it (`findLeaguesTold`), for anyone and in any
  state. A league or contest already told is skipped before its email is built.
- **Two ports** (#4594). The app records and reads emails through `EmailMessageRepository`, which
  cannot claim an email or end a try. The sender does both through `EmailMessageDelivery`, which the
  composition root hands to it and to nothing else. That port is the part a different queue would
  replace; the rows stay as the record. One adapter implements both.
- **The sender** (`EmailSender`) runs in every core-api task. It claims due rows with
  `FOR UPDATE SKIP LOCKED`, so two tasks never send the same email, and sends no faster than
  `EMAIL_CONFIG.sendRatePerSecond` per task. A queued email wakes it; a 15-second tick picks up
  retries and anything a wake missed.
- **Retries.** A failed send is tried again 1, 5 and 30 minutes later, then marked `FAILED`
  with its last error and logged. An SES throttle (`TooManyRequestsException`) is tried again 10
  seconds later without counting the try. A claim lapses after 5 minutes, so an email a stopped
  task held is sent by another. Each outcome (sent, retry, throttled, skipped, failed) is written
  only while the email is still `SENDING` on the attempt its claim took (#3021): a slow sender
  whose claim lapsed and was taken again writes nothing over the newer claim's outcome, and logs
  `email.sender.claimLost`, so a late retry can never put a sent email back in the queue.
  One transport send is cut off after a minute (`timeout.mailSendMs`, #3052), well inside
  the claim: the sender aborts the request and the try takes the retry path under its own claim.
  The claim is five times that minute, so a hung call never outlives its claim and overlaps the
  next claim's try of the same email. The SES client makes one attempt, with a connection time
  limit of a twelfth of the minute and a request that may stay quiet for three quarters of it (the
  AWS SDK would otherwise retry its own timeout, sending twice inside one try); SMTP has the same
  socket limits, as nodemailer takes no abort. SESv2 `SendEmail` has no idempotency key, so an
  email SES accepted whose answer was lost, or came after the cut-off, is sent again on the
  retry: a rare duplicate rather than a lost email.
- **Send-by window.** A template may say how long after it is queued it may still go out
  (`sendWithinMs` on its definition). The password reset's is its link's 10 minutes: a reset that
  would be sent or retried later is marked `FAILED` with its content cleared
  (`email.sender.expired`). Emails with a window are claimed ahead of the rest, so a reset never
  waits behind a large send.
- **Content is cleared after 7 days**; the row stays, so "why didn't I get it?" still has an
  answer. Nearly every email is about something happening now or within days, so a week is
  enough to see what one said. The hourly sweep clears the emails that crossed 7 days in the
  past week, so it reads the `created_at` index rather than every email it already cleared.
- **The row is deleted after 30 days**, by the nightly cleanup (`core/nightly-cleanup.ts`, the
  `emailMessages` count in its `nightlyCleanup.completed` log line). A row must outlive every
  "already told?" check that reads it, or a sweep sends its email again. The longest is the plan
  preview's 30-day reminder, checked daily until the 7-day one is due, about 22 days on, so
  don't shorten this below that.
- **After it is sent**, SES reports what happened, and the row moves on from `SENT` to
  `DELIVERED`, `BOUNCED` or `COMPLAINED`, or to `FAILED` when SES rejected it (*Bounces and
  Complaints* below).

**A failure on our side, on Findings (#4595).** A kind of email with a `FAILED` row, and no later
email of that kind sent since, is one Findings row (`listFindings`, source `FAILED_EMAIL`): an
ERROR with how many failed since the last send and the newest error, counted once by
`countProviderSyncFindings`. Later means queued later, so a batch that was only partly sent still
shows. The row is read from the outbox (`findKindsWithOpenFailure`); nothing is stored for it and
nothing closes it. It leaves when a later email of the kind is sent, or with its rows at retention.
A bounce or a complaint is the address, not us: it counts as a send and never shows. A root admin's
copy is neither.

The logs (`email.send.queued`, `email.send.skip`, `email.sender.sent`, `email.sender.retry`,
`email.sender.failed`, `email.sender.expired`, `email.deliveryEvent.*`) carry the template key and
ids, never the body or an address.

## Bounces and Complaints

SES publishes a delivery, bounce, complaint or reject event for each email sent through the
configuration set to the environment's SNS topic, and SNS posts it to
`POST /api/v1/email/ses-events` (#844 slice 4). The route is public: its authority is the SNS
signature, checked against a certificate from an `sns.<region>.amazonaws.com` URL, and the topic,
which must be `SES_EVENTS_TOPIC_ARN`. Anything else gets 403 `EMAIL_EVENT_UNVERIFIED`; with the
variable unset (local, tests) every message does. The first message is the subscription
confirmation, which core-api confirms.

Each event finds its email by the SES message id the sender stored:

- a **delivery** marks it `DELIVERED`;
- a **permanent bounce** marks it `BOUNCED` and a **complaint** (marked as spam) `COMPLAINED`, and
  both put the address on `email_suppressions`; from then on `EmailService.send` records any email
  to that address as `SKIPPED` with the reason `SUPPRESSED`, and the commissioner's invites list
  says "We can't email this address". It never says why: the list is platform-wide, and the
  bounce or complaint may have come from another league's email (leagues are tenants). The SES account suppression list does the same inside SES; this table
  is the one the app can read and show;
- a **transient bounce** is only logged, since SES retries it itself;
- a **reject** marks it `FAILED`.

An event never moves an email backwards (a late delivery after a bounce changes nothing). An event
for an email this environment didn't send changes no email's status, though a permanent bounce or
complaint still suppresses the address; it is logged and answered 200 so SNS doesn't retry it.
That also covers an event that arrives before the sender has stored the SES message id: the email
then stays `SENT`, and a bounce still suppresses the address.

The route believes a message only when it is from `SES_EVENTS_TOPIC_ARN`, signed with a
certificate under `/SimpleNotificationService-` on the `sns.<region>.amazonaws.com` host of the
topic's region, and at most an hour old (SNS retries within minutes, so anything older is a
replay). Fetching a certificate or confirming the subscription times out after 5 seconds.

## Preferences and Unsubscribe

A member turns categories of email off on their profile (*Email notifications*), one switch per
category, the same for all their leagues (#844 slice 5, Q7.1). The switchable categories are
`COMMISSIONER_UPDATES`, `CONTEST_UPDATES`, `LIVE_STANDINGS`, `RESULTS` and `RECEIPTS`
(`OptionalEmailCategory`); account and membership emails have no switch. A row in
`email_opt_outs` means off; no row means on. `EmailService.send` checks it after the
suppression list and records an email in a category the recipient turned off as `SKIPPED` with
the reason `OPTED_OUT`.

An email whose `PlanFeature` the league's plan lacks (*Plans* in the #581 plan)
is recorded as `SKIPPED` with the reason `NOT_IN_PLAN` (#948), checked after the template switch;
account and membership emails have no feature and always go, and so does a contest's event moved
or cancelled (#4545). The automatic entry reminder and the one a commissioner sends by hand are two
emails on two features, so a plan can have the second alone.

Every email in a switchable category, to someone with an account, carries:

- a footer link, *Stop these emails*, to `${APP_BASE_URL}/email/unsubscribe?token=…`: a page that
  asks before it turns the category off, so a link scanner opening it unsubscribes nobody, and
  then links to the profile's switches;
- `List-Unsubscribe: <${APP_BASE_URL}/api/v1/email/unsubscribe?token=…>` and
  `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058), which mail apps show as an
  Unsubscribe button. The URL is stored on the outbox row (`list_unsubscribe_url`, cleared with
  the bodies) and sent as headers through SES and SMTP alike.

The token names one user and one category and never expires, so it can do one thing only: turn
that category off for that user. It is an HMAC-SHA256 over both, keyed by a key derived from
`JWT_SECRET` for this purpose alone (`UnsubscribeTokens`). It is deliberately not a JWT: access
tokens are JWTs signed with `JWT_SECRET`, and a token that verified as one would sign its holder
in. `POST /api/v1/email/unsubscribe` takes it with no session; a token this app did not issue,
or one for a deleted account, is 400 `EMAIL_UNSUBSCRIBE_LINK_INVALID`. The request log records the
URL with `token=[REDACTED]`.

When the member's address is on the suppression list, the profile and the *Email notifications*
dialog say no email reaches them and that changing their email starts it again (a new address
is not suppressed).

## Templates

Templates are typed TypeScript renderers, not SES stored templates (#844, Q2.1).
What each email is lives on its `EmailTemplateDefinition`, one per `EmailTemplateKey`
(`packages/shared/domain/static-data/email-template-definition.ts`, read through
`EmailTemplateDefinitionReader`): its `EmailCategory` (`ACCOUNT`, `MEMBERSHIP`,
`COMMISSIONER_UPDATES`, `CONTEST_UPDATES`, `LIVE_STANDINGS`, `RESULTS`, `RECEIPTS`, the
notification catalog's categories), plan feature, switch, scope, how long it may wait, and the
numbers only it has, such as how many days ahead it goes. Its renderer is in `EMAIL_RENDERERS` in
`system-email-templates.ts`. Adding a key without a definition, a renderer, a settings switch or
a preview example is a compile error.
Each template's data is a TypeScript type, so a missing token can't merge, and every value is
HTML-escaped. Dates are shown in the recipient's time zone (their account setting, captured
from the browser at signup), or in US Eastern when they have none (#1039). An email sent days
ahead gives only the day ("Thu, Apr 9, 2026"), and which emails give a time, with its zone named,
is `rules/ux-rules.md` §14 *System Email* item 8. Dates and times are written in English in the
region of the recipient's locale (de-DE writes en-DE, "9 Apr 2026, 13:40 CEST", #1088; a region
with no English locale of its own, such as Brazil, writes European English en-150), with their
12-hour or 24-hour clock; en-US with the region's own clock when they have no locale or one with no
region (#1055). `emailRecipientOf(user)` carries all three into a send, and `englishLocaleFor` in
`@poolmaster/shared/domain` maps the locale, for the app as well.
Words for codes (a trophy, a digest event's state, "This week") come from the display strings
in the recipient's own locale, which the render context carries as `language`; the template
data holds the code (`rules/ux-rules.md` §14 *System Email* item 10).

### Layout and Pictures

An event's page is the active event page with an offer showing that event now
(`EventPageService.pagesByEvent`, asked for the events an email names; the first page in display
order when two do).

The rules for how an email looks and what it may say are `rules/ux-rules.md` §14 *System
Email*; adding one is the `add-email` skill. Every email opens with a slim navy brand bar: the
product name and tagline on the left, the league's name on the right whenever the email comes
from a league (invites, welcomes, member joined, squad owner and plan emails included). An email about one slot set (C1,
C2) replaces its title heading with the event header: the sport's picture, then a navy band
with the sport league and the email's title, the slot set's name and its day. The name is in the
band, not the picture, so it still reads when a mail client blocks images. A default contest
setup is a tile: its way to play's How to Play picture, the format, the rest of the setup's name
and its description, the whole tile one link. An email that names a sport league says in its
footer that we are not affiliated with it or any sports league.

The member contest emails (#1070) use the same pieces:

- **New contest** and **Contest is live** open with the full event header. The new contest email
  shows the contest as a card (its format's picture, the format, its name, its rules and the
  entry limit) and when picks close on a gold band. The live email shows the entries, the format
  and how the event plays as three small stats, then the rules; it still lists no entries.
- **Picks close soon**, **live standings**, **entry receipts** and **event changed** open with a
  strip: a small crop of the sport's picture beside the band. The reminder adds a big countdown
  ("3 hours", "2 days") and the contest card with how many entries are in so far. The standings
  strip names the contest and its entry count; a moved event's strip gives the new start, and a
  cancelled one's gives none.
- **Final results** open with a trophy band naming the winner ("Green Jackets wins", or every
  winner on a tie) with the winners' squads and the winning score.
- Standings and final results put the reader's best placed entry in a gold callout ("3rd", or
  "T2" on a tie) with its score and, in standings, how many places it moved since the last
  update. In every leaderboard table the reader's rows are tinted gold and marked "YOU".

Gmail and Outlook show no SVG, so every picture is a JPG or PNG in
`clients/poolmaster/public/email/`, served by the web app and linked by absolute URL on
`appBaseUrl` (`sportHeaderImagePath` and `emailFormatImagePath` in `@poolmaster/shared/domain`):

- `sports/<sport>.jpg`, 1200 by 480: a generic licensed photo, with a `<sport>.source.md` note
  beside it naming the photographer, the source, the licence and what was checked (no logos,
  named venues, recognisable faces or readable numbers). The photos Derek gathered, used or not,
  are kept full size under `brand/photos/<sport>/` with a README saying why each was or wasn't
  used. A sport without a photo gets its How to Play scene drawn instead.
- `formats/<type>.png`, 320 by 200: each way to play's How to Play picture.

The rest of the build is uploaded under `releases/<sha>/`, but these pictures are linked by
`/email/` on every release, so the deploy also copies `dist/email/` to the bucket root, never
deleting a file there, since emails already sent still link to it. Without that copy CloudFront
returns S3's `AccessDenied` for every picture. Browsers and Gmail's image proxy keep a picture
for up to a day, so a sport's photo replaced under its same name can show the old one until then.

The drawn pictures come from the app's illustrations: `node scripts/render-email-images.mjs`
from `clients/poolmaster` draws each one in Chromium and records a fingerprint of what it drew in
`public/email/drawn.json`. A web app test fails when an illustration or its colours change and
the file wasn't drawn again, or when a sport has neither a photo nor a drawing.

### Previewing Emails

`npm run email:preview` renders every template with the examples in
`tests/support/email-template-fixtures.ts` into `tmp/email-preview/` (HTML and plain text).
The examples link to QA and load their pictures from there, so a preview sent to a real inbox shows
its pictures and every link opens a QA page. Options:

- `-- --send` also sends each one to local Mailpit.
- `-- --to you@example.com` sends each one to that address through the provider the
  environment configures (`EMAIL_PROVIDER`, `SES_*`, `AWS_*`). Each subject starts with the
  template key, such as `[CONTEST_OPENED]`.
- `-- --category RESULTS` keeps only one category's emails (`ALL` keeps every one).

The **Send email previews** workflow (Actions, manual) runs it with `--to` through QA's SES, so
the previews land in a real inbox. It sends straight through SES with the repository's AWS
credentials: the "Send system email" switch and "Only send to" don't apply, and nothing goes
into QA's outbox. While the account is in the SES sandbox, the address must be verified in SES.
The credentials' IAM user (`poolmaster-github-deploy`, created by hand, not in Terraform) needs
`ses:SendEmail` on `identity/*` with the condition `ses:FromAddress` like
`*@qa.primetimecommissioner.com`, plus on the `poolmaster-qa` configuration set. `identity/*`
matters while in the sandbox: SES also checks the send against the recipient's identity, so a
grant on the sending domain alone fails with AccessDenied on `identity/<recipient>`. It is the
same grant the ECS task role gets in `infrastructure/terraform/main.tf`.

## Sender

There is no Reply-To (#844, Q6.2): a reply to the sender bounces.

- **League emails** (every email about one league, which is every email today) come from that
  league's address in its name: `Office League <office24@qa.primetimecommissioner.com>`, the
  league code lowercased at the sending domain (the domain of `SES_FROM_EMAIL` or
  `SMTP_FROM`). It is presentation only; nothing receives mail there, and SES needs nothing per
  league. A league can't take a code that is a role address (`NOREPLY`, `POSTMASTER`, `ABUSE`,
  `ADMIN`, `SUPPORT`, `SECURITY`, `BOUNCE`, `HOSTMASTER`, `WEBMASTER`):
  creation refuses it with `LEAGUE_CODE_RESERVED`, and a league that has one already sends from
  the `noreply@` address in its name.
- **Platform emails** (account emails, with no league) come from `Primetime Commissioner
  <noreply@…>`.

## The Day's Invitation Emails

One league may send at most `INVITATION_EMAILS_PER_LEAGUE_DAY_MAX` (500) invitation emails in one US
Eastern day, on every plan (#4628). League and co-owner invitations count together
(`countsTowardsInvitationLimit` on the template's definition), first sends and resends alike. The
count is read from the outbox, whatever became of each email; there is no counter. A send that would
pass it is refused whole, 409 `LEAGUE_INVITATION_DAILY_LIMIT_REACHED` with how many are left, by
`EmailService.requireInvitationEmailsLeft`, which the caller asks behind the league's row lock. Both
invitation lists state it beforehand as `sendRefusal`.

## Providers

`EMAIL_PROVIDER=smtp` is the local default. It sends through Mailpit in the
developer stack:

- `SMTP_HOST=localhost`
- `SMTP_PORT=1025`
- `SMTP_FROM=noreply@poolmaster.local`

`EMAIL_PROVIDER=ses` is used in deployed environments. The provider sends the
same rendered subject, text, and HTML through the AWS SES v2 API (`SendEmail` with simple
content):

- `AWS_REGION` selects the SES region.
- `SES_FROM_EMAIL` is the environment's `noreply@` address at the verified sending domain.
- `SES_CONFIGURATION_SET` names the configuration set every send goes through
  (reputation metrics and bounce/complaint suppression). Terraform sets it.
- `SES_EVENTS_TOPIC_ARN` is the SNS topic the configuration set publishes delivery events to; the
  events route accepts messages from it only. Terraform sets it.
- `AWS_ENDPOINT` points the client at LocalStack locally.
- No setting of ours holds an AWS key: the AWS SDK finds its own credentials, which are the task's
  role when deployed and the developer's own locally.

## Switching Email Off

Whether email is sent is the `EMAIL_CONFIG` app setting, which a root admin changes on the
⚙ Email settings on the Notifications page (`/manage/notifications`); every core-api task picks a save up within a minute. It
holds:

- `enabled`: whether any system email is sent. It defaults to off when `POOLMASTER_ENVIRONMENT=qa`
  and on everywhere else.
  Switching it off also stops email already waiting in the outbox: the sender checks `enabled` and
  the email's own switch again just before it sends, and records a switched-off email as SKIPPED
  (`EMAIL_DISABLED` or `TEMPLATE_DISABLED`) instead (#1503). Switching email back on does not
  send those later.
- `templates`: one switch per system email, all on by default. Account emails (password reset and
  password changed) have no switch: switching one off would silently break password recovery. They still
  obey `enabled` and "Only send to".
- `allowedRecipients` ("Only send to"): when not empty, the only recipients email goes to, each
  a whole address or `@domain`, compared without case. Every other recipient is skipped. Empty
  (the default) means no limit. Like the switches, the list is checked again just before an
  email is sent, so tightening it also stops email already waiting in the outbox for an address
  no longer on it: that email is recorded SKIPPED (`NOT_ALLOWED_IN_ENVIRONMENT`) (#1512).
- `sendRatePerSecond` ("Emails a second"): the most emails each core-api task sends a second,
  10 by default. Production runs two tasks; keep the total within the SES account's rate
  (14 a second when production access is granted).
- `entryReminderHours` ("Entry reminders"): how many hours before a contest's picks close each
  entry reminder goes, `[48, 24, 3]` by default, one to five whole numbers from 1 to 168.
- `manualEntryReminderWaitHours` ("Reminders sent by hand"): how many hours after a commissioner
  sends a contest's entry reminder by hand before they can send it again, 24 by default, from 1
  to 168 (#4109). The automatic reminders are not affected.
- `standingsBufferMinutes` ("Standings email delay"): how many minutes after a round, event or
  week finishes its live standings email goes, 30 by default, from 0 to 240, so a late score
  correction lands first.
- `rescheduleNoticeGapHours` ("Moved start emails"): how many hours after members are told an
  event's start moved before the feed's next move of it tells them again, 24 by default, from 1 to
  168 (#1735). A move inside the gap is still written and moves the locks still ahead, but sends no email; it
  raises an `EVENT_START_FLAPPING` sync finding instead; once the feed leaves the start where it
  is, members are told the start it settled on, once. A root admin's own move always tells
  members. The sync reads whether they were told, and which start, from the reschedule emails'
  subject rows (`email_subject_contest_event_reschedules`: the event, the start it left, the start
  it told, and when it was recorded).
- `weeklyDigestHour` ("Weekly event digest hour"): the hour on Monday, in US Eastern time, every
  league's weekly event digest goes, 3 by default (3:00 AM, so it is waiting in the morning),
  from 0 to 23.

Through SES, an address at a domain reserved by RFC 2606 and RFC 6761 (`.invalid`, `.test`,
`.example`, `.localhost`, `example.com`, `example.net`, `example.org`) is always skipped: no mail
server answers for them, so a send would only hard-bounce. The e2e smoke users are
`@e2e.invalid`, so smoke runs on QA never send. Mailpit and the test SMTP sink catch every
address, so SMTP sends to them.

An email that is skipped is recorded as skipped, and invite by email still creates the invitation
and the request succeeds. Each skip is logged as `email.send.skip` with the reason
(`EMAIL_DISABLED`, `TEMPLATE_DISABLED` or `NOT_ALLOWED_IN_ENVIRONMENT`), the template key and
ids, never the body or an address. The transport (`EMAIL_PROVIDER`) and the
sender address stay in env, because they describe how the deployment is wired.

## Sending a Test Email

The Notifications page (`/manage/notifications`) has **Send a test email to**: a root admin types an address
and presses Send. `POST /api/v1/platform/email/test` records one `EMAIL_TEST` email (a fixed
subject and body naming the environment and the admin; category Root admin, no settings switch)
and sends it like every other: the overall switch, "Only send to" and the suppression list all
apply, and it goes through the outbox and the configured provider. The request wakes the sender
and waits up to about eight seconds for this email's first try (never for the rest of the queue),
so the page says what happened: sent, being sent (another task claimed it), not sent and why, or
the provider's error (an address SES won't take in the sandbox, for example). It checks the
setup, not the templates; the **Send email previews** workflow is for those.

Each core-api task re-reads the settings every minute, so a test pressed right after saving
can still run on the old settings on another task; the skip reason shows it. Wait a minute
after a save, or press again.

## Previewing and Resending From Admin

The root admin's Notifications page (#1870) reads `/api/v1/platform/emails`:

- `GET /` lists every template key with its plan feature and the plan it starts at, its status
  (ON or OFF by its EMAIL_CONFIG switch, ALWAYS_ON for an email with none), how many the
  transport accepted in the last 30 days (`SENT`, `DELIVERED`, `BOUNCED` or `COMPLAINED`, by
  `sent_at`), the last send, and `previewSentAt`, the newest send whose content is still kept.
  Two grouped reads over the `(template_key, sent_at)` index, whatever the outbox holds.
- `GET /:templateKey/latest-send` answers that send's subject and HTML as they went, with the
  recipient masked. A preview is always a real email: there is no sample data. Content is
  cleared 7 days after sending, and an email with `keepsContent: false` (a password reset) keeps
  none, so such an email answers 404 `SYSTEM_EMAIL_NOT_SENT` like one never sent. Masking the
  recipient field is not privacy protection: the body still greets the member by name and names
  their team, which a root admin may see.
- `POST /:templateKey/latest-send/send-to-me` records a copy of that send to the calling admin
  (`EmailService.sendCopy`): the same template key, sender, subject and bodies, about nothing,
  so each press is its own email, no league or contest ref and no `List-Unsubscribe` header. It obeys
  the overall switch, the email's own switch, "Only send to" and the suppression list, but not the
  league plan or opt-outs, which belong to the first recipient.

Both the preview and the copy are without the links that act for the first recipient
(`withoutMemberLinks`): the footer's "Stop these emails" link (the member's unsubscribe token is
its whole authority) and a league or co-owner invitation's link (its invite code) become `#` in
the HTML and "(link removed in this copy)" in the text. Every other link is kept.

A copy is about nothing (subject NONE) and points at the email it copies
(`adminCopyOfEmailMessageId`, #2418), and both reads leave such rows out: a copy never counts as a send, never becomes the last send, and is never previewed, so
pressing Send me this email doesn't make an email look as if it went out today.

An email's status is changed with the EMAIL_CONFIG settings update, as before.

## Testing on QA Without Emailing Real People

1. In ⚙ Email settings on `/manage/notifications`, set "Only send to" to your own address(es), and to
   `@simulator.amazonses.com` for the SES mailbox simulator.
2. Give manual test users plus-addresses of your inbox (`you+alice@gmail.com`,
   `you+bob@gmail.com`); Gmail delivers them all to you, through real SES.
3. Switch "Send system email" on and send an invite to one of them. In Gmail, "Show original"
   should show DKIM, SPF and DMARC all `PASS`.
4. Bounces and complaints are tried by inviting `bounce@simulator.amazonses.com` and
   `complaint@simulator.amazonses.com`, which hurts no sending reputation.

`APP_BASE_URL` is required for links in email bodies. Local development uses
`http://localhost:5173`; Terraform sets the deployed webapp URL.

## Seeing Emails Locally

`npm run dev:infra` starts Mailpit with Postgres. With the local defaults above,
every email the app sends lands in Mailpit's inbox at http://localhost:8025,
whatever the recipient address; nothing reaches a real mailbox.

## Tests

The integration and functional lanes send through a local SMTP sink
(`tests/support/smtp-sink.ts`) that records each message's envelope recipients,
subject and plain-text body. `tests/functional/email.functional.ts` asserts that
each of the four system emails (league invite, league welcome, entry
confirmation, contest started) is sent once, to the right person, with the
right subject and link; the functional server runs with a fixed
`APP_BASE_URL` so links are exact. `tests/functional/password-reset.functional.ts`
reads the reset link out of the reset email and uses it. Functional tests read the sink through
`tests/functional/mail.ts`, whose `awaitSentMailTo` waits for the sender to send.
`tests/integration/core-api/email-settings.integration.ts` covers switching email, and one
email, off, and the allow list; `email-outbox.integration.ts` covers each outbox query;
`email-preferences.integration.ts` covers the preference routes and the one-click unsubscribe.
The sink also records each message's `List-Unsubscribe` headers, and the functional lane follows
one back. Unit
tests run the real service and sender over an in-memory outbox (`tests/support/email-service.ts`).

## SES Infrastructure

Terraform sets the core-api ECS task's `EMAIL_PROVIDER` to `ses` in every
environment; QA's "send nothing yet" is the `EMAIL_CONFIG` default above. Terraform also configures
`APP_BASE_URL`, `AWS_REGION`, `SES_FROM_EMAIL`, `SES_CONFIGURATION_SET`, `SES_EVENTS_TOPIC_ARN` and
`POOLMASTER_ENVIRONMENT`, and grants the ECS task role `ses:SendEmail` and `ses:SendRawEmail`
for the SES identity and the configuration set.

Each environment sends from its own subdomain, the same one the app is served on
(QA `noreply@qa.<domain_name>`, prod `noreply@<domain_name>`), so QA bounces and test complaints
never touch prod's sending reputation. When `domain_name` is configured, Terraform creates for
that sending domain:

- the SES domain identity with Easy DKIM, and its three DKIM CNAMEs;
- a custom MAIL FROM domain `bounce.<sending domain>` with its MX and SPF TXT records, so SPF
  passes for our domain and counts toward DMARC;
- a DMARC TXT record at `_dmarc.<sending domain>`, starting at `p=none`, with aggregate reports
  to `dmarc_report_email` when set;
- the configuration set `<project>-<environment>`, with reputation metrics on and bounces and
  complaints suppressed through the SES account suppression list;
- the SNS topic `<project>-<environment>-ses-events`, which only that configuration set may
  publish to, the event destination that publishes delivery, bounce, complaint and reject events
  to it, and (once `ses_events_subscribed` is true) core-api's https subscription.

When no domain is configured, Terraform creates an email identity for the configured sender
address; that address must be verified in SES before deployed delivery can succeed.

The one-time AWS steps (applying, and requesting production access to leave the SES sandbox) are
in `infrastructure/terraform/README.md`, *System email (SES)*.

## Success Semantics

No request waits for an email to be sent, and none fails because the mail provider refused
one: the email is queued, and the outbox retries it.

League invite by email returns success once the invitation exists and its email is recorded.
Each sent invitation carries `emailStatus`, and the commissioner's pending invites list
(Commissioner tools › Invites) shows where each invite's latest email stands: sending, sent,
delivered, bounced, marked as spam, could not be sent (`FAILED`), or not sent (`SKIPPED`, with
email switched off or the address not allowed here; `emailSkipReason` `SUPPRESSED` means the
address is on the suppression list, which the screen shows only as "We can't email this
address"; `OPTED_OUT` means the member turned that category off), and `hasEmailProblem` says whether it needs the commissioner's attention: failed, bounced, marked as spam or suppressed (`emailHasProblem`, #4391), when the commissioner copies the link and shares it
another way. Resend gives
the invitation a new invite code and a fresh seven-day expiry and queues a new email, so the
old link stops working.

The co-owner email (#845 B4) is queued when a commissioner or squad owner invites a co-owner,
or replaces an owner: the invitation (`SQUAD_OWNER_INVITE`), whether or not the address has an
account (#4627). It says who
invited them, the squad, the league and its code, the expiry and an Accept invitation button to
`/team-invite/:code`. It comes from the league. A replacement for a squad's only owner is invited
to own it, with no mention of other owners. It is written in the invitation's own transaction, so a
failure to write it refuses the invitation with a server error and saves nothing (#3646).

Contest entry confirmation emails ("Entry submitted") are receipts, queued when a member
submits an entry (#481), not when its picks or tiebreaker are saved. They go to every active
owner of the entry's squad, and say until when the picks can still change (#845). A repeat
submit of an already submitted entry sends nothing. A receipt is one submission's: its time is
the submitted slot's own submit time (a sweepstakes entry's, its draw's), taken from the entry
the submit already holds, so the receipt reads no entry again (#2600). Each entry type has its own receipt (#867):
a roster lists its picks by tier, with the salary spent against the cap in a budget contest and
the to-par tiebreaker in golf; a pick'em week lists each game's pick, with its spread against
the spread and its value in a confidence pool, and the tiebreaker as the total score of its
game; a bracket lists its last three rounds, the final first; a survivor week names the team and
its game. A pick'em, bracket or survivor week that goes back to draft and is submitted again
sends a new receipt. The two formats nobody submits get theirs once their draw runs: a sweepstakes
contest's draw sends every entry its dealt picks ("Your sweepstakes picks"), and a squares draw sends
every entry holding a box its boxes with their numbers, the away team's digit for the row and
the home team's for the column ("Your numbers"), whether the commissioner drew or the numbers
were drawn automatically when the grid filled or at the game's lock (#1760, #3078). Claiming a
box sends nothing, except the claim that fills the grid, which draws. A squares draw
queues its receipts in one batch as it answers. A sweepstakes draw queues one
`SWEEPSTAKES_DRAW_RECEIPTS` job in its own transaction, naming the event it dealt, and that job queues
every dealt entry's receipt in one batch, even once the event has started. A job that fails runs
again on the queue's own waits, and its last failure shows on the Findings page; the receipt's
subject (the entry's submission for the event) keeps it from going twice.

"New contest open" emails (#845) are queued when a commissioner opens a contest (`DRAFT` to
`OPEN`), to every active league member: the contest's events, its rules in the same sentence
its page shows, the entry limit and when picks close. The contest records when it was opened
(`opened_at`), and no entry reminder goes within 6 hours of it. A failure to queue one is
logged and never undoes the open.

Password reset emails (#847) are queued like every other email, from the app's `noreply@`
address. Queuing wakes the sender, so the email goes out at once; the link expires 10 minutes
after it is issued. They have no switch in EMAIL_CONFIG (only the overall one), and because the
email carries the link, the outbox clears its subject and bodies the moment it is sent or given
up on instead of keeping them for 7 days. The request route has already answered 202 by then,
the same answer it gives when no account matches, so a failure is only logged (user id, never
the address, token or link) and the person asks again. A root admin's Reset password (#849) sends
the same link through the same service and limits, rather than making a password; the admin sees
whether it went (`PasswordResetLinkOutcome`: sent, held back by the email settings, an account that
signs in without a password, or the hourly limit), and the account's sessions end only when the
link is used.

Password changed emails (#848) are queued after a reset by link and after a person changes their
own password, in the same transaction as the password write, and sent once it commits. Like the
reset, they have no switch in EMAIL_CONFIG. A delivery that fails never undoes the change; a failure
to write one to the outbox refuses the change with a server error, leaving the old password (#3646).

Email changed emails (`EMAIL_CHANGED`, #903 A5) go to the account's **old** address whenever its
email changes, by its owner or by a root admin, in the same transaction as the change and its
undo link (#2680). They say the new address
and when, and carry a "Put my address back" link (`/undo-email-change#token=...`, live 7 days,
stored only as its SHA-256 in `email_change_undo_tokens`). A password reset can't be that link,
as a reset goes to the account's new address. The link opens a page whose button calls
`POST /api/v1/auth/email-change/undo`, which puts the old address back, cancels the links from
any later change and the open reset links, replaces the password with a random one nobody knows
(whoever changed the address knew the old one), and signs the account out everywhere; the person then
resets their password. Like the reset, the email has no switch in EMAIL_CONFIG, the outbox keeps
no copy of it once sent, and it is never sent after its link is dead. When the email, its link or
the change cannot be written, none of them is: the save answers an error and the old address stays,
so an address never changes without its old owner being told and given the way back.

"Contest is live" emails (`CONTEST_STARTED_SUMMARY`) are queued when a sport event moves to
`IN_PROGRESS` (a root admin's transition, or the lifecycle scheduler) and first moves its
contests from `OPEN` to `ACTIVE`. They go to every active league member, once each: "Good luck,
everyone", the event, the contest's rules, the number of entries and a link to the leaderboard,
with a line telling a member without an entry they can still follow it. They list no entries.
An already-active contest is not told again. The move writes a `CONTEST_STARTED_EMAILS`
background job in its transaction, and the job builds the emails seconds later, outside the
request (#1387, `docs/BACKGROUND-JOBS.md`). The job sends nothing if the contest is no longer live by
then (it already finished, #3112).

Automatic entry reminders (`CONTEST_ENTRY_REMINDER`, "Picks close soon", #845) are the first
email sent on the clock rather than
on an action. Each kind of clock-driven email sweeps every 5 minutes on a timer and job lock of
its own (`DueNotificationsScheduler`), apart from the lifecycle sweep, so a slow kind never holds
up another or a contest going live. Each sweep's first run falls
within the first minute after start, at an offset taken from its job lock, so they don't all reach
the database at once. The reminders' sweep queues the reminder whose time has come, at the `entryReminderHours` offsets before
each event's cutoff (the contest's lock, or a squares Game's lock, #3078). Everyone gets a reminder at the same moment, one email per person however many
squads they own. Only the latest reminder whose time has passed is sent, and none more than an
hour late, so a contest opened after a reminder's time skips it, and none within 6 hours of the
contest opening. Its subject (contest, event, hours before; per person) keeps a second sweep or
task from sending one twice. A contest picked week by week (pick'em, survivor) counts down each
covered week on its own, about the contest's week instead of the event.

Such a contest also sends a week's **opened notice** (18.C, "Week 15 picks are open"): once some
week's picks have closed, the open week that closes soonest (its matchups known, `slotPickWindow`)
is told once, with its closing time, about the contest's week opening, while it is still more
than the first offset from closing; after that its countdown tells of it. The contest's first week
gets none, as the "New contest open" email told of it. The sweep looks again as each week closes,
and a write to an event's games (`SPORT_EVENT_GAMES_CHANGED`) or a decided game (`GAME_DECIDED`)
queues a `RECHECK_REMINDERS` job for the event, which marks its open and live contests due at once,
so a week whose matchups a result or a pairing just made known is told on the next pass. A root
admin's save or reset of `EMAIL_CONFIG` that changes `entryReminderHours`
(`ENTRY_REMINDER_HOURS_CHANGED`) queues one `RECHECK_REMINDERS` job for all in the save's transaction
(#1366), which marks every open and live contest due, so an offset added earlier than the ones a
contest is waiting on is still sent. A save that leaves the hours as they were queues none. An
added offset helps only the contests that have not yet reached it: the sweep sends only the latest
reminder due (`dueReminderHours`), so a 72-hour offset added two days before a contest closes is
never sent, its 48-hour reminder being the latest and already gone.

A sweep reads only the ids of the contests whose `next_reminder_at` has come (#1170), never every
open and live contest, and queues one `CONTEST_ENTRY_REMINDERS` job per contest (#2848): the
sweep works out no contest's reminders itself, so its cost does not grow with the contests due,
and one slow or failing contest holds up no other. A contest is looked at as it opens, when its events change, when an event's start
or a game's time moves, and when its quiet hours after opening end; each look sends what is due
and sets the contest's next reminder time, or clears it when none is left. A contest no longer
open or live is cleared the next time it comes up. A look that fails keeps its time, so the next
sweep tries again; a recheck made while a contest's job runs is kept over the time the job worked out.

Who is told depends on the format:

- **Tiered, budget, pick'em, bracket and survivor:** while a contest takes entries, every active
  league member with nothing submitted for the event; once it is live (week 7 of a pick'em
  season), only the owners of entries whose week is still a draft. A survivor entry that is
  already out doesn't count. A member with one draft is told how far along it is ("a draft with
  4 of 6 picked": a roster's picks of its size, a pick'em week's or bracket's picks of its
  games); a member with several drafts is told how many.
- **Random draw** ("Entries close soon"): members not in it yet, while it takes entries. The
  draw deals the picks, so entrants have nothing to do.
- **Squares** ("Boxes close soon"): members holding no box, until the game starts or the numbers are drawn, and nobody once the grid is full.

**Sent by hand (#4109).** While a contest takes entries, its commissioner can send the same
reminder from the contest page ("Send reminder", `sendContestEntryReminder`), on a plan with
`EMAIL_CONTEST_ENTRY_REMINDER_SEND`. It is its own email, `CONTEST_ENTRY_REMINDER_SEND` (#4545), drawn
by the same renderer and in the same Contest updates category, so the outbox says which kind was
sent. It goes once, to the people above who have not entered, for the slot whose entries
close next, with a line saying a commissioner sent it. Neither the reminder hours nor the 6 quiet
hours after opening apply to it, and it leaves the automatic reminders as they are. Each press
writes a `contest_entry_reminder_sends` row and queues one `SEND_CONTEST_ENTRY_REMINDER` job in
the same transaction; the emails' subject is that row, so each person gets one email a press. A
press is refused within `manualEntryReminderWaitHours` of the slot's last one, without the plan
feature, once entries close, and when nobody is left to remind. A member who turned contest
updates off is counted in the answer but not emailed.

Live standings emails (`CONTEST_STANDINGS`, #877) are not swept for (#2849). While a
roster, pick'em, survivor or bracket contest is `ACTIVE`, one goes after each moment it can report on, once that moment is
`standingsBufferMinutes` old, and none more than an hour after that. Every such moment follows a
write of its event's results (`SPORT_EVENT_RESULTS_CHANGED`: a round's scores, or the settlement
that froze an event's or week's standings) or a decided game (`GAME_DECIDED`). Each queues the
event's `SPORT_EVENT_LIVE_STANDINGS` job, which queues one `CONTEST_LIVE_STANDINGS` job per live
contest on the event, due `standingsBufferMinutes` later. That job works out the contest's
emails then due and queues one `CONTEST_STANDINGS_MOMENT` job per moment (#3069), which sends that
moment's emails (`docs/BACKGROUND-JOBS.md`), so one moment that fails never holds back another. A
job that fails is tried again by the runner within the hour:

- **After a round** ("After round 2: Masters Pick 6"): a stroke-play round is finished when every
  golfer still in the event (cut, withdrawn and removed golfers left out) has played it to the
  end, at the latest of their rounds' `completed_at`, or when the score was last written for a
  round with none. Not after the event's last round, and not for an event with no rounds or
  only one round (its round count is its Round rows, #2008).
- **After an event of a contest across several events**: the event's
  standings settled and another event of the contest remains to play. It shows each entry's
  result in that event and the next event, with when its picks close. Not after the last event:
  the final results cover it. Events settled in one sitting (a commissioner settling a backlog)
  share one email, "After The Masters and PGA Championship", which waits until the last of them
  is due and shows the board after it (#882).
- **After a pick'em or survivor week** ("After Week 3: NFL Pick'em", "After Wild Card Round:
  Playoff Survivor"): the week's standings settled and another week remains to play. A week is
  one covered slot (`contestWeeksOf`), so a playoff that a survivor contest plays a week per
  round, or a season played as one event, is told round by round or week by week, the round by
  its own name (#885). Weeks settled in one sitting share one email ("After Week 1, Week 2, and
  Week 3"), sent once the last is due, with each week's news and the board after the last (#882);
  an email covers only the weeks settled since the last one told. It gives next week's first
  kickoff. Pick'em names each week's winners and lists each week's top 10 by its points above the
  season's; survivor says how many entries are still in and marks the ones out, and tells a reader
  whose entry went out which team it picked in which week, or that it had no pick. It links to the contest to make next week's
  picks for readers with an entry (in survivor, an entry still in).
- **After a bracket round** ("After Sweet 16: March Madness"): every game of the round has its
  result or was cancelled, at the latest time any of them was written (a game records no result
  time of its own). Not after the final. It names the round in the sport league's words, lists the leaders by points,
  tells each reader whether their entries' champion picks are still alive and how many points
  each entry can still reach, and gives the next round's first game time.

It goes to the league's active commissioners and every active member who owns an entry on the
board, once each. It lists the top 10, and anyone tied with the 10th, then the reader's entries
placed below them, each with its total as the leaderboard shows it and its movement since the
contest's last standings email. Each standings email records every entry's place
(`contest_entry_standings_email_positions`, a row of its own so the entry's update time stays as it
was, #3122) after it is queued, for the next one to measure from. After a round it also names the reader's golfers who missed the cut in it. The
subject (the contest and its event, its covered slot for a week, or the event's round or bracket round; per person) keeps a
second job or task from sending one twice.

Final results emails (`CONTEST_RESULTS`, #845 slice 4) are queued for each contest settlement
moves to `COMPLETED`, whatever its format, by the `CONTEST_SETTLED_EMAILS` background job the
move writes in its transaction (#1387): seconds after, outside the request that settled it. A
contest with frozen places tells every active league member, once each: who won (every entry
placed first when they tie), the final top 10 and anyone tied with the 10th, then the reader's
entries placed below them, each total as the contest scores it. The owners of a winning entry
are congratulated at the top. A
contest that completes with no places (every event cancelled, a squares game never played)
instead tells its commissioners and the members with an entry that it ended with no scores. Its
subject (the contest, per person) sends it once, even to a contest settled again after being
moved back out of `COMPLETED`. Prizes are not in it yet (catalog row F4). When every event was
cancelled it says so, naming the event of a one-event contest ("The Masters was cancelled, so
Masters Pick 6 ends with no scores"). A contest whose last event to play is cancelled gets no
event cancelled email, so a member
who turned off Contest updates still hears it ended.

Event changed emails (`CONTEST_EVENT_CHANGED`, #845 C6 and C7) go whatever the league's plan. They
are queued when an event goes
`CANCELLED` (a root admin's transition, or its slots all cancelled), and when the start of a
released (`SCHEDULED`) event moves. A postponement is a Game's, from the feed (#2013), and sends no
event changed email. Each open or live
contest on the event (not a draft one) tells its league's active commissioners and the
members owning an entry submitted for any of its events, one email per contest. The change
only decides which contests are told and writes one `CONTEST_EVENT_CHANGED_EMAILS` background
job per contest, in one insert (#1458); each job builds its contest's emails seconds later,
outside the request, so an event on hundreds of contests costs the admin's click two queries. A
contest that still takes picks on the event (any of its pick windows there is open when the job
runs) gets no "Event moved" email: its new closing time is told by the lock-moved email below, so
its members get one email, not two. A moved event's email
gives only the start it is rescheduled to, never the one it left (#3039), and never says when picks close. A cancelled event counts for nothing; a contest it leaves with no
event to play (its only one, or the last not already cancelled) is not told, since it ends with
no scores and its final results email says why. Which
contests a cancellation tells is decided before the event's contests settle. Its
job carries ids only (#3039) and reads the event's start, or the tiebreaker game's, when it runs:
two moves before it runs are one job and one email, at the latest start. A move's subject is the
start it told and the job that told it, so a retry tells no one twice and a later move back to a
start told before is told again. Each job checks that its change still stands before it sends (#3112): a
move whose event is at the start these members were last told by another job (a second job for a
move already told, or a move back to it), a cancellation whose event is no longer cancelled, or a
tiebreaker game no longer its slot's, sends nothing. Known behaviour: a move and a move back before
anything was told sends "rescheduled to" the original start once, since no start history is kept. A move made while that contest's job is already running queues a second job, so both can send
"rescheduled to" the latest start.

The same email tells a replaced tiebreaker game (#2016): when an event slot's tiebreaker game is
replaced by another, by the rule or a root admin, each open or live contest covering the slot gets
a job, and it emails only the owners of the entries with a tiebreaker guess on that slot ("New
tiebreaker game: Week 14"), saying the guess stays and can be changed until the new game starts.
Its subject names the slot and its new game, so a later replacement is told again.

The same email tells a contest that its entries close at a new time (kind `LOCK_MOVED`, #3440).
Entries close at the contest's lock (#3078), and a lock follows its start until it passes. When the
lock-time writer moves a lock that already had a value (`CONTEST_LOCKS_MOVED`, which names each lock
written beside the one it replaced), each open or live contest on the event gets one job per pick
window whose closing time moved and is still ahead: the contest's one window, or for a contest
picked week by week, that week's ("New Week 5 deadline: Office Pick'em"). A lock set for the first
time, a later slot's move that leaves a contest's earliest lock alone, a Game's lock that is no
squares grid's Game, and a start that moves while a root admin's lock holds tell no one. The job
carries ids only and reads the window's lock when it runs. While the contest takes entries every
active member of the league hears it, as the entry reminders count them; after that, its
commissioners and the members with a submitted entry. Its subject is the lock it told and the job
that told it. It sends nothing when the window is gone, has no lock or one already passed, the
contest is no longer open or live, the event is over or cancelled, or the lock is the one its
members were last told by another job. A lock moved later again within `rescheduleNoticeGapHours`
(24 h) of the last lock-moved email to that contest and event waits until the gap ends
(`RunAgainLater`) and then tells the lock as it stands, once. A lock moved earlier than the one last
told is told at once: held, it could pass before the gap ends and never be told (#3471). A lock
flapping between two times sends at most two emails per gap: the earlier time at once, and the
later one when the gap ends, unless the lock is back at the time last told by then. Each further
move earlier still is told as it comes. Known behaviour: a lock moved and moved back before
anything was told sends one email at the original time (no lock history is kept); a contest picked
week by week with two open weeks on one event shares one gap, so the second week's email waits for
it; and a start the feed keeps moving is still raised to the root admin as `EVENT_START_FLAPPING`.

Results corrected (`CONTEST_RESULTS_CORRECTED`, 18.B) goes when a Season slot is re-settled
after a result in it was corrected, by itself (#3060) or by a root admin, and what the contest had saved changed (#4553): the contest's item of the slot's
settle job writes one `CONTEST_RESULTS_CORRECTED_EMAILS` job, keyed by the contest, the slot and its results revision, and the job tells the
league's commissioners, once each, that the slot was settled again and the standings and finishes
now count the corrected result, with a See the standings button. Its subject is the
contest, the slot and the US Eastern day (#3060), so each commissioner hears of a slot's
corrections at most once a day for each contest: a feed that corrects the slot again that day
re-settles it again without telling them, and the root admins are still told of each Re-settle. It is in the
Commissioner updates category, with no plan feature, so every league's commissioners get it.

Commissioner event emails (#845 C1, C2 and C4) are the third kind of clock-driven email,
in the Commissioner updates category. C1 and C2 are about a **slot set** (#2020): the Season
slots a default setup's offering covers, read by `NoticeOfferingsReader`, which builds and checks
each offering by the same steps Create contest's `ContestOfferingsReader` uses. The sweep reads only
the default setups starting within the next two weeks (the farthest ahead C1, C2 and the digest
look), with their starting slots' events; a league's job reads the same of only the sport leagues
it hears about; one notice's job reads only its own slot set (#3955). Which sets anyone is still to
be told of (first week, start window, told already, favorites, a contest already on the set) is
asked before any game is read: only the sets left are checked against their events' games, as
Create contest would take them, and only those checks decide whether a C2 can go. So the Super Bowl is told of on its own, apart from the rest of the playoffs,
in one email listing every default setup covering exactly it, named as the offerings name it
("Ready for contests: Super Bowl"). A slot set starts when its first slot does.

- **Coming up soon** (`EVENT_NOTICE`, stage `COMING_UP`): a slot set of any sport league, released or still a
  draft, starts in 7 to 10 days. It gives the start, says when the set isn't open for
  contests yet, shows the default contest setups covering it as tiles linking to the
  event's page (the league's contest types page when no event page offers it), names last
  year's winners of the league's own contests on the
  event's previous edition (the latest earlier event on one of its slot definitions, #2010), and links to the league's contests
  page.
- **Ready for contests** (`EVENT_NOTICE`, stage `READY`): a slot set starts within 7 days, at the
  later of a default setup on it being able to open and 7 days before it starts, and the league has
  no contest on exactly that set. It gives the default setups that can open on it as tiles in
  their sort order, each opening Create contest with that setup, the event and the slot it starts
  at chosen (`?template=…&event=…&slot=…`), last
  year's winners as in C1, a "See every way to play" button to the event's page (the league's
  contest types page when no event page offers it), and the field size.
- **Your contest isn't open yet** (`CONTEST_NOT_OPEN`): a draft contest's picks close within 48
  hours. Not for a contest created in the last 6 hours. It goes to the contest's league's
  commissioners and links to the contest's commissioner page.

C1 and C2 go to every active commissioner of every active league, each league sending its own; a
league that joins after the others were told is told on the next sweep. A league with favorite
sport leagues (#2709, `LeagueFavoriteSportLeague`, set with
`PUT /api/v1/leagues/{id}/event-email-settings` from Commissioner tools › Settings ›
Event emails) hears only about its favorites; a league with none, the default, hears about
every sport league (#851). Favorites never restrict anything else. A slot set of week slots is told of only when it
holds its competition's first week (`findFirstSetUpWeekSlotIds`, on the slot's kind), so a weekly league
hears of its season's first week only. Its subject (the stage, slot set and league, per person; for C4,
the contest, per person) sends each once, and a league or contest already told is skipped before its
email is built. C1 and C2 are one email, **Event notice** (`EVENT_NOTICE`, plan feature
`EMAIL_EVENT_NOTICES`, #4562), at two stages: its data and its subject both carry the stage
(`EventNoticeStage`: `COMING_UP` for C1, `READY` for C2), one renderer picks the words and the
button from it, and a league told of a set coming up is still told when it is ready. Each stage
keeps its own due rule; the days each goes ahead are on the email's definition. One plan setting
and one switch in the email settings cover both. The slot set is its Season slot ids, sorted and without repeats (`emailSlotSet`),
and is matched whole, so two orders of one set are one set. A set whose slots change after it was
told of (a slot added to the Season, or one cancelled inside a set that covers several) is a
different set, so the league is told of it again: intended, not a lost subject.

Their sweep sends none of them itself (#2850): it works out which leagues are due C1, C2, the
digest or C4, and queues one `LEAGUE_COMMISSIONER_NOTICES` job per league. It reads the leagues
200 at a time, in id order (#2825): the five-minute pass reads the first page, and a full page
queues a `COMMISSIONER_NOTICES_PAGE` job for the next, which decides what is due at the pass's own
moment. A league with favorite sport leagues hears only of those, but one with none hears of every
sport league, so the whole active set is the honest answer and no read narrows it by sport league.
A league closed before its page is read is skipped; one opened on a page already read is told by
the next pass. The job works that league's notices out again,
reading only its own contests, drafts, told checks and commissioners, and queues one
`LEAGUE_COMMISSIONER_NOTICE` job per notice (#3069), which sends it. A notice whose send fails
fails its own job alone, for good; the league's others are sent, and the next sweep queues the
failed one again while the league is still due.

The same settings choose the delivery (`eventEmailDelivery`): `PER_EVENT`, C1 and C2 as above
(the default), or `WEEKLY_DIGEST`, which gets neither. A digest league's commissioners get
**Coming up** (`EVENT_WEEKLY_DIGEST`, category Commissioner updates) on Monday from
`weeklyDigestHour` US Eastern, every league at the same moment. It lists the slot sets of the
league's heard sport leagues starting in the next 14 days, under This week (the first 7 days)
and Next week, each beside a small crop of its sport's picture and linked to its event page when
one offers it, with the same first-week rule for weeks: "Contest set up" when the league has a
contest on exactly that set, "Ready for contests" with a Create contest link (the event and the
set's slot chosen) when a default setup can open on it, "Not ready for contests yet" otherwise. A league with nothing coming up gets no digest that week. It starts
on the plan of `EMAIL_EVENT_NOTICES`, the emails it replaces, so the Event emails page offers it
only on that plan. Its subject (the league and Monday's date, per person) sends one a week.

**New member joined** (`LEAGUE_MEMBER_JOINED`, #903 B6, category Commissioner updates, plan
feature `EMAIL_LEAGUE_MEMBER_JOINED`) tells a league's commissioners when someone joins: by
accepting a league invitation, or a co-owner invitation. It says who joined, their squad, how many members the league has now, and
links to Members and owners. The first three joins of a league's day (US Eastern) are each told
at once by a `LEAGUE_MEMBER_JOINED_EMAIL` job the join queues in its own transaction (#3446),
so a failed email fails that job alone, which the runner tries again, and never the join. The rest of a
busy day go together in one email the next day once `weeklyDigestHour` (3am Eastern by default)
has come, listing in the order they joined every join of the day with no at-once email in the
outbox, so someone leaving later that day or two joins committing out of order never drops or
repeats anyone. A join is an active MEMBER membership by its `joinedAt`, so the league's creator
never counts. Its subject is the membership and its join time at once, and the league and the day
the next day, each per person. A sweep reads whether the day and every busy day's joins
were told in one read, and a league whose joins were all told at once is due nothing and read
no further (#1169). The sweep sends none itself: it queues one `LEAGUE_MEMBER_JOINED_EMAILS` job
per league due one (#2851), which reads that league's joins again and sends it.

**Contest expanded** (`CONTEST_EXPANDED`, #987, category Account, so always sent, on every plan)
tells a league's commissioners when one of its contests is expanded (the #931 plan §8): the
contest, its new entry cap and who expanded it, that it is in the payment history, and a link to
Manage contest. Whoever expanded it is not told; a root admin's free grant names Poolmaster
rather than the admin and goes to every commissioner. It is queued after the expansion is
written, and a failure is logged rather than failing the expansion; an inactive league sends
none. An expansion only ever raises a contest's cap, so its subject is the contest and
its new cap, per person.

Event still in draft emails (`EVENT_STILL_DRAFT`, #845 G1, category Root admin, which can't be
turned off) are the step's fourth kind. While an event starts within 7 days and is still a draft,
every active root admin is told once a day, from the app rather than a league: when it starts,
what it still needs before release (the release refusal's own list: field, tiers, prices, a
bracket), or that it only needs releasing, with a link to its Manage page. Its subject
(event, start, whole days left; per person) sends one a day and stops once it is released or starts.
The sweep only finds the drafts due and queues one `SPORT_EVENT_STILL_DRAFT_EMAILS` job per draft
(#2917); the job reads the event again before it tells anyone (`docs/BACKGROUND-JOBS.md`).

Slot re-settled automatically (`SLOT_RESETTLED_AUTOMATICALLY`, #3060, category Root admin, which
can't be turned off) tells every active root admin how a correction's automatic Re-settle of a
Season slot ended, from the app rather than a league, with an Open event button. "Re-settled
automatically" lists each contest on the slot as settled again;
"Re-settle needs you" says that some contests were not settled again (named), or that
the slot's games no longer complete it, so its saved results were left as they are, and that its findings stay open;
"Automatic Re-settle not made" says that the slot's championship year closed first, so the settled
results stand (#4017). It is
sent by the close of the slot's settle job (`SETTLE_SLOT_CONTESTS`, #4553), whenever the slot's results were ever corrected
and no person asked for the job by name, all root admins in one write. Its subject is
the slot and its results revision (`SLOT_RESETTLE`; per person), so it is sent once per slot and revision: a close that runs again
tells no one twice, and neither does a later run at the same revision, so a Retry that settles what an earlier run left sends no second email. A root admin's own Re-settle sends none: they pressed it.
A feed that corrects one slot again and again raises its revision each time, and sends one per revision its settle job closes on.

**Premium preview period ending** (`LEAGUE_PLAN_PREVIEW_ENDING`, #986, category Account, which
can't be turned off, and no plan feature) reminds a league's commissioners that its gifted
Premium preview period ends: 30, 7 and 1 days before `planRenewsAt`, counted in US Eastern
dates, once `weeklyDigestHour` has come. It says when the preview period ends (in the reader's
zone), what Free allows (`PLAN_CONFIG`'s Free caps), that nothing is deleted, and links to the
league's Plan page; the last one says it ends tomorrow. Only active leagues not on Free get it. A
league that missed one gets only the most urgent one due, with the days really left. Its subject (league, renewal date and
reminder; per person) sends each once, and a root admin extending the gift starts them over
for the new date. The sweep sends none itself: it queues one `LEAGUE_PLAN_PREVIEW_ENDING_EMAILS`
job per league due a reminder (#2852), which reads that league again and sends it. The same sweep
then moves every league whose date has passed to Free
(`docs/DOMAIN-OPERATIONS.md`). No email follows the move itself (the #931 plan Q9).

The year in review (`YEAR_IN_REVIEW`, #872, #2666, category Results) goes out by itself when a
league's championship year closes: the close queues a `YEAR_IN_REVIEW_EMAILS` job in its own
write, and nobody presses Send. Each active owner of an active squad that placed that year gets
its year: championship place and points (with its trophy), its contest 1sts, 2nds and 3rds and
contests played, each cup it placed in, and a link to its Team history page of that year (#4122). It follows
the league's switches (#2667), read through `PlanEntitlementsService.forLeagueRow`: with the
championship off it has no championship section, with the cups off no cups and no medal counts,
and with both off nothing is sent. Its subject (league, year, per person) sends each once, so a
job run again sends nobody a second.

If the outbox cannot record a receipt, a new contest, a contest-started, a final results or an event changed email, the action that
sends it still succeeds and PoolMaster logs the template and ids. A league join's welcome (`LEAGUE_JOIN_SUCCESS`) is sent by a
`LEAGUE_JOIN_SUCCESS_EMAIL` job the join queues in its own transaction (#3646), so a welcome the outbox cannot record fails
that job alone, which the runner tries again, and never the join. One that fails for good is a row on Findings
until a root admin runs it again or closes it (#4500): no later run sends it.
