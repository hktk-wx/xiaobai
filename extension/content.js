let cachedServerUrl = null;

async function discoverServerUrl() {
  const ports = [];
  for (let p = 3001; p <= 3050; p++) ports.push(p);

  for (let i = 0; i < ports.length; i += 10) {
    const batch = ports.slice(i, i + 10);
    const results = await Promise.all(batch.map(async (p) => {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 400);
        const r = await fetch(`http://localhost:${p}/health`, { signal: ctrl.signal });
        clearTimeout(timer);
        if (!r.ok) return null;
        const data = await r.json();
        if (data && data.ok && data.app === 'xb-explainer') {
          return `http://localhost:${p}`;
        }
      } catch {}
      return null;
    }));
    const found = results.find(Boolean);
    if (found) return found;
  }
  return null;
}

async function getServerUrl(force = false) {
  if (cachedServerUrl && !force) return cachedServerUrl;
  const found = await discoverServerUrl();
  if (found) {
    cachedServerUrl = found;
    return found;
  }
  return 'http://localhost:3001';
}

async function apiPost(path, body, retry = true) {
  const base = await getServerUrl();
  try {
    const resp = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await resp.json();
    return { ok: resp.ok, data };
  } catch (e) {
    if (retry) {
      cachedServerUrl = null;
      return apiPost(path, body, false);
    }
    throw e;
  }
}

let actionBtn = null;
let panel = null;
let baseExplanation = '';
let history = [];
let askedQuizzes = [];

// 强制允许选中文字
(function forceAllowSelection() {
  const style = document.createElement('style');
  style.textContent = `
    * {
      -webkit-user-select: text !important;
      -moz-user-select: text !important;
      -ms-user-select: text !important;
      user-select: text !important;
    }
  `;
  (document.head || document.documentElement).appendChild(style);
  document.addEventListener('selectstart', (e) => {
    e.stopPropagation();
    return true;
  }, true);
})();

document.addEventListener('mouseup', (e) => {
  if (actionBtn && actionBtn.contains(e.target)) return;
  if (panel && panel.contains(e.target)) return;

  setTimeout(() => {
    const sel = window.getSelection();
    const text = sel ? sel.toString().trim() : '';
    if (text.length < 2) {
      removeButton();
      return;
    }
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    showButton(rect, text);
  }, 10);
});

document.addEventListener('mousedown', (e) => {
  if (actionBtn && !actionBtn.contains(e.target)) removeButton();
});

function showButton(rect, text) {
  removeButton();
  actionBtn = document.createElement('button');
  actionBtn.textContent = '解释一下';
  actionBtn.style.cssText = `
    position: fixed;
    left: ${Math.min(rect.left, window.innerWidth - 100)}px;
    top: ${Math.min(rect.bottom + 6, window.innerHeight - 40)}px;
    z-index: 2147483647;
    padding: 6px 10px;
    font-size: 13px;
    background: #2563eb;
    color: #fff;
    border: none;
    border-radius: 6px;
    cursor: pointer;
    box-shadow: 0 2px 8px rgba(0,0,0,0.2);
  `;
  actionBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    removeButton();
    startExplain(text);
  });
  document.body.appendChild(actionBtn);
}

function removeButton() {
  if (actionBtn) {
    actionBtn.remove();
    actionBtn = null;
  }
}

function closePanel() {
  if (panel) {
    panel.remove();
    panel = null;
  }
  baseExplanation = '';
  history = [];
  askedQuizzes = [];
}

