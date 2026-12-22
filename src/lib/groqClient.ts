const BASE_URL = 'https://api.groq.com/openai/v1';

export interface GroqMessage { role: 'system' | 'user' | 'assistant'; content: string; }

export interface GroqChatOptions {
  model?: string;
  messages: GroqMessage[];
  temperature?: number;
  maxTokens?: number;
}

export interface GroqChatResponse {
  model: string;
  content: string;
  provider: 'groq';
}

function getApiKey(): string {
  return (process.env.GROQ_API_KEY || '').trim();
}

export function isGroqConfigured(): boolean {
  return Boolean(getApiKey());
}

/**
 * Grok-style chat completion via https://api.groq.com/openai/v1/chat/completions.
 * Throws on non-2xx or missing key. Callers handle fallback.
 */
export async function groqChat(opts: GroqChatOptions): Promise<GroqChatResponse> {
  const apiKey = getApiKey();
  if (!apiKey) throw new Error('Groq not configured: GROQ_API_KEY is empty');
  const model = opts.model ?? 'gpt-oss-20b';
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
    throw new Error(`Groq chat ${res.status}: ${text.slice(0, 200)}`);
  }
  const data = await res.json() as {
    model?: string;
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = data.choices?.[0]?.message?.content ?? '';
  return { model: data.model ?? model, content, provider: 'groq' };
}

/**
 * Groq Whisper STT via https://api.groq.com/openai/v1/audio/transcriptions.
 * Returns the transcribed text. Throws on non-2xx or missing key.
 */
export interface GroqSttOptions {
  file: File;
  model?: string;
  language?: string;
}

export async function groqTranscribe(opts: GroqSttOptions): Promise<string> {
  const apiKey = getApiKey();
  if (!apiKey) throw new Error('Groq not configured: GROQ_API_KEY is empty');
  const form = new FormData();
  form.append('file', opts.file);
  form.append('model', opts.model ?? 'whisper-large-v3');
  if (opts.language) form.append('language', opts.language);
  const res = await fetch(`${BASE_URL}/audio/transcriptions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Groq transcribe ${res.status}: ${text.slice(0, 200)}`);
  }
  const data = await res.json() as { text?: string };
  return data.text ?? '';
}
