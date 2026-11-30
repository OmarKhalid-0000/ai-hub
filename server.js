const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

const API_KEY = process.env.SOVEREIGNEG_API_KEY || process.env.SOVEREIGN_API_KEY;
const BASE_URL = (process.env.SOVEREIGNEG_BASE_URL || '').replace(/\/+$/, '');

// مفتاح البحث (يفضل وضعه في .env تحت اسم SEARCH_API_KEY)
const SEARCH_API_KEY = process.env.SEARCH_API_KEY || 'sk-eafead34c20076e57ea76c950f251ab1';
const SEARCH_BASE_URL = (process.env.SEARCH_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
const SEARCH_MODEL = process.env.SEARCH_MODEL || 'deepseek-chat';

const MODEL_MAP = {
  chatgpt: 'gpt-6.2-sol',
  gemini: 'gemini-4-argon',
  claude: 'claude-sonnet-5.5',
  deepseek: 'deepseek-v4.1-flash-1017',
  grok: 'grok-4.7',
  copilot: 'GPT‑5.6'
};

const searchCache = new Map();

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.static(__dirname));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/health', (req, res) => {
  res.json({
    ok: true,
    configured: Boolean(API_KEY && BASE_URL),
    webSearchConfigured: Boolean(SEARCH_API_KEY)
  });
});

async function searchWeb(query) {
  if (!SEARCH_API_KEY) {
    throw new Error('Missing SEARCH_API_KEY on server');
  }

  const key = query.trim().toLowerCase();
  const cached = searchCache.get(key);
  if (cached && Date.now() - cached.ts < 5 * 60 * 1000) {
    return cached.text;
  }

  // جلب نتائج البحث الحية من DuckDuckGo بدون الحاجة لمفتاح خارجي إضافي
  const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  const ddgRes = await fetch(ddgUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
    }
  });

  if (!ddgRes.ok) {
    throw new Error(`Web search failed (HTTP ${ddgRes.status})`);
  }

  const html = await ddgRes.text();
  const snippets = [];
  const regex = /<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = regex.exec(html)) && snippets.length < 5) {
    const clean = match[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (clean) snippets.push(`[${snippets.length + 1}] ${clean}`);
  }

  const rawResults = snippets.join('\n\n');
  if (!rawResults) return '';

  // تنقيح وتلخيص النتائج عبر مفتاح DeepSeek قبل تمريرها لبقية النماذج
  const summaryRes = await fetch(`${SEARCH_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${SEARCH_API_KEY}`
    },
    body: JSON.stringify({
      model: SEARCH_MODEL,
      temperature: 0.2,
      messages: [
        {
          role: 'system',
          content: 'لخّص الحقائق والأرقام والتواريخ الحديثة من نتائج البحث التالية بدقة وبدون إضافة أي معلومات غير موجودة في النص.'
        },
        {
          role: 'user',
          content: `السؤال: ${query}\n\nنتائج البحث:\n${rawResults}`
        }
      ]
    })
  });

  const summaryData = await summaryRes.json().catch(() => ({}));
  const formatted = summaryRes.ok
    ? (summaryData?.choices?.[0]?.message?.content || rawResults)
    : rawResults;

  searchCache.set(key, { ts: Date.now(), text: formatted });
  return formatted;
}

function normalizeMessages({ messages, prompt, history, webContext }) {
  let baseMessages = [];

  if (Array.isArray(messages) && messages.length > 0) {
    baseMessages = messages.map(m => ({ ...m }));
  } else {
    if (Array.isArray(history)) {
      for (const h of history) {
        if (h?.prompt) baseMessages.push({ role: 'user', content: h.prompt });
        if (h?.answer) baseMessages.push({ role: 'assistant', content: h.answer });
      }
    }
    if (typeof prompt === 'string' && prompt.trim()) {
      baseMessages.push({ role: 'user', content: prompt.trim() });
    }
  }

  if (!webContext || baseMessages.length === 0) {
    return baseMessages;
  }

  for (let i = baseMessages.length - 1; i >= 0; i--) {
    if (baseMessages[i].role === 'user') {
      const originalUserText =
        typeof baseMessages[i].content === 'string'
          ? baseMessages[i].content
          : JSON.stringify(baseMessages[i].content);

      baseMessages[i] = {
        ...baseMessages[i],
        content:
          `استخدم المعلومات الحديثة التالية المستخرجة من الإنترنت للإجابة بدقة:\n\n` +
          `${webContext}\n\n` +
          `سؤال المستخدم:\n${originalUserText}`
      };
      break;
    }
  }

  return baseMessages;
}

app.post('/api/chat', async (req, res) => {
  try {
    if (!API_KEY || !BASE_URL) {
      return res.status(500).json({
        error: 'Missing API key or SOVEREIGNEG_BASE_URL on server'
      });
    }

    const { model, messages, prompt, history, temperature = 0.7, webSearch = true } = req.body || {};
    const searchQuery =
      typeof prompt === 'string' && prompt.trim()
        ? prompt.trim()
        : [...(Array.isArray(messages) ? messages : [])]
            .reverse()
            .find(m => m?.role === 'user' && typeof m?.content === 'string')?.content || '';

    let webContext = '';
    if (webSearch && searchQuery) {
      try {
        webContext = await searchWeb(searchQuery);
      } catch (searchErr) {
        console.warn('Web search skipped:', searchErr.message);
      }
    }

    const finalMessages = normalizeMessages({ messages, prompt, history, webContext });

    if (!model || finalMessages.length === 0) {
      return res.status(400).json({
        error: 'Both "model" and a non-empty "messages" array (or "prompt") are required'
      });
    }

    const upstreamModel = MODEL_MAP[model] || model;

    const upstreamResponse = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${API_KEY}`
      },
      body: JSON.stringify({
        model: upstreamModel,
        messages: finalMessages,
        temperature
      })
    });

    const data = await upstreamResponse.json().catch(() => ({}));

    if (!upstreamResponse.ok) {
      return res.status(upstreamResponse.status).json({
        error: data?.error?.message || data?.error || 'Upstream API request failed',
        details: data
      });
    }

    const reply =
      data?.choices?.[0]?.message?.content ??
      data?.reply ??
      data?.output ??
      '';

    return res.json({
      model,
      upstreamModel,
      webSearchUsed: Boolean(webSearch && webContext),
      reply,
      text: reply,
      raw: data
    });
  } catch (err) {
    console.error('Proxy error:', err);
    return res.status(500).json({
      error: err?.message || 'Internal server error while contacting Sovereign API'
    });
  }
});

app.listen(PORT, () => {
  console.log(`AI Hub backend running on port ${PORT}`);
});
