import { Client } from '@elastic/elasticsearch';
import { logger } from './logger.js';
import { EmailDocument, SearchParams } from './models.js';

const ES_HOST = process.env.ES_HOST || 'http://localhost:9200';
export const ES_INDEX = 'emails';

export const es = new Client({ node: ES_HOST });

export async function ensureEmailsIndex(): Promise<void> {
  const exists = await es.indices.exists({ index: ES_INDEX });
  if (!exists) {
    logger.info({ index: ES_INDEX }, 'Creating emails index');
    await es.indices.create({
      index: ES_INDEX,
      settings: {
        number_of_shards: 1,
        number_of_replicas: 0
      },
      mappings: {
        properties: {
          id: { type: 'keyword' },
          account: { type: 'keyword' },
          folder: { type: 'keyword' },
          subject: {
            type: 'text',
            fields: { keyword: { type: 'keyword', ignore_above: 256 } }
          },
          from: { type: 'keyword' },
          to: { type: 'keyword' },
          cc: { type: 'keyword' },
          bcc: { type: 'keyword' },
          date: { type: 'date' },
          messageId: { type: 'keyword' },
          body_text: { type: 'text' },
          body_html: { type: 'text' },
          labels: {
            type: 'nested',
            properties: {
              name: { type: 'keyword' },
              confidence: { type: 'float' }
            }
          },
          webhook_sent: { type: 'boolean' },
          attachments: {
            type: 'nested',
            properties: {
              filename: { type: 'keyword' },
              name: { type: 'keyword' },
              contentType: { type: 'keyword' },
              size: { type: 'long' },
              contentId: { type: 'keyword' }
            }
          }
        }
      }
    });
  }
}

export async function indexEmail(doc: EmailDocument): Promise<void> {
  await es.index({ index: ES_INDEX, id: doc.id, document: doc, refresh: 'false' });
}

export async function getEmailById(id: string): Promise<EmailDocument | null> {
  try {
    const res = await es.get<EmailDocument>({ index: ES_INDEX, id });
    return (res as any)._source as EmailDocument;
  } catch (err: any) {
    if (err?.meta?.statusCode === 404) return null;
    throw err;
  }
}

export async function searchEmails(params: SearchParams): Promise<any> {
  const { q, account, folder, fromDate, toDate } = params;
  const mustQuery = q ? [{ query_string: { query: q } }] : [];
  const filters: any[] = [];
  if (account) filters.push({ term: { account } });
  if (folder) filters.push({ term: { folder } });
  if (fromDate || toDate) {
    const range: any = {};
    if (fromDate) range.gte = fromDate;
    if (toDate) range.lte = toDate;
    filters.push({ range: { date: range } });
  }
  const body = {
    query: {
      bool: {
        must: mustQuery,
        filter: filters
      }
    },
    size: 50
  };
  const res = await es.search({ index: ES_INDEX, body } as any);
  return res.hits;
}

export async function updateLabelsAndWebhookFlag(id: string, labels: { name: string; confidence: number }[], webhookSent?: boolean) {
  const scriptLines = [
    'ctx._source.labels = params.labels;'
  ];
  if (typeof webhookSent === 'boolean') {
    scriptLines.push('ctx._source.webhook_sent = params.webhook_sent;');
  }
  await es.update({
    index: ES_INDEX,
    id,
    script: {
      source: scriptLines.join(' '),
      lang: 'painless',
      params: { labels, webhook_sent: webhookSent }
    },
    refresh: 'true'
  });
}

export async function searchByLabel(labelName: string, size = 50) {
  const body = {
    query: {
      nested: {
        path: 'labels',
        query: { term: { 'labels.name': labelName } }
      }
    },
    size
  };
  const res = await es.search({ index: ES_INDEX, body } as any);
  return res.hits;
}



