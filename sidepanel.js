// sidepanel.js — 擷取網頁純文字 + 自動翻譯繁體中文

const TRANSLATE_BASE = 'https://translate.google.com/translate_a/single';
const CHUNK_SIZE = 4500;

let lastResultText = '';

// === DOM 元素 ===
const autoTranslateCheckbox = document.getElementById('autoTranslate');
const extractCurrentBtn = document.getElementById('extractCurrent');
const extractAllBtn = document.getElementById('extractAll');
const copyResultBtn = document.getElementById('copyResult');
const statusEl = document.getElementById('status');
const resultsEl = document.getElementById('results');

// === 初始化 ===
document.addEventListener('DOMContentLoaded', init);

function init() {
  extractCurrentBtn.addEventListener('click', extractCurrent);
  extractAllBtn.addEventListener('click', extractAll);
  copyResultBtn.addEventListener('click', copyResult);
}

// === 擷取頁面內容 ===
function getExtractFunction() {
  return () => ({
    title: document.title || '',
    url: window.location.href || '',
    content: document.body.innerText || ''
  });
}

async function getCurrentTabContent() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) throw new Error('找不到當前分頁');

  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: getExtractFunction()
  });

  return results[0].result;
}

async function getTabContent(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: getExtractFunction()
  });
  return results[0].result;
}

