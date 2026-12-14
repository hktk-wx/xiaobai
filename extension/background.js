chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(console.error);

async function getServerUrl() {
  const { serverUrl } = await chrome.storage.local.get('serverUrl');
  return serverUrl || 'http://localhost:3001';
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'EXPLAIN') {
    handleExplain(msg.text).then(sendResponse).catch(e => sendResponse({ error: String(e) }));
    return true;
  }
});

async function handleExplain(text) {
  await chrome.storage.session.set({ status: 'loading', currentText: text, explanation: '', error: '' });
  try {
    const serverUrl = await getServerUrl();
    const resp = await fetch(`${serverUrl}/explain`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const data = await resp.json();
    if (!resp.ok) {
      await chrome.storage.session.set({ status: 'error', error: data.error || '请求失败' });
      return { error: data.error };
    }
    await chrome.storage.session.set({ status: 'done', explanation: data.explanation, error: '' });
    return { explanation: data.explanation };
  } catch (e) {
    await chrome.storage.session.set({ status: 'error', error: '连不上后端，检查服务是否启动、地址是否填对' });
    return { error: String(e) };
  }
}