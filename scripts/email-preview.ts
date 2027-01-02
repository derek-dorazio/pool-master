/**
 * `npm run email:preview` (#844, #910): renders every system email with the example data in
 * tests/support/email-template-fixtures.ts into tmp/email-preview/<KEY>.html and .txt, so copy
 * can be checked without running a flow.
 *
 * - `-- --send` also sends each one to local Mailpit (http://localhost:8025) through SMTP.
 * - `-- --to you@example.com` sends each one to that address through the mail provider the
 *   environment configures (`EMAIL_PROVIDER`, `SES_*`, `AWS_*`; see readMailSettings).
 *   The "Send email previews" workflow uses it to send through QA's SES.
 * - `-- --category RESULTS` keeps only that category's emails.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { DEFAULT_DISPLAY_TIME_ZONE, EmailCategory } from '@poolmaster/shared/domain';
import {
  SmtpMailDeliveryProvider,
  createMailDeliveryProvider,
  mailDeliveryConfig,
  renderSystemEmailTemplate,
  type MailDeliveryProvider,
} from '../packages/core-api/src/modules/email';
import { emailTemplateDefinitions } from '../packages/core-api/src/composition/definitions';
import { readMailSettings } from '../packages/core-api/src/core/config';
import { COMING_UP_NOTICE, EMAIL_TEMPLATE_FIXTURES } from '../tests/support/email-template-fixtures';
import { TEST_TUNING } from '../tests/support/system-config';

const OUTPUT_DIR = path.resolve('tmp/email-preview');
const CATEGORIES = Object.values(EmailCategory);

interface PreviewTarget {
  transport: MailDeliveryProvider;
  fromAddress: string;
  to: string;
  label: string;
}

function parseCategory(value: string | undefined): EmailCategory | undefined {
  if (value === undefined || value === '' || value === 'ALL') return undefined;
  const category = CATEGORIES.find((candidate) => candidate === value);
  if (!category) {
    throw new Error(`Unknown --category ${value}. Use ALL or one of: ${CATEGORIES.join(', ')}`);
  }
  return category;
}

/** One address, so a blank workflow input or a pasted list fails here rather than on SES. */
function parseTo(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const to = value.trim();
  if (to.split('@').length !== 2 || /[\s,;]/.test(to) || to.startsWith('@') || to.endsWith('@')) {
    throw new Error('--to needs exactly one email address.');
  }
  return to;
}

function previewTarget(options: { send: boolean; to: string | undefined }): PreviewTarget | undefined {
  if (options.to) {
    const { transport, smtpLogin } = readMailSettings(process.env);
    const config = mailDeliveryConfig(transport, TEST_TUNING.timeout.mailSendMs, smtpLogin);
    return {
      transport: createMailDeliveryProvider(config),
      fromAddress: config.fromEmail,
      to: options.to,
      label: `the --to address through ${config.provider}`,
    };
  }
  if (!options.send) return undefined;
  return {
    transport: new SmtpMailDeliveryProvider({
      provider: 'smtp',
      fromEmail: 'noreply@poolmaster.local',
      sendLimitMs: TEST_TUNING.timeout.mailSendMs,
      smtp: { host: 'localhost', port: 1025, secure: false, login: null },
    }),
    fromAddress: 'noreply@poolmaster.local',
    to: 'preview@poolmaster.local',
    label: 'Mailpit',
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      send: { type: 'boolean', default: false },
      to: { type: 'string' },
      category: { type: 'string' },
    },
  });
  const category = parseCategory(values.category);
  const target = previewTarget({ send: values.send, to: parseTo(values.to) });
  const templateKeys = emailTemplateDefinitions.allDefinitions()
    .filter((template) => category === undefined || template.category === category)
    .map((template) => template.code);
  await mkdir(OUTPUT_DIR, { recursive: true });

  // One of each email, and the event notice's other stage, which reads nothing like its first.
  const previews = templateKeys.flatMap((templateKey) => [
    { templateKey, name: templateKey, data: EMAIL_TEMPLATE_FIXTURES[templateKey] },
    ...(templateKey === 'EVENT_NOTICE' ? [{ templateKey, name: `${templateKey}-${COMING_UP_NOTICE.stage}`, data: COMING_UP_NOTICE }] : []),
  ]);
  for (const { templateKey, name, data } of previews) {
    const message = renderSystemEmailTemplate(templateKey, data, {
      timeZone: DEFAULT_DISPLAY_TIME_ZONE,
    });
    await writeFile(path.join(OUTPUT_DIR, `${name}.html`), message.html);
    await writeFile(path.join(OUTPUT_DIR, `${name}.txt`), `${message.subject}\n\n${message.text}\n`);
    await target?.transport.send({
      from: { name: 'Email preview', address: target.fromAddress },
      to: target.to,
      subject: `[${name}] ${message.subject}`,
      text: message.text,
      html: message.html,
      metadata: { templateKey },
    }, AbortSignal.timeout(TEST_TUNING.timeout.mailSendMs));
    console.log(`${name}: ${message.subject}`);
  }
  console.log(`Wrote ${String(previews.length)} emails to ${OUTPUT_DIR}${target ? ` and sent each to ${target.label}` : ''}`);
}

void main();
