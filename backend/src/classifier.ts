import fetch from 'node-fetch';
import { EmailDocument } from './models.js';

export type Classification = { label: string; confidence: number; reasons: string[] };

const LABELS = [
  'Interested',
  'Meeting Booked',
  'Not Interested',
  'Spam',
  'Out of Office'
] as const;

const RULES: { name: typeof LABELS[number]; patterns: RegExp[]; weight: number }[] = [
  { name: 'Interested', patterns: [/\binterview\b/i, /\bshortlist\b/i, /\binterested\b/i, /\bavailable\b/i, /move forward/i, /\bschedule\b/i, /proceed/i], weight: 5 },
  { name: 'Meeting Booked', patterns: [/calendar invite/i, /google meet/i, /zoom link/i, /\bbooked\b/i, /\bscheduled?\b/i, /confirmed/i], weight: 6 },
  { name: 'Not Interested', patterns: [/not interested/i, /\bdecline\b/i, /no longer/i, /reject/i, /unsubscribe/i], weight: 6 },
  { name: 'Spam', patterns: [/loan/i, /crypto/i, /viagra/i, /winner/i, /free money/i, /bitcoin/i], weight: 7 },
  { name: 'Out of Office', patterns: [/out of office/i, /auto[- ]?reply/i, /\bOOO\b/i, /vacation/i, /away until/i], weight: 7 }
];

const THRESHOLD = 0.6;

export async function classifyEmail(email: Pick<EmailDocument, 'subject' | 'body_text' | 'body_html'>): Promise<Classification> {
  const corpus = `${email.subject || ''}\n${email.body_text || ''}\n${email.body_html || ''}`;
  const scores = new Map<string, number>();
  const reasons: string[] = [];
  for (const rule of RULES) {
    let score = 0;
    for (const re of rule.patterns) {
      if (re.test(corpus)) {
        score += rule.weight;
        reasons.push(`${rule.name}: matched ${re.toString()}`);
      }
    }
    if (score > 0) scores.set(rule.name, score);
  }
  let top: { name: string; score: number } = { name: 'Interested', score: 0 };
  for (const [name, score] of scores) {
    if (score > top.score) top = { name, score };
  }
  const confidence = Math.min(1, top.score / 10);
  if (confidence >= THRESHOLD && top.score > 0) {
    return { label: top.name, confidence, reasons };
  }
  const llm = await llmClassify(email);
  return llm;
}

async function llmClassify(email: Pick<EmailDocument, 'subject' | 'body_text' | 'body_html'>): Promise<Classification> {
  const apiUrl = process.env.LLM_API_URL || 'https://openrouter.ai/api/v1/chat/completions';
  const apiKey = process.env.OPENROUTER_API_KEY || '';
  const model = process.env.LLM_MODEL || 'openai/gpt-oss-20b:free';
  const prompt = `Classify the email into one of: Interested, Meeting Booked, Not Interested, Spam, Out of Office. Return strict JSON {"label":"…","confidence":0..1,"reasons":["…"]}.\nSubject: ${email.subject}\nBody: ${email.body_text || email.body_html || ''}`;
  try {
    const r = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Authorization': apiKey ? `Bearer ${apiKey}` : '',
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://local.dev',
        'X-Title': 'IMAP-ES-Backend'
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }]
      })
    });
    const data: any = await r.json();
    const text = data?.choices?.[0]?.message?.content || '';
    const parsed = safeJsonFromText(text);
    if (parsed && typeof parsed.label === 'string' && typeof parsed.confidence === 'number') {
      return { label: parsed.label, confidence: parsed.confidence, reasons: parsed.reasons || ['llm'] };
    }
  } catch (e) {
    // fallthrough to default
  }
  return { label: 'Not Interested', confidence: 0.5, reasons: ['fallback'] };
}

function safeJsonFromText(s: string): any | null {
  try {
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start >= 0 && end > start) {
      const json = s.slice(start, end + 1);
      return JSON.parse(json);
    }
    return JSON.parse(s);
  } catch {
    return null;
  }
}


