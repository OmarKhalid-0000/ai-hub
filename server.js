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

app.post('/api/chat', async (req, res) => {
  const { model, prompt, history } = req.body;
  const apiKey = process.env.SOVEREIGN_API_KEY;

  if (!apiKey) {
    return res.status(500).json({ error: 'SOVEREIGN_API_KEY is not configured' });
  }

  try {
    const response = await fetch('https://app.sovereigncrm.ai/api/agents', {
      method: 'GET',
      headers: {
        'X-API-Key': apiKey,
        'Content-Type': 'application/json'
      }
    });

    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json({ error: data.detail || 'API error' });
    }

    res.json({
      text: typeof data === 'string' ? data : JSON.stringify(data)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server listening on ${PORT}`));
