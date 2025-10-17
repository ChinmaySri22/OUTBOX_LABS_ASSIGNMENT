import pg from 'pg';
const { Pool } = pg;
import fetch from 'node-fetch';
import { getEmailById } from './esClient.js';
import { logger } from './logger.js';
import { Request, Response } from 'express';

const PG_HOST = process.env.PG_HOST || 'localhost';
const PG_USER = process.env.PG_USER || 'rag_user';
const PG_PASS = process.env.PG_PASS || 'example';
const PG_DB = process.env.PG_DB || 'rag_db';
const PG_PORT = Number(process.env.PG_PORT || 5432);

export const pool = new Pool({ host: PG_HOST, user: PG_USER, password: PG_PASS, database: PG_DB, port: PG_PORT });

export async function ensureSchema() {
  await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
  await pool.query(`CREATE TABLE IF NOT EXISTS rag_docs (
    id TEXT PRIMARY KEY,
    title TEXT,
    content TEXT,
    metadata JSONB,
    embedding vector(384)
  )`);
}

function hashEmbed(text: string, dim = 384): number[] {
  const vec = new Array(dim).fill(0);
  let i = 0;
  for (const ch of text) {
    vec[i % dim] += ch.charCodeAt(0) / 255;
    i++;
  }
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1;
  return vec.map((v) => v / norm);
}

export async function embed(text: string): Promise<number[]> {
  const url = process.env.EMBEDDING_API_URL;
  const model = process.env.EMBEDDING_MODEL || 'openai/text-embedding-3-small';
  const key = process.env.OPENROUTER_API_KEY;
  if (!url || !key) return hashEmbed(text);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${key}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ model, input: text })
    });
    const data: any = await r.json();
    const vec: number[] = data?.data?.[0]?.embedding;
    if (Array.isArray(vec)) return vec;
  } catch (e) {
    logger.warn({ e }, 'embedding fallback');
  }
  return hashEmbed(text);
}

export async function ingest(docs: { id?: string; title: string; content: string; metadata?: any }[]) {
  await ensureSchema();
  for (const d of docs) {
    const id = d.id || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const v = await embed(`${d.title}\n${d.content}`);
    await pool.query(
      'INSERT INTO rag_docs(id, title, content, metadata, embedding) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO UPDATE SET title=$2, content=$3, metadata=$4, embedding=$5',
      [id, d.title, d.content, d.metadata || {}, `[${v.join(',')}]`]
    );
  }
}

export async function queryByEmail(emailId: string, k = 3) {
  await ensureSchema();
  const email = await getEmailById(emailId);
  if (!email) throw new Error('email not found');
  const text = `${email.subject || ''}\n${email.body_text || email.body_html || ''}`;
  const v = await embed(text);
  const res = await pool.query(
    'SELECT id, title, content, metadata, 1 - (embedding <#> $1) AS similarity FROM rag_docs ORDER BY embedding <#> $1 LIMIT $2',
    [`[${v.join(',')}]`, k]
  );
  return { email, docs: res.rows };
}

export async function suggestReplies(email: any, docs: any[]) {
  const url = process.env.LLM_API_URL || 'https://openrouter.ai/api/v1/chat/completions';
  const key = process.env.OPENROUTER_API_KEY || '';
  const model = process.env.LLM_MODEL || 'openai/gpt-oss-20b:free';
  const context = docs.map((d, i) => `Doc ${i + 1} (${d.id}): ${d.title}\n${d.content}`).join('\n\n');
  const prompt = `You are an SDR assistant. Using the context docs, draft 3 concise email replies. Include a calendar link if present in context. Return strict JSON {"replies":[{"text":"...","sources":["docId"]}]}.\nEmail Subject: ${email.subject}\nEmail Body: ${email.body_text || email.body_html || ''}\n\nContext:\n${context}`;
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Authorization': key ? `Bearer ${key}` : '', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }] })
    });
    const data: any = await r.json();
    const text = data?.choices?.[0]?.message?.content || '';
    const json = safeJson(text);
    if (json?.replies) return json;
  } catch (e) {
    // ignore
  }
  return { replies: docs.slice(0, 3).map((d: any) => ({ text: `Thanks for your interest. You can book a time here: ${d.content.match(/https?:\/\/\S+/)?.[0] || ''}`, sources: [d.id] })) };
}

function safeJson(s: string): any | null {
  try {
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(s.slice(start, end + 1));
    return JSON.parse(s);
  } catch { return null; }
}

// Express handlers
export async function postIngest(req: Request, res: Response) {
  try {
    const docs = Array.isArray(req.body) ? req.body : [req.body];
    await ingest(docs as any);
    res.json({ ok: true, count: docs.length });
  } catch (e: any) {
    res.status(400).json({ error: e.message });
  }
}

export async function postQuery(req: Request, res: Response) {
  try {
    const { emailId, k } = req.body || {};
    const { email, docs } = await queryByEmail(emailId, k || 3);
    const suggestions = await suggestReplies(email, docs);
    res.json({ emailId, suggestions, docs });
  } catch (e: any) {
    res.status(400).json({ error: e.message });
  }
}


