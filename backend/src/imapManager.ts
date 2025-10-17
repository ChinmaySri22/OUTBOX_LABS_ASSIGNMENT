import { ImapFlow, FetchMessageObject } from 'imapflow';
import { EventEmitter } from 'node:events';
import { logger } from './logger.js';
import { AccountConfig, EmailDocument } from './models.js';
import { htmlToText } from './utils/text.js';
import { indexEmail, updateLabelsAndWebhookFlag } from './esClient.js';
import { classifyEmail } from './classifier.js';
import { sendSlackInterested } from './integrations/slack.js';
import { sendWebhookInterested } from './integrations/webhook.js';

type AccountState = {
  config: AccountConfig;
  client?: ImapFlow;
  connected: boolean;
  lastIndexedAt?: string;
  reconnectAttempts: number;
};

export declare interface ImapManager {
  on(event: 'connected', listener: (accountId: string) => void): this;
  on(event: 'disconnected', listener: (accountId: string, err?: Error) => void): this;
  on(event: 'indexed', listener: (doc: EmailDocument) => void): this;
}

export class ImapManager extends EventEmitter {
  private accounts = new Map<string, AccountState>();

  addOrUpdateAccount(config: AccountConfig): void {
    const existing = this.accounts.get(config.id);
    this.accounts.set(config.id, {
      config,
      client: existing?.client,
      connected: existing?.connected ?? false,
      lastIndexedAt: existing?.lastIndexedAt,
      reconnectAttempts: 0
    });
    if (existing?.client) {
      // reconnect with new creds
      existing.client.close().catch(() => undefined);
    }
    this.connect(config.id).catch((err) => {
      logger.error({ err, account: config.id, host: config.host, port: config.port, secure: config.secure }, 'Initial connect failed');
    });
  }

  listStatus() {
    return Array.from(this.accounts.values()).map((s) => ({
      id: s.config.id,
      user: s.config.user,
      connected: s.connected,
      lastIndexedAt: s.lastIndexedAt
    }));
  }

  getClient(accountId: string): ImapFlow | undefined {
    return this.accounts.get(accountId)?.client;
  }

  private async connect(accountId: string): Promise<void> {
    const st = this.accounts.get(accountId);
    if (!st) throw new Error(`Unknown account ${accountId}`);
    // Normalize common IMAP port/secure mismatches
    let { host, port, secure } = st.config;
    if (port === 993 && !secure) {
      logger.warn({ account: accountId, host, port }, 'Normalizing IMAP config: port 993 implies secure=true');
      secure = true;
    }
    if (port === 143 && secure) {
      logger.warn({ account: accountId, host, port }, 'Normalizing IMAP config: port 143 implies secure=false');
      secure = false;
    }
    const client = new ImapFlow({
      host,
      port,
      secure,
      auth: { user: st.config.user, pass: st.config.pass },
      logger: false
    });
    st.client = client;

    client.on('error', (err: any) => {
      logger.error({ err, account: accountId }, 'IMAP error');
    });

    client.on('close', () => {
      st.connected = false;
      this.emit('disconnected', accountId);
      this.scheduleReconnect(accountId);
    });

    await client.connect();
    await client.mailboxOpen('INBOX', { readOnly: true });
    st.connected = true;
    st.reconnectAttempts = 0;
    logger.info(`Connected to IMAP account: ${st.config.user} — IDLE active`);
    this.emit('connected', accountId);

    // Start IDLE loop
    this.idleLoop(accountId).catch((err) => {
      logger.error({ err, account: accountId }, 'Idle loop crashed');
      client.close().catch(() => undefined);
    });
  }

  private scheduleReconnect(accountId: string) {
    const st = this.accounts.get(accountId);
    if (!st) return;
    st.reconnectAttempts += 1;
    const delay = Math.min(60000, 1000 * Math.pow(2, st.reconnectAttempts));
    setTimeout(() => {
      this.connect(accountId).catch((err) => {
        const cfg = this.accounts.get(accountId)?.config;
        logger.error({ err, account: accountId, host: cfg?.host, port: cfg?.port, secure: cfg?.secure }, 'Reconnect failed');
        this.scheduleReconnect(accountId);
      });
    }, delay + Math.floor(Math.random() * 500));
  }

