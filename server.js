const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

const API_KEY = process.env.SOVEREIGNEG_API_KEY;
const BASE_URL = (process.env.SOVEREIGNEG_BASE_URL || '').replace(/\/+$/, '');

// عدّل أسماء النماذج هنا لتطابق الأسماء المعتمدة في بوابة Sovereign API لديك
const MODEL_MAP = {
  chatgpt: 'gpt-4o-mini',
  gemini: 'gemini-2.0-flash',
  claude: 'claude-3-5-haiku-latest',
  deepseek: 'deepseek-chat',
  grok: 'grok-2-latest',
  copilot: 'gpt-4o'
};

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.static(__dirname));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/health', (req, res) => {
  res.json({
    ok: true,
    configured: Boolean(API_KEY && BASE_URL)
  });
});

function normalizeMessages({ messages, prompt, history }) {
  if (Array.isArray(messages) && messages.length > 0) {
    return messages;
  }
  const built = [];
  if (Array.isArray(history)) {
    for (const h of history) {
      if (h?.prompt) built.push({ role: 'user', content: h.prompt });
      if (h?.answer) built.push({ role: 'assistant', content: h.answer });
    }
  }
  if (typeof prompt === 'string' && prompt.trim()) {
    built.push({ role: 'user', content: prompt.trim() });
  }
  return built;
}

app.post('/api/chat', async (req, res) => {
  try {
    if (!API_KEY || !BASE_URL) {
      return res.status(500).json({
        error: 'Missing SOVEREIGNEG_API_KEY or SOVEREIGNEG_BASE_URL on server'
      });
    }

    const { model, messages, prompt, history, temperature = 0.7 } = req.body || {};
    const finalMessages = normalizeMessages({ messages, prompt, history });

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
      reply,
      text: reply,
      raw: data
    });
  } catch (err) {
    console.error('Proxy error:', err);
    return res.status(500).json({
      error: 'Internal server error while contacting Sovereign API'
    });
  }
});

app.listen(PORT, () => {
  console.log(`AI Hub backend running on port ${PORT}`);
});
