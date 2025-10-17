import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { ensureEmailsIndex, indexEmail, updateLabelsAndWebhookFlag } from '../src/esClient.js';
import { classifyEmail } from '../src/classifier.js';
import { sendSlackInterested } from '../src/integrations/slack.js';
import { sendWebhookInterested } from '../src/integrations/webhook.js';

async function main() {
  await ensureEmailsIndex();
  const file = path.join(process.cwd(), 'scripts', 'sample_emails.json');
  const samples = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const s of samples) {
    const doc = {
      id: `sample:${s.id}`,
      account: 'samples',
      folder: 'INBOX',
      subject: s.subject,
      from: s.from,
      to: [],
      date: new Date().toISOString(),
      messageId: `sample-${s.id}`,
      body_text: s.body,
      body_html: undefined,
      attachments: []
    };
    await indexEmail(doc);
    const cls = await classifyEmail({ subject: doc.subject, body_text: doc.body_text, body_html: doc.body_html });
    await updateLabelsAndWebhookFlag(doc.id, [{ name: cls.label, confidence: cls.confidence }], false);
    if (cls.label === 'Interested') {
      await Promise.all([
        sendSlackInterested({ id: doc.id, account: doc.account, subject: doc.subject, from: doc.from, confidence: cls.confidence, reasons: cls.reasons }),
        sendWebhookInterested({ id: doc.id, account: doc.account, subject: doc.subject, label: cls.label, confidence: cls.confidence })
      ]);
      await updateLabelsAndWebhookFlag(doc.id, [{ name: cls.label, confidence: cls.confidence }], true);
    }
    console.log(`Sample indexed ${doc.id} label=${cls.label} conf=${cls.confidence.toFixed(2)}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});


