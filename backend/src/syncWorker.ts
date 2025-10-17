import { ImapManager } from './imapManager.js';
import { logger } from './logger.js';
import { htmlToText } from './utils/text.js';
import { indexEmail, updateLabelsAndWebhookFlag } from './esClient.js';
import { classifyEmail } from './classifier.js';
import { sendSlackInterested } from './integrations/slack.js';
import { sendWebhookInterested } from './integrations/webhook.js';

export class SyncWorker {
  constructor(private manager: ImapManager) {}

  async backfill(accountId: string, sinceDate: Date): Promise<number> {
    const client = this.manager.getClient(accountId);
    if (!client) throw new Error('Account not connected');
    const lock = await client.getMailboxLock('INBOX');
    let count = 0;
    try {
      const uids = await client.search({ since: sinceDate });
      for (const uid of uids) {
        for await (const msg of client.fetch({ uid }, { envelope: true, internalDate: true, bodyStructure: true, source: true })) {
          const envelope = msg.envelope || {} as any;
          const from = envelope.from?.map((a: any) => a.address || a.name).join(', ');
          const to = envelope.to?.map((a: any) => a.address || a.name) || [];
          const dateIso = (msg.internalDate || new Date()).toISOString();
          const source = msg.source?.toString('utf8') || '';
          const bodyHtml = source.includes('<html') ? source : undefined;
          const bodyText = bodyHtml ? htmlToText(bodyHtml) : source;
          const doc = {
            id: (msg.messageId as any) || `${accountId}:INBOX:${msg.uid}`,
            account: accountId,
            folder: 'INBOX',
            subject: envelope.subject,
            from,
            to,
            date: dateIso,
            messageId: (msg.messageId as any),
            body_text: bodyText,
            body_html: bodyHtml,
            labels: undefined,
            attachments: (msg.bodyStructure?.childNodes || [])
              .filter((n: any) => n.disposition === 'attachment')
              .map((n: any) => ({ filename: n.parameters?.name, contentType: n.type, size: n.size }))
          };
          await indexEmail(doc as any);
          const cls = await classifyEmail({ subject: doc.subject, body_text: doc.body_text, body_html: doc.body_html });
          await updateLabelsAndWebhookFlag(doc.id, [{ name: cls.label, confidence: cls.confidence }], false);
          if (cls.label === 'Interested') {
            await Promise.all([
              sendSlackInterested({ id: doc.id, account: accountId, subject: doc.subject, from: doc.from, confidence: cls.confidence, reasons: cls.reasons }),
              sendWebhookInterested({ id: doc.id, account: accountId, subject: doc.subject, label: cls.label, confidence: cls.confidence })
            ]);
            await updateLabelsAndWebhookFlag(doc.id, [{ name: cls.label, confidence: cls.confidence }], true);
          }
          logger.info(`Indexed email ${doc.id} account=${accountId} folder=INBOX`);
          count += 1;
        }
      }
    } finally {
      lock.release();
    }
    return count;
  }
}



