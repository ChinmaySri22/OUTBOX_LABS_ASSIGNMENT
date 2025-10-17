import 'dotenv/config';
import express from 'express';
import bodyParser from 'body-parser';
import { z } from 'zod';
import { logger } from './logger.js';
import { ensureEmailsIndex, getEmailById, searchEmails, searchByLabel, updateLabelsAndWebhookFlag } from './esClient.js';
import { postIngest, postQuery } from './rag.js';
import { sendSlackInterested } from './integrations/slack.js';
import { sendWebhookInterested } from './integrations/webhook.js';
import { ImapManager } from './imapManager.js';
import { SyncWorker } from './syncWorker.js';
import { AccountConfig } from './models.js';
import { fetchMailtrapMessages, fetchMailtrapBody } from './integrations/mailtrap.js';
import { indexEmail, updateLabelsAndWebhookFlag } from './esClient.js';
import { classifyEmail } from './classifier.js';

const app = express();
app.use(bodyParser.json({ limit: '1mb' }));

const manager = new ImapManager();
const syncWorker = new SyncWorker(manager);

// Bootstrap: ensure ES index and load accounts from env
(async () => {
  await ensureEmailsIndex();

  // Mailtrap API mode: when enabled, we skip IMAP entirely
  const useMailtrap = /^true$/i.test(process.env.USE_MAILTRAP_API || '') || (process.env.IMAP_ACCOUNTS_JSON || '').includes('mailtrap.io');
  if (useMailtrap) {
    const token = process.env.MAILTRAP_API_TOKEN || '';
    const accountId = process.env.MAILTRAP_ACCOUNT_ID || '';
    const inboxId = process.env.MAILTRAP_INBOX_ID || '';
    if (!token || !accountId || !inboxId) {
      logger.warn('Mailtrap mode enabled but MAILTRAP_API_TOKEN/ACCOUNT_ID/INBOX_ID not all set. Falling back to local sample ingestion.');
      // Fallback: ingest local samples so the UI works even without Mailtrap
      const { default: fs } = await import('node:fs');
      const { default: path } = await import('node:path');
      try {
        const p = path.join(process.cwd(), 'scripts', 'sample_emails.json');
        const raw = fs.readFileSync(p, 'utf8');
        const samples = JSON.parse(raw) as { id: string; subject: string; from: string; body: string; }[];
        for (const s of samples) {
          const doc = {
            id: `local:${s.id}`,
            account: 'acct_local',
            folder: 'INBOX',
            subject: s.subject,
            from: s.from,
            date: new Date().toISOString(),
            messageId: s.id,
            body_text: s.body,
            body_html: undefined,
            attachments: []
          } as any;
          await indexEmail(doc);
          const cls = await classifyEmail({ subject: doc.subject, body_text: doc.body_text, body_html: doc.body_html });
          await updateLabelsAndWebhookFlag(doc.id, [{ name: cls.label, confidence: cls.confidence }], cls.label === 'Interested');
        }
        logger.info('Local sample emails ingested');
      } catch (e) {
        logger.error({ err: e }, 'Failed to ingest local samples');
      }
    } else {
      logger.info('Starting Mailtrap API polling mode');
      const seen = new Set<string>();
      const poll = async () => {
        const msgs = await fetchMailtrapMessages({ accountId, inboxId, token, limit: 20 });
        for (const m of msgs) {
          const key = String(m.id);
          if (seen.has(key)) continue;
          seen.add(key);
          const body = await fetchMailtrapBody({ accountId, inboxId, messageId: key, token });
          const doc = {
            id: `mailtrap:${key}`,
            account: 'acct_mailtrap',
            folder: 'INBOX',
            subject: m.subject,
            from: m.from_email,
            to: undefined,
            date: m.created_at,
            messageId: key,
            body_text: body.text,
            body_html: body.html,
            labels: undefined,
            attachments: []
          };
          await indexEmail(doc as any);
          const cls = await classifyEmail({ subject: doc.subject, body_text: doc.body_text, body_html: doc.body_html });
          await updateLabelsAndWebhookFlag(doc.id, [{ name: cls.label, confidence: cls.confidence }], cls.label === 'Interested');
        }
      };
      setInterval(() => {
        poll().catch((err) => logger.error({ err }, 'Mailtrap poll failed'));
      }, 15000);
      // initial
      poll().catch((err) => logger.error({ err }, 'Mailtrap initial poll failed'));
    }
  } else {
    // IMAP mode
    const json = process.env.IMAP_ACCOUNTS_JSON;
    if (json) {
      try {
        const accounts = JSON.parse(json) as AccountConfig[];
        accounts.forEach((a) => {
          const isImaps = a.port === 993 && a.secure === true;
          const isStarttls = a.port === 143 && a.secure === false;
          if (!(isImaps || isStarttls)) {
            logger.warn({ id: a.id, host: a.host, port: a.port, secure: a.secure }, 'Suspicious IMAP config: expected 993+secure or 143+insecure');
          }
          if (/smtp/i.test(a.host)) {
            logger.error({ id: a.id, host: a.host }, 'Host appears to be SMTP, not IMAP');
          }
          manager.addOrUpdateAccount(a);
        });
      } catch (err) {
        logger.error({ err }, 'Failed to parse IMAP_ACCOUNTS_JSON');
      }
    }
  }
})();

