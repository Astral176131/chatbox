import type { AssistantStructuredMessage, PortalContextPayload, SessionUser } from '@chatbox/shared';

let currentCsrfToken = '';

export function setCsrfToken(token: string) {
  currentCsrfToken = token;
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(currentCsrfToken ? { 'x-csrf-token': currentCsrfToken } : {}),
    ...((options.headers as Record<string, string>) || {}),
  };

  const res = await fetch(url, {
    ...options,
    credentials: 'same-origin',
    headers,
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    throw new Error(errBody.error || `Request failed with status ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export interface MeResponse {
  user: SessionUser;
  csrfToken: string;
  allowedCentres: Array<{ code: string; name: string; city: string }>;
  datasetTag: 'DEMO' | 'REAL';
  asOfDate: string;
}

/**
 * Streams chat answer via Server-Sent Events (`POST /api/chat/stream`, G1-4).
 */
export async function streamChatMessage(params: {
  message: string;
  conversationId: string | null;
  explicitIntentOverride?: string | null;
  context: PortalContextPayload;
  onToken: (delta: string) => void;
  onComplete: (finalMsg: AssistantStructuredMessage) => void;
}): Promise<void> {
  const res = await fetch('/api/chat/stream', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'x-csrf-token': currentCsrfToken,
    },
    body: JSON.stringify({
      message: params.message,
      conversationId: params.conversationId,
      explicitIntentOverride: params.explicitIntentOverride ?? null,
      context: params.context,
    }),
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
    throw new Error(errBody.error || `Chat stream failed (${res.status})`);
  }

  const reader = res.body?.getReader();
  if (!reader) throw new Error('Streaming response body unavailable');

  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() ?? '';

    for (const block of blocks) {
      const lines = block.split('\n');
      let eventType = 'message';
      let dataLine = '';
      for (const line of lines) {
        if (line.startsWith('event: ')) eventType = line.slice(7).trim();
        else if (line.startsWith('data: ')) dataLine += line.slice(6);
      }
      if (!dataLine) continue;
      const parsed = JSON.parse(dataLine);
      if (eventType === 'token' && parsed.delta) {
        params.onToken(parsed.delta);
      } else if (eventType === 'complete') {
        params.onComplete(parsed as AssistantStructuredMessage);
      }
    }
  }
}
