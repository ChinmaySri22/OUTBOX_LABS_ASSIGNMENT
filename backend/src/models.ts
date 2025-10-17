export interface AttachmentMeta {
  filename?: string;
  name?: string;
  contentType?: string;
  size?: number;
  contentId?: string;
}

export interface EmailDocument {
  id: string; // ES doc id
  account: string; // account id
  folder: string; // mailbox path, e.g., INBOX
  subject?: string;
  from?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  date?: string; // ISO
  messageId?: string;
  body_text?: string;
  body_html?: string;
  labels?: { name: string; confidence: number }[];
  attachments?: AttachmentMeta[];
  webhook_sent?: boolean;
}

export interface AccountConfig {
  id: string;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}

export interface AccountStatus {
  id: string;
  user: string;
  connected: boolean;
  lastIndexedAt?: string;
  lastError?: string;
}

export interface SearchParams {
  q?: string;
  account?: string;
  folder?: string;
  fromDate?: string;
  toDate?: string;
}



