import React, { useEffect, useMemo, useState } from 'react';

type Hit = { _id: string; _source: any };

async function api(path: string, init?: RequestInit) {
  const r = await fetch(path, init);
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

export default function App() {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [selected, setSelected] = useState<any>(null);
  const [accounts, setAccounts] = useState<{ id: string; user: string }[]>([]);
  const [account, setAccount] = useState<string>('');
  const [folder, setFolder] = useState<string>('INBOX');
  const [suggestions, setSuggestions] = useState<any>(null);

  useEffect(() => {
    api('/api/status').then((d) => setAccounts(d.accounts));
  }, []);

  const doSearch = async () => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (account) params.set('account', account);
    if (folder) params.set('folder', folder);
    const data = await api(`/api/search?${params.toString()}`);
    setHits(data.hits || data);
  };

  const openEmail = async (id: string) => {
    const doc = await api(`/api/emails/${encodeURIComponent(id)}`);
    setSelected(doc);
    setSuggestions(null);
  };

  const relabel = async (id: string, name: string) => {
    await api(`/api/emails/${encodeURIComponent(id)}/label`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name })
    });
    await openEmail(id);
  };

  const loadReplies = async (id: string) => {
    const res = await api('/api/rag/query', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ emailId: id, k: 3 }) });
    setSuggestions(res);
  };

  useEffect(() => { doSearch(); }, []);

  return (
    <div className="p-4 max-w-6xl mx-auto">
      <h1 className="text-2xl font-semibold mb-4">Inbox</h1>
      <div className="flex gap-2 mb-4">
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search..." className="border px-3 py-2 rounded w-full" />
        <select value={account} onChange={e => setAccount(e.target.value)} className="border px-2 py-2 rounded">
          <option value="">All Accounts</option>
          {accounts.map(a => <option key={a.id} value={a.id}>{a.user || a.id}</option>)}
        </select>
        <select value={folder} onChange={e => setFolder(e.target.value)} className="border px-2 py-2 rounded">
          <option value="INBOX">INBOX</option>
        </select>
        <button onClick={doSearch} className="bg-blue-600 text-white px-4 py-2 rounded">Search</button>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className="bg-white border rounded">
          <table className="w-full text-sm">
            <thead className="bg-gray-100">
              <tr>
                <th className="text-left p-2">Date</th>
                <th className="text-left p-2">From</th>
                <th className="text-left p-2">Subject</th>
                <th className="text-left p-2">Label</th>
              </tr>
            </thead>
            <tbody>
              {hits.map((h) => (
                <tr key={h._id} className="border-t hover:bg-gray-50 cursor-pointer" onClick={() => openEmail(h._id)}>
                  <td className="p-2">{h._source.date?.slice(0,10)}</td>
                  <td className="p-2">{h._source.from}</td>
                  <td className="p-2">{h._source.subject}</td>
                  <td className="p-2">{h._source.labels?.[0]?.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="bg-white border rounded p-3">
          {selected ? (
            <div>
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold">{selected.subject}</h2>
                <select className="border px-2 py-1 rounded" value={selected.labels?.[0]?.name || ''} onChange={(e) => relabel(selected.id, e.target.value)}>
                  {['','Interested','Meeting Booked','Not Interested','Spam','Out of Office'].map(l => <option key={l} value={l}>{l || 'Set Label'}</option>)}
                </select>
              </div>
              <div className="text-sm text-gray-600 mb-2">From: {selected.from} · {selected.date?.slice(0,10)}</div>
              <div className="prose max-w-none whitespace-pre-wrap text-sm border-t pt-2">{selected.body_text || '(no body)'}</div>
              <div className="mt-3">
                <button className="bg-emerald-600 text-white px-3 py-1 rounded" onClick={() => loadReplies(selected.id)}>Get AI Replies</button>
              </div>
              {suggestions && (
                <div className="mt-3 space-y-3">
                  {suggestions.suggestions?.replies?.map((r: any, i: number) => (
                    <div key={i} className="border rounded p-2">
                      <div className="text-sm whitespace-pre-wrap">{r.text}</div>
                      {r.sources && <div className="text-xs text-gray-500 mt-1">Sources: {r.sources.join(', ')}</div>}
                    </div>
                  ))}
                  {!suggestions.suggestions && (
                    <div className="text-sm text-gray-600">No suggestions returned.</div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="text-gray-500">Select an email to view details</div>
          )}
        </div>
      </div>
    </div>
  );
}


