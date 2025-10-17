import fetch from 'node-fetch';

export async function sendWebhookInterested(payload: { id: string; account: string; subject?: string; label: string; confidence?: number }) {
  const url = process.env.WEBHOOK_TARGET_URL;
  if (!url) return;
  await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
}


