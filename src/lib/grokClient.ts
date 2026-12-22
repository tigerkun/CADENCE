const BASE_URL = 'https://api.x.ai/v1';

export interface GrokMessage { role: 'system' | 'user' | 'assistant'; content: string; }

export interface GrokChatOptions {
  model?: string;
  messages: GrokMessage[];
  temperature?: number;
  maxTokens?: number;
}

export interface GrokChatResponse {
  model: string;
  content: string;
  provider: 'grok';
}

function getApiKey(): string {
  return (process.env.XAI_API_KEY || '').trim();
}

export function isGrokConfigured(): boolean {
  return Boolean(getApiKey());
}

/**
 * Grok chat completion via the OpenAI-compatible https://api.x.ai/v1 endpoint.
 * Throws on non-2xx or missing key. Callers handle fallback.
 */
export async function grokChat(opts: GrokChatOptions): Promise<GrokChatResponse> {
  const apiKey = getApiKey();
  if (!apiKey) throw new Error('GROK not configured: XAI_API_KEY is empty');
  const model = opts.model ?? 'grok-3';
  const res = await fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: opts.messages,
      temperature: opts.temperature ?? 0.2,
      max_tokens: opts.maxTokens ?? 512,
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Grok chat ${res.status}: ${text.slice(0, 200)}`);
  }
  const data = await res.json() as {
    model?: string;
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content ?? '';
  return { model: data.model ?? model, content, provider: 'grok' };
}
