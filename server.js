


رمز JS
server-fixed
import express from 'express';

const app = express();
app.use(express.json());

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  res.header('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.get('/', (req, res) => {
  res.json({ status: 'ok', service: 'ai-hub-proxy' });
});

app.post('/api/chat', async (req, res) => {
  const { model, prompt, history } = req.body;
  const apiKey = process.env.SOVEREIGN_API_KEY;

  if (!apiKey) {
    return res.status(500).json({ error: 'SOVEREIGN_API_KEY is not configured' });
  }
  if (!prompt || typeof prompt !== 'string') {
    return res.status(400).json({ error: 'Prompt is required' });
  }

  try {
    const messages = Array.isArray(history)
      ? history.flatMap((h) => [
          ...(h?.prompt ? [{ role: 'user', content: h.prompt }] : []),
          ...(h?.answer ? [{ role: 'assistant', content: h.answer }] : [])
        ])
      : [];
    messages.push({ role: 'user', content: prompt });

    const response = await fetch('https://app.sovereigncrm.ai/api/chat', {
      method: 'POST',
      headers: {
        'X-API-Key': apiKey,
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ model, prompt, messages })
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return res.status(response.status).json({ error: data.detail || data.error || 'Sovereign API error' });
    }

    const replyText =
      data.text ??
      data.response ??
      data.message ??
      data.choices?.[0]?.message?.content ??
      (typeof data === 'string' ? data : JSON.stringify(data));

    res.json({ text: replyText });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server listening on ${PORT}`));
جارٍ تحليل البيانات