  private async idleLoop(accountId: string) {
    const st = this.accounts.get(accountId);
    if (!st?.client) return;
    const client = st.client;

    // Listen for new mail and exists increments
    client.on('exists', async () => {
      // Fetch the latest message
      const lock = await client.getMailboxLock('INBOX');
      try {
        const status = client.mailbox;
        if (!status || !status.exists) return;
        const seq = status.exists; // last message sequence
        for await (const msg of client.fetch({ seq }, { source: false, envelope: true, bodyStructure: true, internalDate: true, bodyParts: [ '1', '2', 'TEXT', 'HTML' ] as any })) {
          await this.handleMessage(accountId, msg);
        }
      } catch (err) {
        logger.error({ err }, 'Failed to fetch on exists');
      } finally {
        lock.release();
      }
    });

    while (true) {
      try {
        await client.idle({
          // Gmail will close idle after ~29 minutes; keep it shorter
          timeout: 1000 * 60 * 15
        });
        await client.noop();
      } catch (err: any) {
        logger.warn({ err }, 'IDLE cycle error, retrying');
        if (!client.usable) break;
      }
    }
  }

  private async handleMessage(accountId: string, msg: FetchMessageObject): Promise<void> {
    const st = this.accounts.get(accountId);
    if (!st) return;
    const envelope = msg.envelope || {} as any;
    const from = envelope.from?.map((a: any) => a.address || a.name).join(', ');
    const to = envelope.to?.map((a: any) => a.address || a.name) || [];
    const dateIso = (msg.internalDate || new Date()).toISOString();

    // Attempt to read text and html parts
    let bodyText: string | undefined;
    let bodyHtml: string | undefined;
    try {
      const parts = await this.collectBodyParts(st.client!, msg.uid);
      bodyText = parts.text;
      bodyHtml = parts.html;
    } catch (err) {
      logger.warn({ err }, 'Failed to read body parts');
    }

    const doc: EmailDocument = {
      id: (msg.messageId as any) || `${accountId}:INBOX:${msg.uid}`,
      account: accountId,
      folder: 'INBOX',
      subject: envelope.subject,
      from,
      to,
      date: dateIso,
      messageId: (msg.messageId as any),
      body_text: bodyText || htmlToText(bodyHtml),
      body_html: bodyHtml,
      labels: undefined,
      attachments: (msg.bodyStructure?.childNodes || [])
        .filter((n: any) => n.disposition === 'attachment')
        .map((n: any) => ({ filename: n.parameters?.name, contentType: n.type, size: n.size }))
    };

    await indexEmail(doc);
    // classify and update labels
    const cls = await classifyEmail({ subject: doc.subject, body_text: doc.body_text, body_html: doc.body_html });
    await updateLabelsAndWebhookFlag(doc.id, [{ name: cls.label, confidence: cls.confidence }], false);
    if (cls.label === 'Interested') {
      await Promise.all([
        sendSlackInterested({ id: doc.id, account: accountId, subject: doc.subject, from: doc.from, confidence: cls.confidence, reasons: cls.reasons }),
        sendWebhookInterested({ id: doc.id, account: accountId, subject: doc.subject, label: cls.label, confidence: cls.confidence })
      ]);
      await updateLabelsAndWebhookFlag(doc.id, [{ name: cls.label, confidence: cls.confidence }], true);
    }
    st.lastIndexedAt = new Date().toISOString();
    logger.info(`Indexed email ${doc.id} account=${accountId} folder=INBOX`);
    this.emit('indexed', doc);
  }

  private async collectBodyParts(client: ImapFlow, uid: number): Promise<{ text?: string; html?: string; }> {
    let text: string | undefined;
    let html: string | undefined;
    for await (const data of client.fetch({ uid }, { source: true })) {
      const source = data.source?.toString('utf8') || '';
      // naive parse: try to find text/plain and text/html boundaries; imapflow can also fetch specific parts
      // For sprint 1 keep simple: prefer source as html->text fallback
      if (source.includes('<html')) html = source;
      if (!html) text = source;
    }
    return { text, html };
  }
}