// === Google Translate 翻譯 ===
function chunkText(text, maxLen) {
  const lines = text.split('\n');
  const chunks = [];
  let current = '';

  for (const line of lines) {
    if (current.length + line.length + 1 <= maxLen) {
      current += (current ? '\n' : '') + line;
    } else if (current) {
      chunks.push(current);
      // 若單行超過 maxLen，再依句子切分
      if (line.length > maxLen) {
        const sentences = line.split(/(?<=[.。！？!?\n])\s*/);
        let seg = '';
        for (const s of sentences) {
          if (seg.length + s.length + 1 <= maxLen) {
            seg += (seg ? ' ' : '') + s;
          } else {
            if (seg) chunks.push(seg);
            // 硬切
            if (s.length > maxLen) {
              for (let i = 0; i < s.length; i += maxLen) {
                chunks.push(s.substring(i, i + maxLen));
              }
              seg = '';
            } else {
              seg = s;
            }
          }
        }
        current = seg;
      } else {
        current = line;
      }
    } else {
      // current 為空，單行超長
      if (line.length > maxLen) {
        for (let i = 0; i < line.length; i += maxLen) {
          chunks.push(line.substring(i, i + maxLen));
        }
        current = '';
      } else {
        current = line;
      }
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

async function translateChunk(text) {
  // 使用 POST 避免 URL 過長導致 400 錯誤
  const endpoints = [
    'https://translate.googleapis.com/translate_a/single',
    'https://translate.google.com/translate_a/single'
  ];

  let lastError = null;

  for (const base of endpoints) {
    try {
      const res = await fetch(base, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: `client=gtx&sl=auto&tl=zh-TW&dt=t&q=${encodeURIComponent(text)}`
      });

      if (res.status === 429) {
        throw new Error('翻譯請求過於頻繁，請稍後再試');
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const data = await res.json();
      return data[0].map(seg => seg[0]).join('');
    } catch (err) {
      lastError = err;
      if (err.message.includes('過於頻繁')) throw err;
      continue;
    }
  }

  throw new Error(`翻譯失敗：${lastError?.message || '未知錯誤'}`);
}

async function translateText(fullText, onProgress) {
  const chunks = chunkText(fullText, CHUNK_SIZE);
  const translated = [];

  for (let i = 0; i < chunks.length; i++) {
    if (onProgress) onProgress(i + 1, chunks.length);
    const result = await translateChunk(chunks[i]);
    translated.push(result);

    // 段間延遲避免限速
    if (i < chunks.length - 1) {
      await new Promise(r => setTimeout(r, 200));
    }
  }

  return translated.join('\n');
}

function isMostlyChinese(text) {
  const sample = text.substring(0, 2000);
  const chineseChars = (sample.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  const totalChars = sample.replace(/\s/g, '').length;
  return totalChars > 0 && (chineseChars / totalChars) > 0.5;
}

// === 擷取當前分頁 ===
async function extractCurrent() {
  setButtonsDisabled(true);
  showStatus('正在擷取頁面內容...', 'loading');

  try {
    const pageData = await getCurrentTabContent();
    let text = `【${pageData.title}】\n${pageData.url}\n\n${pageData.content}`;

    if (autoTranslateCheckbox.checked && !isMostlyChinese(pageData.content)) {
      showStatus('正在翻譯...', 'loading');
      text = `【${pageData.title}】\n${pageData.url}\n\n`;
      text += await translateText(pageData.content, (current, total) => {
        showStatus(`正在翻譯 ${current}/${total} 區塊...`, 'loading');
      });
      showStatus('擷取並翻譯完成', 'success');
    } else {
      showStatus('擷取完成', 'success');
    }

    lastResultText = text;
    resultsEl.innerHTML = renderPlainText(text);
    copyResultBtn.disabled = false;
  } catch (err) {
    showStatus('錯誤：' + err.message, 'error');
  } finally {
    setButtonsDisabled(false);
  }
}

// === 批次擷取所有分頁 ===
async function extractAll() {
  setButtonsDisabled(true);
  showStatus('正在取得所有分頁...', 'loading');

  try {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const validTabs = tabs.filter(t =>
      t.url && !t.url.startsWith('chrome://') && !t.url.startsWith('chrome-extension://')
    );

    if (validTabs.length === 0) {
      showStatus('沒有可擷取的分頁', 'error');
      return;
    }

    let allText = '';

    for (let i = 0; i < validTabs.length; i++) {
      const tab = validTabs[i];
      showStatus(`正在擷取第 ${i + 1}/${validTabs.length} 個分頁...`, 'loading');

      try {
        const pageData = await getTabContent(tab.id);
        allText += `${'='.repeat(40)}\n`;
        allText += `【${pageData.title}】\n`;
        allText += `${pageData.url}\n`;
        allText += `${'='.repeat(40)}\n\n`;
        allText += pageData.content.substring(0, 10000) + '\n\n';
      } catch {
        allText += `${'='.repeat(40)}\n`;
        allText += `【${tab.title || '未知頁面'}】\n`;
        allText += `${tab.url}\n`;
        allText += `（無法擷取此頁面內容）\n\n`;
      }
    }

    if (autoTranslateCheckbox.checked && !isMostlyChinese(allText)) {
      showStatus('正在翻譯所有分頁內容...', 'loading');
      allText = await translateText(allText, (current, total) => {
        showStatus(`正在翻譯 ${current}/${total} 區塊...`, 'loading');
      });
      showStatus(`批次擷取並翻譯完成（${validTabs.length} 個分頁）`, 'success');
    } else {
      showStatus(`批次擷取完成（${validTabs.length} 個分頁）`, 'success');
    }

    lastResultText = allText;
    resultsEl.innerHTML = renderPlainText(allText);
    copyResultBtn.disabled = false;
  } catch (err) {
    showStatus('錯誤：' + err.message, 'error');
  } finally {
    setButtonsDisabled(false);
  }
}

// === 複製結果 ===
async function copyResult() {
  if (!lastResultText) return;

  try {
    await navigator.clipboard.writeText(lastResultText);
    showToast('已複製到剪貼簿！');
  } catch {
    showStatus('複製失敗，請手動選取複製', 'error');
  }
}

function showToast(msg) {
  let toast = document.querySelector('.copy-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.className = 'copy-toast';
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 2000);
}

// === UI 輔助 ===
function showStatus(msg, type) {
  statusEl.textContent = msg;
  statusEl.className = 'status ' + type;
}

function setButtonsDisabled(disabled) {
  extractCurrentBtn.disabled = disabled;
  extractAllBtn.disabled = disabled;
}

// === 純文字渲染（含 XSS 防護） ===
function escapeHtml(str) {
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
  return str.replace(/[&<>"']/g, c => map[c]);
}

function renderPlainText(text) {
  let html = escapeHtml(text);
  // URL 轉可點擊連結
  html = html.replace(/(https?:\/\/[^\s<]+)/g,
    '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
  // 換行轉 <br>
  html = html.replace(/\n/g, '<br>');
  return html;
}
