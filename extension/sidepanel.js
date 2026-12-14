function render(state) {
  const { status, currentText, explanation, error } = state || {};
  document.getElementById('currentText').textContent =
    currentText || '在网页上选中一段文字，点“解释一下”';

  const el = document.getElementById('explanation');
  if (status === 'loading') {
    el.className = 'text loading';
    el.textContent = '正在想怎么讲成人话...';
  } else if (status === 'error') {
    el.className = 'text error';
    el.textContent = error || '出错了';
  } else if (status === 'done') {
    el.className = 'text';
    el.textContent = explanation || '';
  } else {
    el.className = 'text muted';
    el.textContent = '讲解会显示在这里';
  }
}

async function refresh() {
  const state = await chrome.storage.session.get(['status', 'currentText', 'explanation', 'error']);
  render(state);
}

refresh();
chrome.storage.session.onChanged.addListener(refresh);

chrome.storage.local.get('serverUrl').then(({ serverUrl }) => {
  if (serverUrl) document.getElementById('serverUrl').value = serverUrl;
});

document.getElementById('saveBtn').addEventListener('click', async () => {
  const url = document.getElementById('serverUrl').value.trim();
  await chrome.storage.local.set({ serverUrl: url });
  document.getElementById('saveTip').textContent = '已保存';
  setTimeout(() => document.getElementById('saveTip').textContent = '', 1500);
});