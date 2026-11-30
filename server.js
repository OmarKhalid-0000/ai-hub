const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

const API_KEY = process.env.SOVEREIGNEG_API_KEY || process.env.SOVEREIGN_API_KEY;
const BASE_URL = (process.env.SOVEREIGNEG_BASE_URL || '').replace(/\/+$/, '');
const TAVILY_API_KEY = process.env.TAVILY_API_KEY;

const MODEL_MAP = {
  chatgpt: 'gpt-6.2-sol',
  gemini: 'gemini-4-argon',
  claude: 'claude-sonnet-5.5',
  deepseek: 'deepseek-v4.1-flash-1017',
  grok: 'grok-4.7',
  copilot: 'GPT-5.6'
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
    webSearchConfigured: Boolean(TAVILY_API_KEY || true)
  });
});

async function searchWeb(query) {
  const cleanQuery = query.trim();
  const cacheKey = `${cleanQuery.toLowerCase()}|${new Date().toISOString().slice(0, 13)}`;
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 5 * 60 * 1000) {
    return cached.text;
  }

  if (TAVILY_API_KEY) {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: TAVILY_API_KEY,
        query: cleanQuery,
        search_depth: 'advanced',
        max_results: 6
      })
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && Array.isArray(data.results) && data.results.length) {
      const formatted = data.results
        .map((r, i) =>
          `[${i + 1}] ${r.title || ''}${r.published_date ? ` (${r.published_date})` : ''}\n` +
          `${r.content || ''}\nالمصدر: ${r.url || ''}`
        )
        .join('\n\n');
      searchCache.set(cacheKey, { ts: Date.now(), text: formatted });
      return formatted;
    }
  }

  const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(cleanQuery)}&df=m`;
  const ddgRes = await fetch(ddgUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
    }
  });

  if (!ddgRes.ok) {
    throw new Error(`Web search failed (HTTP ${ddgRes.status})`);
  }

  const html = await ddgRes.text();
  const items = [];
  const blockRegex = /<div[^>]*class="[^"]*result[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/gi;
  let m;
  while ((m = blockRegex.exec(html)) && items.length < 6) {
    const block = m[1];
    const titleMatch = block.match(/<a[^>]*class="result__a"[^>]*>([\s\S]*?)<\/a>/i);
    const snipMatch = block.match(/<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/i);
    const urlMatch = block.match(/<a[^>]*class="result__url"[^>]*>([\s\S]*?)<\/a>/i);

    const title = titleMatch ? titleMatch[1].replace(/<[^>]+>/g, '').trim() : '';
    const snippet = snipMatch ? snipMatch[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : '';
    const url = urlMatch ? urlMatch[1].replace(/<[^>]+>/g, '').trim() : '';

    if (snippet || title) {
      items.push(`[${items.length + 1}] ${title}\n${snippet}${url ? `\nالمصدر: ${url}` : ''}`);
    }
  }

  const formatted = items.join('\n\n');
  if (formatted) {
    searchCache.set(cacheKey, { ts: Date.now(), text: formatted });
  }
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

  if (webContext && baseMessages.length > 0) {
    for (let i = baseMessages.length - 1; i >= 0; i--) {
      if (baseMessages[i].role === 'user') {
        const originalUserText =
          typeof baseMessages[i].content === 'string'
            ? baseMessages[i].content
            : JSON.stringify(baseMessages[i].content);

        baseMessages[i] = {
          ...baseMessages[i],
          content:
            `نتائج البحث الحديثة:\n\n${webContext}\n\nسؤال المستخدم:\n${originalUserText}`
        };
        break;
      }
    }
  }

  const systemRule = {
    role: 'system',
    content:
      'تاريخ اليوم هو 30 نوفمبر 2026. ' +
      (webContext
        ? 'اعتمد على نتائج البحث المرفقة في رسالة المستخدم ولا تعطِ معلومات قديمة تخالفها.'
        : 'لا تخمّن معلومات حديثة غير مؤكدة؛ وضّح إن كانت المعلومة تحتاج تحققاً مباشراً.')
  };

  if (baseMessages[0]?.role === 'system') {
    return [
      { role: 'system', content: `${baseMessages[0].content}\n\n${systemRule.content}` },
      ...baseMessages.slice(1)
    ];
  }
  return [systemRule, ...baseMessages];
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
