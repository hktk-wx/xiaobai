require('dotenv').config();
const express = require('express');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));

const API_KEY = process.env.DEEPSEEK_API_KEY;
const BASE_URL = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-chat';

const MAX_INPUT_CHARS = 3000;
const cache = new Map();
const chatCache = new Map();

const SHORT_PROMPT = `你是耐心的计算机老师，给纯小白讲技术。
只输出纯JSON，不要代码块，不要多余文字，格式：
{"summary":"一句话说人话(30字内)","analogy":"生活化类比或小例子(80字内)","remember":"你只需要记住(30字内)","quiz":"检测懂没懂的超短小问题(25字内)"}`;

const LONG_PROMPT = `你是耐心的计算机老师，给纯小白拆解技术长段落。
只输出纯JSON，不要代码块，不要多余文字，格式：
{"summary":"这段在干嘛(40字内)","terms":[{"term":"难词","plain":"大白话(30字内)"}],"flow":["第一步(25字内)","第二步(25字内)"],"quiz":"检测懂没懂的超短小问题(25字内)"}
要求：terms最多3个，flow最多3步，挑最难的讲。`;

const CHAT_PROMPT = `你是耐心的计算机老师，给小白解答追问。
只根据给出的“刚才的讲解”和最近聊天回答，不要瞎编。
说人话，简短直接，150字内，少术语。`;

const QUIZ_PROMPT = `你是耐心的计算机老师，根据刚才的讲解给小白出1道超简单的选择题（2到3个选项）。
只输出纯JSON，不要代码块，不要多余文字，格式：
{"question":"题干(40字内)","options":["选项1(15字内)","选项2(15字内)"],"answerIndex":0,"explain":"简短解释为什么(50字内)"}
要求：
1. 题干直白，选项不要带A/B前缀，answerIndex是正确选项的下标(从0开始)，不要在题干里透露答案。
2. 每次必须换一个不同的角度或知识点，绝对不能和已经考过的题重复。`;

function safeParseJson(str) {
  try {
    const cleaned = String(str || '')
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    return JSON.parse(cleaned);
  } catch {
    return null;
  }
}

app.post('/explain', async (req, res) => {
  try {
    const text = (req.body.text || '').trim();
    if (!text) return res.status(400).json({ error: '没有收到要解释的文字' });
    if (text.length > MAX_INPUT_CHARS) {
      return res.status(400).json({ error: `文字太长了，最多 ${MAX_INPUT_CHARS} 字，请少选一点` });
    }
    if (!API_KEY) return res.status(500).json({ error: '服务端没有配置 DEEPSEEK_API_KEY' });

    if (cache.has(text)) {
      return res.json({ ...cache.get(text), cached: true });
    }

    const isLong = text.length > 150;
    const prompt = isLong ? LONG_PROMPT : SHORT_PROMPT;
    const maxTokens = isLong ? 450 : 350;

    const resp = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        model: MODEL,
        messages: [
          { role: 'system', content: prompt },
          { role: 'user', content: `请处理这段内容：\n\n${text}` },
        ],
        max_tokens: maxTokens,
        temperature: 0.3,
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      return res.status(502).json({ error: '调用大模型失败', detail: errText.slice(0, 300) });
    }

    const data = await resp.json();
    const raw = data.choices?.[0]?.message?.content?.trim() || '';
    const parsed = safeParseJson(raw);

    const result = parsed
      ? { structured: true, mode: isLong ? 'long' : 'short', data: parsed }
      : { structured: false, mode: isLong ? 'long' : 'short', explanation: raw || '模型没有返回内容' };

    cache.set(text, result);
    res.json({ ...result, cached: false });
  } catch (e) {
    res.status(500).json({ error: '服务器出错', detail: String(e).slice(0, 300) });
  }
});

