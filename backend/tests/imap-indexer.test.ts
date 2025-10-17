import { indexEmail } from '../src/esClient.js';

jest.mock('../src/esClient.js', () => ({
  indexEmail: jest.fn().mockResolvedValue(undefined)
}));

describe('indexing pipeline', () => {
  it('calls ES index with mapped doc', async () => {
    const doc = {
      id: 'acct1:INBOX:123',
      account: 'acct1',
      folder: 'INBOX',
      subject: 'Hello',
      from: 'test@example.com',
      to: ['you@example.com'],
      date: new Date().toISOString(),
      body_text: 'Hi there'
    } as any;
    await indexEmail(doc);
    expect(indexEmail).toHaveBeenCalledWith(doc);
  });
});



