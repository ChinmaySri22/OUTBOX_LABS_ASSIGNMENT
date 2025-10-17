import fetch from 'node-fetch';

export async function sendSlackInterested(payload: { id: string; account: string; subject?: string; from?: string; confidence?: number; reasons?: string[] }) {
  const url = process.env.SLACK_WEBHOOK_URL;
  if (!url) return;
  const text = `Interested email: *${payload.subject || '(no subject)'}*\nFrom: ${payload.from || ''}\nAccount: ${payload.account}\nConfidence: ${payload.confidence?.toFixed(2)}\nId: ${payload.id}\nReasons: ${(payload.reasons || []).slice(0,3).join('; ')}`;
  await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text })
  });
}