app.post('/chat', async (req, res) => {
  try {
    const baseExplanation = (req.body.baseExplanation || '').trim().slice(0, 600);
    const question = (req.body.question || '').trim().slice(0, 300);
    const rawHistory = Array.isArray(req.body.history) ? req.body.history : [];
    const isQuiz = Boolean(req.body.quiz);
    const avoidQuestions = Array.isArray(req.body.avoidQuestions) ? req.body.avoidQuestions.slice(-4) : [];

    if (!isQuiz && !question) return res.status(400).json({ error: '问题不能为空' });
    if (!API_KEY) return res.status(500).json({ error: '服务端没有配置 DEEPSEEK_API_KEY' });

    if (isQuiz) {
      const avoidText = avoidQuestions.length
        ? `\n已经考过下面这些题，不要重复：\n${avoidQuestions.map((q, i) => `${i + 1}. ${String(q).slice(0, 80)}`).join('\n')}`
        : '';

      const resp = await fetch(`${BASE_URL}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${API_KEY}`,
        },
        body: JSON.stringify({
          model: MODEL,
          messages: [
            { role: 'system', content: QUIZ_PROMPT },
            { role: 'system', content: `刚才的讲解：\n${baseExplanation.slice(0, 500)}${avoidText}` },
            { role: 'user', content: '请出一道全新的题。' },
          ],
          max_tokens: 200,
          temperature: 0.8,
        }),
      });

      if (!resp.ok) {
        const errText = await resp.text();
        return res.status(502).json({ error: '调用大模型失败', detail: errText.slice(0, 300) });
      }

      const data = await resp.json();
      const raw = data.choices?.[0]?.message?.content?.trim() || '';
      const parsed = safeParseJson(raw);

      if (parsed && parsed.question && Array.isArray(parsed.options) && parsed.options.length) {
        return res.json({ quizData: parsed });
      }

      return res.json({ answer: raw || '没出成题，再点一次试试' });
    }

    const cacheKey = `${baseExplanation.slice(0, 100)}||${question}`;
    if (chatCache.has(cacheKey)) {
      return res.json({ answer: chatCache.get(cacheKey), cached: true });
    }

    const recentHistory = rawHistory.slice(-4).map(m => ({
      role: m.role === 'user' ? 'user' : 'assistant',
      content: String(m.content || '').slice(0, 300),
    }));

    const messages = [
      { role: 'system', content: CHAT_PROMPT },
      { role: 'system', content: `刚才的讲解：\n${baseExplanation}` },
      ...recentHistory,
      { role: 'user', content: question },
    ];

    const resp = await fetch(`${BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${API_KEY}`,
      },
      body: JSON.stringify({
        model: MODEL,
        messages,
        max_tokens: 280,
        temperature: 0.3,
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      return res.status(502).json({ error: '调用大模型失败', detail: errText.slice(0, 300) });
    }

    const data = await resp.json();
    const answer = data.choices?.[0]?.message?.content?.trim() || '模型没有返回内容';
    chatCache.set(cacheKey, answer);
    res.json({ answer, cached: false });
  } catch (e) {
    res.status(500).json({ error: '服务器出错', detail: String(e).slice(0, 300) });
  }
});

app.get('/health', (req, res) => res.json({ ok: true, app: 'xb-explainer' }));

// 在 3001-3050 里随机找空端口，不杀别人进程
const candidatePorts = [];
for (let p = 3001; p <= 3050; p++) candidatePorts.push(p);
for (let i = candidatePorts.length - 1; i > 0; i--) {
  const j = Math.floor(Math.random() * (i + 1));
  [candidatePorts[i], candidatePorts[j]] = [candidatePorts[j], candidatePorts[i]];
}

function startServer(ports, index = 0) {
  if (index >= ports.length) {
    console.error('3001-3050 都被占用了，启动失败。');
    process.exit(1);
  }
  const port = ports[index];
  const server = app.listen(port, () => {
    console.log(`服务已启动: http://localhost:${port}`);
    console.log('这个黑窗口别关，关了服务就停了。');
  });
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      startServer(ports, index + 1);
    } else {
      console.error('启动出错:', err);
      process.exit(1);
    }
  });
}

startServer(candidatePorts);