import 'dotenv/config';
import { ingest } from '../src/rag.js';

async function main() {
  const docs = [
    { id: 'reachinbox', title: 'ReachInbox Outreach Playbook', content: 'If lead is interested, share meeting: https://cal.com/example', metadata: { product: 'ReachInbox', use: 'scheduling' } },
    { id: 'followup', title: 'Follow-up Best Practices', content: 'Be concise, propose 2-3 time slots, include a calendar link when possible.', metadata: { type: 'guide' } },
    { id: 'pricing', title: 'Pricing Summary', content: 'Starter $49, Pro $99. Offer a 7-day trial link on request.', metadata: { type: 'pricing' } }
  ];
  await ingest(docs);
  console.log('RAG docs seeded:', docs.map(d => d.id).join(', '));
}

main().catch((e) => { console.error(e); process.exit(1); });


