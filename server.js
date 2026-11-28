import express from 'express';

const app = express();
const PORT = process.env.PORT || 10000;
const SOVEREIGN_API_KEY = process.env.SOVEREIGN_API_KEY;
const SOVEREIGN_API_URL =
  process.env.SOVEREIGN_API_URL || 'https://api.openai.com/v1/chat/completions';
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';

app.use(express.json({ limit: '1mb' }));

// إعداد رؤوس CORS
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

// فحص حالة الخدمة
app.get('/', (req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'ai-hub-proxy'
  });
});

// مسار الدردشة الوسيط
app.post('/api/chat', async (req, res) => {
  try {
    if (!SOVEREIGN_API_KEY) {
      return res.status(500).json({
        error: 'SOVEREIGN_API_KEY is not configured'
      });
    }

    const { model, prompt, history = [] } = req.body || {};

    if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
      return res.status(400).json({
        error: 'prompt is required'
      });
    }

    const messages = [
      ...(Array.isArray(history) ? history : []),
      { role: 'user', content: prompt.trim() }
    ];

    const upstreamResponse = await fetch(SOVEREIGN_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${SOVEREIGN_API_KEY}`
      },
      body: JSON.stringify({
        model: model || 'gpt-4o-mini',
        messages
      })
    });

    const data = await upstreamResponse.json().catch(() => ({}));

    if (!upstreamResponse.ok) {
      return res.status(upstreamResponse.status).json({
        error: data?.error?.message || data?.error || 'Upstream provider error'
      });
    }

    const text =
      data?.choices?.[0]?.message?.content ??
      data?.text ??
      data?.output_text ??
      '';

    return res.status(200).json({ text });
  } catch (err) {
    return res.status(500).json({
      error: err?.message || 'Internal server error'
    });
  }
});

app.listen(PORT, () => {
  console.log(`Server listening on ${PORT}`);
});
