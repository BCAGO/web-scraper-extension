// content.js — 擷取網頁純文字內容

function extractPageContent() {
  return {
    title: document.title || '',
    url: window.location.href || '',
    content: document.body.innerText || ''
  };
}

extractPageContent();
