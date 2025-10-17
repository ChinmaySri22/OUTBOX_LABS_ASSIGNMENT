import fetch from 'node-fetch';
import { logger } from '../logger.js';

// Default to Sandbox API base; can be overridden via env
const BASE_URL = process.env.MAILTRAP_BASE_URL || 'https://sandbox.api.mailtrap.io';

export type MailtrapMessage = {
  id: number | string;
  subject?: string;
  from_email?: string;
  created_at?: string;
};

export async function fetchMailtrapMessages(params: { accountId: string; inboxId: string; token: string; limit?: number; }): Promise<MailtrapMessage[]> {
  const { accountId, inboxId, token, limit = 20 } = params;
  const url = `${BASE_URL}/api/accounts/${accountId}/inboxes/${inboxId}/messages?per_page=${limit}`;
  try {
    const r = await fetch(url, {
      headers: {
        'Authorization': `Bearer ${token}`,
        'Api-Token': token
      }
    });
    if (!r.ok) {
      const text = await r.text().catch(() => '');
      throw new Error(`Mailtrap list messages failed ${r.status} ${text}`);
    }
    const data: any = await r.json();
    if (Array.isArray(data)) return data as MailtrapMessage[];
    if (Array.isArray(data?.data)) return data.data as MailtrapMessage[];
    return [];
  } catch (err) {
    logger.error({ err }, 'Mailtrap fetch messages error');
    return [];
  }
}

export async function fetchMailtrapBody(params: { accountId: string; inboxId: string; messageId: string | number; token: string; preferHtml?: boolean; }): Promise<{ html?: string; text?: string; }>
{
  const { accountId, inboxId, messageId, token, preferHtml = true } = params;
  const htmlUrl = `${BASE_URL}/api/accounts/${accountId}/inboxes/${inboxId}/messages/${messageId}/body.html`;
  const textUrl = `${BASE_URL}/api/accounts/${accountId}/inboxes/${inboxId}/messages/${messageId}/body.txt`;
  const headers = { 'Authorization': `Bearer ${token}`, 'Api-Token': token } as any;
  try {
    if (preferHtml) {
      const hr = await fetch(htmlUrl, { headers });
      if (hr.ok) {
        const html = await hr.text();
        return { html };
      }
    }
  } catch {}
  try {
    const tr = await fetch(textUrl, { headers });
    if (tr.ok) {
      const text = await tr.text();
      return { text };
    }
  } catch {}
  return {};
}