function ensurePanel() {
  if (panel) return panel;

  panel = document.createElement('div');
  panel.id = 'xb-explain-panel';
  panel.style.cssText = `
    position: fixed;
    right: 16px;
    top: 72px;
    width: 390px;
    max-width: calc(100vw - 32px);
    height: 76vh;
    display: flex;
    flex-direction: column;
    z-index: 2147483647;
    background: #ffffff;
    color: #111827;
    border: 1px solid #d1d5db;
    border-radius: 10px;
    box-shadow: 0 8px 30px rgba(0,0,0,0.18);
    font-family: system-ui, -apple-system, sans-serif;
    font-size: 14px;
    line-height: 1.55;
    box-sizing: border-box;
    overflow: hidden;
  `;

  panel.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 12px;border-bottom:1px solid #e5e7eb;">
      <strong style="font-size:15px;">小白讲解助手</strong>
      <button id="xb-close-btn" style="border:none;background:#f3f4f6;border-radius:6px;padding:4px 10px;cursor:pointer;">关闭</button>
    </div>

    <div id="xb-chat" style="flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:10px;"></div>

    <div style="display:flex;flex-wrap:wrap;gap:6px;padding:8px 12px;border-top:1px solid #e5e7eb;background:#fafafa;">
      <button class="xb-quick" data-q="举个生活里的例子，简短点，120字内。">举个生活例子</button>
      <button class="xb-quick" data-q="把这段话里最难懂的词挑1-2个，用大白话解释，120字内。">术语一个个讲</button>
      <button class="xb-quick" data-q="刚才有点绕，换更简单的大白话重讲一遍，120字内。">再说简单点</button>
      <button class="xb-quick" id="xb-quiz-btn">考考我懂没懂</button>
    </div>

    <div style="display:flex;gap:6px;padding:10px 12px;border-top:1px solid #e5e7eb;">
      <input id="xb-input" placeholder="还有哪里不懂？接着问…" style="flex:1;padding:8px;border:1px solid #d1d5db;border-radius:6px;font-size:13px;outline:none;" />
      <button id="xb-send-btn" style="padding:8px 12px;background:#2563eb;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:13px;">发送</button>
    </div>
  `;

  panel.querySelectorAll('.xb-quick').forEach(btn => {
    btn.style.cssText = 'padding:5px 8px;font-size:12px;border:1px solid #d1d5db;background:#fff;border-radius:999px;cursor:pointer;color:#374151;';
    btn.addEventListener('click', () => {
      if (btn.id === 'xb-quiz-btn') {
        askQuiz();
      } else {
        askFollowUp(btn.dataset.q, btn.textContent);
      }
    });
  });

  panel.querySelector('#xb-close-btn').addEventListener('click', closePanel);

  const input = panel.querySelector('#xb-input');
  const sendBtn = panel.querySelector('#xb-send-btn');

  const submit = () => {
    const q = input.value.trim();
    if (!q) return;
    input.value = '';
    askFollowUp(q, q);
  };

  sendBtn.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
  });

  document.body.appendChild(panel);
  return panel;
}

function addBubble(role, text) {
  const chat = panel.querySelector('#xb-chat');
  const bubble = document.createElement('div');
  const isUser = role === 'user';
  bubble.style.cssText = `
    align-self: ${isUser ? 'flex-end' : 'flex-start'};
    max-width: 90%;
    padding: 8px 10px;
    border-radius: 8px;
    white-space: pre-wrap;
    word-break: break-word;
    background: ${isUser ? '#2563eb' : '#f3f4f6'};
    color: ${isUser ? '#ffffff' : '#111827'};
    font-size: 13px;
  `;
  bubble.textContent = text;
  chat.appendChild(bubble);
  chat.scrollTop = chat.scrollHeight;
  return bubble;
}

function addCard(title, contentHtml) {
  const chat = panel.querySelector('#xb-chat');
  const card = document.createElement('div');
  card.style.cssText = `
    align-self: flex-start;
    width: 100%;
    box-sizing: border-box;
    padding: 10px;
    border-radius: 8px;
    background: #f8fafc;
    border: 1px solid #e2e8f0;
    font-size: 13px;
  `;
  card.innerHTML = `
    <div style="font-size:12px;color:#64748b;margin-bottom:4px;">${title}</div>
    <div>${contentHtml}</div>
  `;
  chat.appendChild(card);
  chat.scrollTop = chat.scrollHeight;
  return card;
}

function renderStructuredResult(res) {
  baseExplanation = JSON.stringify(res.data);
  history = [{ role: 'assistant', content: baseExplanation }];

  if (res.mode === 'long') {
    const d = res.data;
    addCard('这段在干嘛', escapeHtml(d.summary || ''));
    if (Array.isArray(d.terms) && d.terms.length) {
      const html = d.terms.map(t => `<div style="margin-bottom:4px;"><b>${escapeHtml(t.term || '')}</b>：${escapeHtml(t.plain || '')}</div>`).join('');
      addCard('里面难词', html);
    }
    if (Array.isArray(d.flow) && d.flow.length) {
      const html = d.flow.map((s, i) => `<div>${i + 1}. ${escapeHtml(s || '')}</div>`).join('');
      addCard('整个过程', html);
    }
    addQuiz(d.quiz);
  } else {
    const d = res.data;
    addCard('一句话说人话', escapeHtml(d.summary || ''));
    addCard('生活类比', escapeHtml(d.analogy || ''));
    addCard('你只需要记住', escapeHtml(d.remember || ''));
    addQuiz(d.quiz);
  }
}

function addQuiz(quiz) {
  if (!quiz) return;
  const chat = panel.querySelector('#xb-chat');
  const box = document.createElement('div');
  box.style.cssText = `
    align-self: flex-start;
    width: 100%;
    box-sizing: border-box;
    padding: 10px;
    border-radius: 8px;
    background: #eff6ff;
    border: 1px solid #bfdbfe;
    font-size: 13px;
  `;
  box.innerHTML = `
    <div style="font-size:12px;color:#1d4ed8;margin-bottom:4px;">顺手确认一下</div>
    <div style="margin-bottom:8px;">${escapeHtml(quiz)}</div>
    <div style="display:flex;gap:8px;">
      <button id="xb-got-it" style="padding:4px 10px;border:1px solid #93c5fd;background:#fff;border-radius:6px;cursor:pointer;">我懂了</button>
      <button id="xb-not-yet" style="padding:4px 10px;border:1px solid #93c5fd;background:#fff;border-radius:6px;cursor:pointer;">还没懂</button>
    </div>
  `;
  box.querySelector('#xb-got-it').addEventListener('click', (e) => {
    e.target.parentElement.innerHTML = '<span style="color:#16a34a;">太好了，继续往下看吧。</span>';
  });
  box.querySelector('#xb-not-yet').addEventListener('click', () => {
    box.querySelector('#xb-got-it').parentElement.innerHTML = '<span style="color:#6b7280;">那我换个更简单的说法：</span>';
    askFollowUp('我还没懂，换个更简单的说法重讲刚才内容，用生活例子、少术语，120字内。', '还没懂，再简单点');
  });
  chat.appendChild(box);
  chat.scrollTop = chat.scrollHeight;
}

function renderQuizCard(quiz) {
  const chat = panel.querySelector('#xb-chat');
  const card = document.createElement('div');
  card.style.cssText = `
    align-self: flex-start;
    width: 100%;
    box-sizing: border-box;
    padding: 10px;
    border-radius: 8px;
    background: #eff6ff;
    border: 1px solid #bfdbfe;
    font-size: 13px;
  `;

  const qDiv = document.createElement('div');
  qDiv.style.cssText = 'font-weight:600; margin-bottom:8px;';
  qDiv.textContent = quiz.question;
  card.appendChild(qDiv);

  const optsDiv = document.createElement('div');
  optsDiv.style.cssText = 'display:flex; flex-direction:column; gap:6px;';
  const buttons = [];

  quiz.options.forEach((opt, idx) => {
    const btn = document.createElement('button');
    btn.textContent = opt;
    btn.style.cssText = 'text-align:left; padding:7px 10px; border:1px solid #93c5fd; background:#fff; border-radius:6px; cursor:pointer; font-size:13px; color:#111827;';
    btn.addEventListener('click', () => {
      buttons.forEach(b => {
        b.disabled = true;
        b.style.cursor = 'default';
      });

      const correct = idx === quiz.answerIndex;
      if (correct) {
        btn.style.background = '#dcfce7';
        btn.style.borderColor = '#22c55e';
        btn.style.color = '#166534';
      } else {
        btn.style.background = '#fee2e2';
        btn.style.borderColor = '#ef4444';
        btn.style.color = '#991b1b';
        if (buttons[quiz.answerIndex]) {
          buttons[quiz.answerIndex].style.background = '#dcfce7';
          buttons[quiz.answerIndex].style.borderColor = '#22c55e';
          buttons[quiz.answerIndex].style.color = '#166534';
        }
      }

      const res = document.createElement('div');
      res.style.cssText = 'margin-top:8px; font-size:12px; line-height:1.5;';
      res.innerHTML = `<b style="color:${correct ? '#16a34a' : '#dc2626'};">${correct ? '答对了！' : '答错了，正确答案已标绿。'}</b><br/>${escapeHtml(quiz.explain || '')}`;
      card.appendChild(res);
      chat.scrollTop = chat.scrollHeight;
    });
    buttons.push(btn);
    optsDiv.appendChild(btn);
  });

  card.appendChild(optsDiv);
  chat.appendChild(card);
  chat.scrollTop = chat.scrollHeight;
}

function escapeHtml(str) {
  return String(str || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

async function startExplain(text) {
  const p = ensurePanel();
  baseExplanation = '';
  history = [];
  askedQuizzes = [];

  const chat = p.querySelector('#xb-chat');
  chat.innerHTML = '';

  addBubble('user', text);
  const loading = addBubble('assistant', '正在想怎么讲成人话...');
  loading.style.color = '#2563eb';

  try {
    const { ok, data } = await apiPost('/explain', { text });

    if (!ok) {
      loading.textContent = data.error || '请求失败';
      loading.style.color = '#dc2626';
      return;
    }

    loading.remove();

    if (data.structured && data.data) {
      renderStructuredResult(data);
    } else {
      baseExplanation = data.explanation || '';
      addBubble('assistant', baseExplanation || '没有返回内容');
      if (baseExplanation) history.push({ role: 'assistant', content: baseExplanation });
    }
  } catch (e) {
    loading.textContent = '连不上后端，确认一键启动黑窗口开着';
    loading.style.color = '#dc2626';
  }
}

async function askFollowUp(question, displayText) {
  if (!panel) return;

  addBubble('user', displayText || question);
  history.push({ role: 'user', content: question });

  const loading = addBubble('assistant', '正在想...');
  loading.style.color = '#2563eb';

  try {
    const recent = history.slice(-4);
    const { ok, data } = await apiPost('/chat', {
      baseExplanation,
      question,
      history: recent.slice(0, -1),
    });

    if (!ok) {
      loading.textContent = data.error || '请求失败';
      loading.style.color = '#dc2626';
      return;
    }

    const answer = data.answer || '没有返回内容';
    loading.style.color = '#111827';
    loading.textContent = answer;
    history.push({ role: 'assistant', content: answer });
  } catch (e) {
    loading.textContent = '连不上后端，确认一键启动黑窗口开着';
    loading.style.color = '#dc2626';
  }
}

async function askQuiz() {
  if (!panel) return;
  if (!baseExplanation) {
    addBubble('assistant', '先等讲解出来再考哦');
    return;
  }

  addBubble('user', '考考我懂没懂');
  const loading = addBubble('assistant', '正在出题...');
  loading.style.color = '#2563eb';

  try {
    const { ok, data } = await apiPost('/chat', {
      baseExplanation,
      quiz: true,
      avoidQuestions: askedQuizzes.slice(-4),
    });

    if (!ok) {
      loading.textContent = data.error || '请求失败';
      loading.style.color = '#dc2626';
      return;
    }

    if (data.quizData) {
      loading.remove();
      if (data.quizData.question) {
        askedQuizzes.push(data.quizData.question);
      }
      renderQuizCard(data.quizData);
    } else {
      loading.style.color = '#111827';
      loading.textContent = data.answer || '没出成题，再点一次试试';
    }
  } catch (e) {
    loading.textContent = '连不上后端，确认一键启动黑窗口开着';
    loading.style.color = '#dc2626';
  }
}