app.post('/api/accounts', (req, res) => {
  const schema = z.object({
    id: z.string().optional(),
    host: z.string(),
    port: z.number(),
    secure: z.boolean(),
    user: z.string(),
    pass: z.string()
  });
  const parse = schema.safeParse(req.body);
  if (!parse.success) return res.status(400).json({ error: parse.error.message });
  const data = parse.data;
  const id = data.id || data.user;
  manager.addOrUpdateAccount({ ...data, id });
  res.json({ id });
});

// List configured accounts
app.get('/api/accounts', (req, res) => {
  res.json({ accounts: manager.listStatus() });
});

app.post('/api/sync/:accountId', async (req, res) => {
  const { accountId } = req.params;
  try {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const count = await syncWorker.backfill(accountId, since);
    res.json({ ok: true, indexed: count });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/emails/:id', async (req, res) => {
  const doc = await getEmailById(req.params.id);
  if (!doc) return res.status(404).json({ error: 'Not found' });
  res.json(doc);
});

app.get('/api/search', async (req, res) => {
  try {
    const hits = await searchEmails({
      q: (req.query.q as string) || undefined,
      account: (req.query.account as string) || undefined,
      folder: (req.query.folder as string) || undefined,
      fromDate: (req.query.fromDate as string) || undefined,
      toDate: (req.query.toDate as string) || undefined
    });
    res.json(hits);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/status', (req, res) => {
  res.json({ accounts: manager.listStatus() });
});

// Simple folders endpoint (INBOX for now; can be extended per account)
app.get('/api/folders', (req, res) => {
  const account = (req.query.account as string) || undefined;
  res.json({ account, folders: ['INBOX'] });
});

app.get('/api/emails', async (req, res) => {
  const label = (req.query.label as string) || undefined;
  try {
    if (label) {
      const hits = await searchByLabel(label);
      return res.json(hits);
    }
    const hits = await searchEmails({
      q: (req.query.q as string) || undefined,
      account: (req.query.account as string) || undefined,
      folder: (req.query.folder as string) || undefined,
      fromDate: (req.query.fromDate as string) || undefined,
      toDate: (req.query.toDate as string) || undefined
    });
    res.json(hits);
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/emails/:id/label', async (req, res) => {
  const schema = z.object({ name: z.string(), confidence: z.number().optional() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.message });
  const id = req.params.id;
  const { name, confidence } = parsed.data;
  try {
    await updateLabelsAndWebhookFlag(id, [{ name, confidence: confidence ?? 0.8 }], undefined);
    if (name === 'Interested') {
      const doc = await getEmailById(id);
      if (doc && !doc.webhook_sent) {
        await Promise.all([
          sendSlackInterested({ id: doc.id, account: doc.account, subject: doc.subject, from: doc.from, confidence: confidence ?? 0.8 }),
          sendWebhookInterested({ id: doc.id, account: doc.account, subject: doc.subject, label: name, confidence: confidence ?? 0.8 })
        ]);
        await updateLabelsAndWebhookFlag(id, [{ name, confidence: confidence ?? 0.8 }], true);
      }
    }
    res.json({ ok: true });
  } catch (err: any) {
    res.status(400).json({ error: err.message });
  }
});

app.get('/api/labels', (req, res) => {
  res.json({
    labels: [
      { name: 'Interested', examples: ['interested', 'available', 'move forward', 'proceed', 'schedule'] },
      { name: 'Meeting Booked', examples: ['calendar invite', 'zoom link', 'booked', 'scheduled', 'confirmed'] },
      { name: 'Not Interested', examples: ['not interested', 'decline', 'no longer', 'unsubscribe'] },
      { name: 'Spam', examples: ['loan', 'crypto', 'viagra', 'winner', 'free money'] },
      { name: 'Out of Office', examples: ['out of office', 'auto-reply', 'OOO', 'vacation'] }
    ]
  });
});

// RAG endpoints
app.post('/api/rag/ingest', postIngest);
app.post('/api/rag/query', postQuery);

const PORT = Number(process.env.PORT || 3000);
app.listen(PORT, () => {
  logger.info(`Server listening on http://localhost:${PORT}`);
});



