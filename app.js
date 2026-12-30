const bookArea = document.querySelector('#bookArea');
const searchInput = document.querySelector('#searchInput');
const modalBackdrop = document.querySelector('#modalBackdrop');
const modalBody = document.querySelector('#modalBody');
const authScreen = document.querySelector('#authScreen');
let currentBook = null;
let currentDocumentId = null;
let ocrWorkerPromise = null;
let activeOcrPage = 0;
let readingSegments = [];
let speechVoices = [];
let isNarrating = false;
let isPaused = false;
let saveTimer;
let toastTimer;
let narrationTimer;
let searchTimer;
let authMode = 'login';
let pendingAuthAction = null;
let progress = { segmentIndex: 0, wordOffset: 0, scrollPercent: 0 };
let highlights = [];
let highlightContainer = null;
let currentPage = 0;
let totalPages = 0;
let voicesBound = false;
const SEGMENTS_PER_PAGE = 60;

const sidebarEl = document.querySelector('#sidebar');
if (sidebarEl) {
  sidebarEl.setAttribute('inert', '');
  sidebarEl.setAttribute('aria-hidden', 'true');
}

const escapeHTML = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const sentenceSegmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'sentence' }) : null;
const wordSegmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : null;

let audioRecorder = null;
let audioChunks = [];
let audioStream = null;
let audioWatcher = null;
let audioProgressSnapshot = null;
let audioMimeType = 'audio/webm';

function pickAudioMimeType() {
  if (!window.MediaRecorder) return '';
  const candidates = ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
  return candidates.find(type => MediaRecorder.isTypeSupported(type)) || '';
}

function stopAudioTracks() {
  if (audioStream) audioStream.getTracks().forEach(t => t.stop());
  audioStream = null;
}

function restoreProgressSnapshot() {
  if (!audioProgressSnapshot) return;
  progress = { ...audioProgressSnapshot };
  audioProgressSnapshot = null;
  highlightPosition();
  apiProgress();
}

let isRecordingStarting = false;
async function downloadFullAudio() {
  if (isRecordingStarting || (audioRecorder && audioRecorder.state !== 'inactive')) {
    return toast('A recording is already in progress.');
  }

  if (!currentBook || !readingSegments.length) return toast('Upload a book first.');
  if (!('speechSynthesis' in window)) return toast('Read aloud is not supported in this browser.');
  if (!window.isSecureContext) return toast('Audio capture requires HTTPS or localhost.');

  if (!navigator.mediaDevices?.getDisplayMedia || !window.MediaRecorder) return toast('Audio capture is not supported in this browser.');

  const mimeType = pickAudioMimeType();
  if (!mimeType) return toast('This browser does not support a recordable audio format.');
  if (!confirm('To save the full book audio, pick THIS tab and tick "Share tab audio". Narration runs from the start; your reading position is restored afterwards. Continue?')) return;

  isRecordingStarting = true;
  audioProgressSnapshot = { ...progress };

  try {
    audioStream = await navigator.mediaDevices.getDisplayMedia({ video: { width: 320, height: 180 }, audio: true });
    const audioTracks = audioStream.getAudioTracks();
    if (!audioTracks.length) {
      stopAudioTracks();
      audioProgressSnapshot = null;
      isRecordingStarting = false;
      return toast('No audio shared. Enable "Share tab audio" and retry.');
    }
    audioMimeType = mimeType;
    audioRecorder = new MediaRecorder(new MediaStream(audioTracks), { mimeType });
    audioChunks = [];
    audioRecorder.ondataavailable = e => { if (e.data && e.data.size > 0) audioChunks.push(e.data); };
    audioRecorder.onerror = event => {
      toast(`Recording error: ${event.error?.message || 'unknown'}`);
      stopAudioTracks();
      clearInterval(audioWatcher);
      audioRecorder = null;
      audioChunks = [];
      isRecordingStarting = false;
      restoreProgressSnapshot();
      updateSpeechControls();
    };
    audioRecorder.onstop = saveAudioRecording;
    audioTracks[0].addEventListener('ended', () => {
      if (isNarrating || isPaused) stopNarration();
      if (audioRecorder && audioRecorder.state === 'recording') audioRecorder.stop();
    });
    audioRecorder.start(1000);
    cancelNarration();

    progress = { ...progress, segmentIndex: 0, wordOffset: 0 };
    if (typeof goToPage === 'function') goToPage(0, true);

    highlightPosition();
    startNarration();
    updateSpeechControls();
    setTimeout(() => {
      if (!isNarrating) {
        if (audioRecorder && audioRecorder.state === 'recording') audioRecorder.stop();
        isRecordingStarting = false;
        return;
      }
      clearInterval(audioWatcher);
      audioWatcher = setInterval(() => {
        if (!isNarrating && !isPaused) {
          clearInterval(audioWatcher);
          setTimeout(() => { if (audioRecorder && audioRecorder.state === 'recording') audioRecorder.stop(); }, 1500);
        }
      }, 500);
    }, 500);
    const statusEl = document.querySelector('#speechStatus');
    if (statusEl) statusEl.textContent = 'Recording full book…';
    toast('Recording… narration saves automatically at the end.');
    isRecordingStarting = false;
  } catch (error) {
    if (error.name !== 'NotAllowedError' && error.name !== 'AbortError') toast(`Audio capture failed: ${error.message}`);
    cancelNarration();
    stopAudioTracks();
    audioRecorder = null;
    audioChunks = [];
    isRecordingStarting = false;
    restoreProgressSnapshot();
    updateSpeechControls();
  }
}

function saveAudioRecording() {
  clearInterval(audioWatcher);
  const chunks = audioChunks.slice();
  const mime = audioRecorder?.mimeType || audioMimeType || 'audio/webm';
  audioChunks = [];
  audioRecorder = null;
  stopAudioTracks();
  restoreProgressSnapshot();
  updateSpeechControls();
  if (!chunks.length) return toast('No audio was captured.');
  const blob = new Blob(chunks, { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  const safeTitle = (currentBook?.title || 'book').replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'book';
  const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';
  anchor.download = `${safeTitle}_full_audio.${ext}`;
  anchor.target = '_blank';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast('Full book audio downloaded.');
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    credentials: 'same-origin',
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers },
  });
  if (response.status === 204) return null;
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || 'The request could not be completed.');
    error.status = response.status;
    if (response.status === 401 && typeof window !== 'undefined' && window.__marginHandle401) {
      window.__marginHandle401();
    }
    throw error;
  }
  return result;
}

function showAuth(message = '') {
  document.body.classList.remove('signed-in');
  document.body.classList.add('auth-ready');
  document.body.classList.add('app-ready');
  authScreen.classList.add('open');
  authScreen.setAttribute('aria-hidden', 'false');
  document.querySelector('.app-shell').setAttribute('inert', '');
  const closeBtn = document.querySelector('#authClose');
  if (closeBtn) closeBtn.hidden = false;
  document.querySelector('#authError').textContent = message;
  document.querySelector('#usernameInput').focus();
}

function showApplication(username) {
  const initial = (username || '?').slice(0, 1).toUpperCase();
  document.body.classList.add('signed-in');
  document.body.classList.add('auth-ready');
  document.body.classList.add('app-ready');
  authScreen.classList.remove('open');
  authScreen.setAttribute('aria-hidden', 'true');
  document.querySelector('.app-shell').removeAttribute('inert');
  document.querySelector('#currentUsername').textContent = username;
  document.querySelector('.workspace-copy strong').textContent = `${username}'s library`;
  const workspaceInitial = document.querySelector('.workspace-avatar .workspace-initial');
  if (workspaceInitial) workspaceInitial.textContent = initial;
  document.querySelector('.profile-avatar').textContent = initial;
  document.querySelector('.profile-row small').textContent = 'Signed in';
  document.querySelector('#logoutButton').textContent = 'Sign out';
}

function showGuestMode() {
  document.body.classList.remove('signed-in');
  document.body.classList.add('app-ready');
  authScreen.classList.remove('open');
  authScreen.setAttribute('aria-hidden', 'true');
  document.querySelector('.app-shell').removeAttribute('inert');
  document.querySelector('#currentUsername').textContent = 'Guest';
  document.querySelector('.workspace-copy strong').textContent = 'Local library';
  const workspaceInitial = document.querySelector('.workspace-avatar .workspace-initial');
  if (workspaceInitial) workspaceInitial.textContent = '';
  document.querySelector('.profile-avatar').textContent = 'G';
  document.querySelector('.profile-row small').textContent = 'Not signed in';
  document.querySelector('#logoutButton').textContent = 'Sign in';
}

function requireAuth(action) {
  if (document.body.classList.contains('signed-in')) {
    return true;
  }
  pendingAuthAction = action || null;
  setAuthMode('login');
  showAuth();
  return false;
}

function setAuthMode(mode) {
  authMode = mode;
  const registering = mode === 'register';
  document.querySelector('#authTitle').textContent = registering ? 'Make it yours.' : 'Welcome back.';
  document.querySelector('#authSubtitle').textContent = registering ? 'Create an account and keep your reading private.' : 'Sign in to continue reading where you left off.';
  document.querySelector('#authSubmit').innerHTML = registering ? 'Create account <span>→</span>' : 'Sign in <span>→</span>';
  document.querySelector('#authSwitchPrompt').textContent = registering ? 'Already have an account?' : 'New here?';
  document.querySelector('#authSwitch').textContent = registering ? 'Sign in' : 'Create an account';
  document.querySelector('#passwordInput').autocomplete = registering ? 'new-password' : 'current-password';
  document.querySelector('#passwordInput').minLength = registering ? 12 : 1;
  document.querySelector('#authError').textContent = '';
}

let previousFocus = null;

function showModal(content, className = '') {
  previousFocus = document.activeElement;
  modalBody.innerHTML = content;
  document.querySelector('#modal').className = `modal ${className}`.trim();
  modalBackdrop.classList.add('open');
  modalBackdrop.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  document.querySelector('.app-shell').setAttribute('inert', '');
  document.querySelector('#closeModal').focus();
}

function closeModal() {
  modalBackdrop.classList.remove('open');
  modalBackdrop.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
  if (!authScreen.classList.contains('open')) {
    document.querySelector('.app-shell').removeAttribute('inert');
  }
  if (previousFocus && typeof previousFocus.focus === 'function') {
    previousFocus.focus();
    previousFocus = null;
  }
}

function toast(message) {
  const element = document.querySelector('#toast');
  if (element && !element.hasAttribute('role')) {
    element.setAttribute('role', 'status');
    element.setAttribute('aria-live', 'polite');
  }
  element.textContent = message;
  element.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove('show'), 3200);
}

function apiProgress(keepalive = false) {
  if (!currentBook) return Promise.resolve();
  if (!document.body.classList.contains('signed-in')) return Promise.resolve();
  const payload = JSON.stringify(progress);
  if (keepalive) return fetch('/api/progress', { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: payload, keepalive: true }).catch(() => { });
  return api('/api/progress', { method: 'PUT', body: payload }).catch(() => { });
}

let progressLastSaved = 0;
const PROGRESS_MIN_INTERVAL = 2000;
function scheduleProgressSave() {
  clearTimeout(saveTimer);
  const since = Date.now() - progressLastSaved;
  if (since >= PROGRESS_MIN_INTERVAL) {
    progressLastSaved = Date.now();
    apiProgress();
    return;
  }
  saveTimer = setTimeout(() => {
    progressLastSaved = Date.now();
    apiProgress();
  }, PROGRESS_MIN_INTERVAL - since);
}

function currentUserScope() {
  const raw = document.querySelector('#currentUsername')?.textContent || 'guest';
  return raw.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'guest';
}
function highlightsKey() {
  if (!currentBook) return 'margin-highlights::draft';
  return `margin-highlights::${currentUserScope()}::${currentBook.title}`;
}

function loadHighlights() {
  highlights = [];
  if (!currentBook) return;
  try {
    const raw = localStorage.getItem(highlightsKey());
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) highlights = parsed;
      else { console.warn('[margin] highlights not an array — resetting'); highlights = []; }
    }
  } catch (error) {
    console.warn('[margin] failed to parse highlights; resetting', error);
    try { localStorage.removeItem(highlightsKey()); } catch { /* storage disabled */ }
    highlights = [];
  }
}

function saveHighlights() {
  if (!currentBook) return;
  try { localStorage.setItem(highlightsKey(), JSON.stringify(highlights)); } catch { /* storage disabled */ }
}

function applyHighlights() {
  document.querySelectorAll('.reader-word.highlighted').forEach(node => node.classList.remove('highlighted'));
  if (!highlights.length) return;
  for (const h of highlights) {
    const sentences = document.querySelectorAll(`.reader-sentence[data-segment-index="${h.segmentIndex}"]`);
    if (!sentences.length) continue;
    for (const sentence of sentences) {
      const start = Math.min(h.wordStart, h.wordEnd);
      const end = Math.max(h.wordStart, h.wordEnd);
      for (let i = start; i <= end; i++) {
        const word = sentence.querySelector(`.reader-word[data-word-index="${i}"]`);
        if (word) word.classList.add('highlighted');
      }
    }
  }
}

function captureSelectionHighlight() {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const reader = document.querySelector('#readerDocument');
  if (!reader) return null;
  const range = selection.getRangeAt(0);
  if (!reader.contains(range.commonAncestorContainer)) return null;

  const groups = new Map();
  const sentences = [...reader.querySelectorAll('.reader-sentence')].filter(s => range.intersectsNode(s));

  for (const sentence of sentences) {
    const segmentIndex = Number(sentence.dataset.segmentIndex);
    if (!Number.isFinite(segmentIndex)) continue;

    let minWord = Infinity;
    let maxWord = -1;

    for (const word of sentence.querySelectorAll('.reader-word')) {
      if (range.intersectsNode(word)) {
        const wordIndex = Number(word.dataset.wordIndex);
        if (Number.isFinite(wordIndex)) {
          minWord = Math.min(minWord, wordIndex);
          maxWord = Math.max(maxWord, wordIndex);
        }
      }
    }

    if (maxWord >= 0) {
      groups.set(segmentIndex, { start: minWord, end: maxWord });
    }
  }

  if (!groups.size) return null;
  const result = [];
  for (const [segmentIndex, indices] of groups) {
    result.push({ segmentIndex, wordStart: indices.start, wordEnd: indices.end });
  }
  return result;
}

function ensureHighlightButton() {
  if (highlightContainer) return highlightContainer;
  const container = document.createElement('div');
  container.className = 'highlight-popover-container';
  container.style.position = 'fixed';
  container.style.zIndex = '30';
  container.style.display = 'none';
  container.style.gap = '4px';
  container.style.background = 'var(--green)';
  container.style.padding = '4px';
  container.style.borderRadius = '6px';
  container.style.boxShadow = '0 6px 20px rgba(16, 26, 18, 0.2)';
  container.style.transform = 'translate(-50%, 0)';

  const btnHighlight = document.createElement('button');
  btnHighlight.type = 'button';
  btnHighlight.textContent = 'Highlight';
  btnHighlight.style.padding = '6px 10px';
  btnHighlight.style.borderRadius = '4px';
  btnHighlight.style.border = 'none';
  btnHighlight.style.background = 'transparent';
  btnHighlight.style.color = '#fff';
  btnHighlight.style.cursor = 'pointer';
  btnHighlight.style.fontSize = '11px';
  btnHighlight.style.fontWeight = '600';

  const btnStart = document.createElement('button');
  btnStart.type = 'button';
  btnStart.textContent = 'Start here';
  btnStart.style.padding = '6px 10px';
  btnStart.style.borderRadius = '4px';
  btnStart.style.border = 'none';
  btnStart.style.background = 'transparent';
  btnStart.style.color = '#fff';
  btnStart.style.cursor = 'pointer';
  btnStart.style.fontSize = '11px';
  btnStart.style.fontWeight = '600';

  [btnHighlight, btnStart].forEach(btn => {
    btn.addEventListener('mouseenter', () => btn.style.background = 'var(--green-dark)');
    btn.addEventListener('mouseleave', () => btn.style.background = 'transparent');
    btn.addEventListener('mousedown', event => event.preventDefault());
  });

  btnHighlight.addEventListener('click', () => {
    const groups = captureSelectionHighlight();
    const selectionText = window.getSelection()?.toString().trim() || '';
    hideHighlightButton();
    if (!groups) return;
    highlights.push(...groups);
    applyHighlights();
    saveHighlights();
    if (selectionText) api('/api/highlights', { method: 'POST', body: JSON.stringify({ documentId: currentDocumentId, text: selectionText, location: { groups, segmentIndex: progress.segmentIndex } }) }).catch(() => {});
    window.getSelection()?.removeAllRanges();
    toast('Highlight saved.');
  });

  btnStart.addEventListener('click', () => {
    const selection = window.getSelection();
    if (!selection.isCollapsed && selection.rangeCount > 0) {
      let node = selection.getRangeAt(0).startContainer;
      if (node.nodeType === 3) node = node.parentNode;
      const sentence = node.closest('.reader-sentence');
      hideHighlightButton();
      window.getSelection()?.removeAllRanges();
      if (sentence) setStartFromSentence(sentence);
    }
  });

  const btnExplain = document.createElement('button');
  btnExplain.type = 'button';
  btnExplain.textContent = 'Explain';
  Object.assign(btnExplain.style, { padding: '6px 10px', borderRadius: '4px', border: 'none', background: 'transparent', color: '#fff', cursor: 'pointer', fontSize: '11px', fontWeight: '600' });
  btnExplain.addEventListener('mouseenter', () => btnExplain.style.background = 'var(--green-dark)');
  btnExplain.addEventListener('mouseleave', () => btnExplain.style.background = 'transparent');
  btnExplain.addEventListener('mousedown', event => event.preventDefault());
  btnExplain.addEventListener('click', () => {
    const selectedText = window.getSelection()?.toString().trim() || '';
    hideHighlightButton();
    window.getSelection()?.removeAllRanges();
    if (selectedText) openExplain(selectedText);
  });

  container.appendChild(btnHighlight);
  container.appendChild(btnExplain);
  container.appendChild(btnStart);
  document.body.appendChild(container);
  highlightContainer = container;
  return container;
}

function showHighlightButton(x, y) {
  const container = ensureHighlightButton();
  container.style.left = `${x}px`;
  container.style.top = `${Math.max(8, y)}px`;
  container.style.display = 'flex';
}

function hideHighlightButton() {
  if (highlightContainer) highlightContainer.style.display = 'none';
}

function pickBehavior() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

function setStartFromSentence(node) {
  if (!node) return;
  const idx = Number(node.dataset.segmentIndex);
  if (!Number.isFinite(idx)) return;
  const wasReading = isNarrating || isPaused;
  cancelNarration();
  progress = { ...progress, segmentIndex: idx, wordOffset: 0 };
  highlightPosition();
  scheduleProgressSave();
  node.scrollIntoView({ behavior: pickBehavior(), block: 'center' });
  toast('Reading will start from here.');
  if (wasReading) startNarration();
}

function setStartFromViewport() {
  const activePage = document.querySelector('.book-page.active');
  if (!activePage) return;
  const firstSentence = activePage.querySelector('.reader-sentence');
  if (!firstSentence) {
    toast('This page has no text to start from.');
    return;
  }
  setStartFromSentence(firstSentence);
}

function downloadReaderPdf() {
  if (!currentBook) return;
  document.body.classList.add('printing-reader');
  const cleanup = () => {
    document.body.classList.remove('printing-reader');
    window.removeEventListener('afterprint', cleanup);
  };
  window.addEventListener('afterprint', cleanup);
  setTimeout(() => window.print(), 60);
}

function sentenceTokens(text) {
  if (sentenceSegmenter) return [...sentenceSegmenter.segment(text)].map(item => item.segment);
  return text.match(/[^.!?]+(?:[.!?]+["'”’)]*|$)\s*/g) || [text];
}

function renderSentenceWords(text) {
  let markup = '';
  const tokens = wordSegmenter ? [...wordSegmenter.segment(text)] : [...text.matchAll(/\S+|\s+/g)].map(match => ({ segment: match[0], index: match.index, isWordLike: /^\S/.test(match[0]) }));
  const wordRanges = [];
  let nextWord = 0;
  for (const token of tokens) {
    if (token.isWordLike) {
      const word = nextWord++;
      wordRanges.push({ start: token.index, end: token.index + token.segment.length });
      markup += `<span class="reader-word" data-word-index="${word}">${escapeHTML(token.segment)}</span>`;
    } else markup += escapeHTML(token.segment);
  }
  return { markup, wordRanges };
}

function renderEmpty() {
  cancelNarration();
  stopReadingTimer();
  currentBook = null;
  currentDocumentId = null;
  readingSegments = [];
  progress = { segmentIndex: 0, wordOffset: 0, scrollPercent: 0 };
  document.querySelector('#navBookCount').textContent = '0';
  document.querySelector('#welcomeTitle').textContent = 'One book. The whole story.';
  document.querySelector('#welcomeSubtitle').textContent = 'Upload a book and read it from beginning to end in one continuous view.';
  document.querySelector('#libraryEyebrow').textContent = 'YOUR READING SPACE';
  document.querySelector('#libraryTitle').textContent = 'Your book';
  bookArea.innerHTML = `<button class="empty-upload" id="emptyUpload"><span class="empty-upload-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v14"/><path d="m6 9 6-6 6 6"/><path d="M4 21h16"/></svg></span><strong>Start with one book</strong><span>Choose an EPUB, PDF, TXT, or Markdown file.</span><span class="empty-upload-action">Choose a book <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="empty-upload-arrow"><path d="M5 12h14"/><path d="m13 6 6 6-6 6"/></svg></span></button>`;
  document.querySelector('#emptyUpload').addEventListener('click', openUpload);
}

function renderBook(book) {
  cancelNarration();
  currentBook = book;
  currentDocumentId = book.documentId || null;
  if (currentDocumentId) startReadingTimer(); else stopReadingTimer();
  loadHighlights();
  progress = { segmentIndex: 0, wordOffset: 0, scrollPercent: 0, ...(book.progress || {}) };
  readingSegments = [];
  document.querySelector('#navBookCount').textContent = '1';
  document.querySelector('#welcomeTitle').textContent = 'Settle in. It’s all here.';
  document.querySelector('#welcomeSubtitle').textContent = 'Your whole book, presented page by page.';
  document.querySelector('#libraryEyebrow').textContent = 'NOW READING';
  document.querySelector('#libraryTitle').textContent = book.title;

  const pages = [];
  let currentPageMarkup = '';
  let currentPageSegmentCount = 0;

  book.chapters.forEach((chapter, chapterIndex) => {
    const paragraphs = chapter.text.split(/\n\s*\n/).map(value => value.trim()).filter(Boolean);
    const body = paragraphs.length ? paragraphs : [chapter.text.trim()].filter(Boolean);

    body.forEach((paragraph, paragraphIndex) => {
      let sentenceMarkup = '';
      for (const rawSentence of sentenceTokens(paragraph)) {
        const leading = rawSentence.match(/^\s*/)?.[0] || '';
        const trailing = rawSentence.match(/\s*$/)?.[0] || '';
        const text = rawSentence.trim();
        if (!text) { sentenceMarkup += escapeHTML(rawSentence); continue; }

        if (currentPageSegmentCount >= SEGMENTS_PER_PAGE) {
          pages.push(currentPageMarkup);
          currentPageMarkup = '';
          currentPageSegmentCount = 0;
        }

        const segmentIndex = readingSegments.length;
        const wordData = renderSentenceWords(text);
        readingSegments.push({ text, chapterIndex, paragraphIndex, wordRanges: wordData.wordRanges });

        sentenceMarkup += `${escapeHTML(leading)}<span class="reader-sentence" data-segment-index="${segmentIndex}">${wordData.markup}</span>${escapeHTML(trailing)}`;
        currentPageSegmentCount++;
      }
      currentPageMarkup += `<p class="reader-paragraph">${sentenceMarkup}</p>`;
    });
  });
  if (currentPageMarkup) pages.push(currentPageMarkup);
  totalPages = pages.length;

  progress.segmentIndex = Math.min(progress.segmentIndex, Math.max(0, readingSegments.length - 1));
  currentPage = Math.floor(progress.segmentIndex / SEGMENTS_PER_PAGE);
  if (currentPage >= totalPages) currentPage = Math.max(0, totalPages - 1);

  let pagesHtml = '';
  pages.forEach((html, index) => {
    pagesHtml += `<div class="book-page ${index === currentPage ? 'active' : ''}" data-page-index="${index}">${html}</div>`;
  });

  bookArea.innerHTML = `<article class="reader-book">
    <header class="reader-book-header">
      <div class="reader-book-heading">
        <span class="modal-kicker">YOUR BOOK · ${escapeHTML((book.format || 'txt').toUpperCase())}</span>
        <h2>${escapeHTML(book.title)}</h2>
        <p>${escapeHTML(book.author || 'Uploaded book')}</p>
      </div>
      <div class="reader-book-actions">
        <button class="reader-action" id="askBookBtn">Ask this book</button>
        <button class="reader-action" id="setStartBtn">Set Start Here</button>
        <button class="reader-action" id="downloadPdfBtn">Download PDF</button>
        <button class="reader-action" id="removeBook">Remove</button>
        <button class="reader-action reader-action-primary" id="replaceBook">Replace</button>
      </div>
    </header>
    <div class="reading-toolbar">
      <div class="speech-controls">
        <button class="speech-button speech-start" id="speechStart"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg> <span>Start reading</span></button>
        <button class="speech-button" id="speechPause" disabled><svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg> <span>Pause</span></button>
        <button class="speech-button speech-stop" id="speechStop" disabled><svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1"/></svg> <span>Stop</span></button>
        <button class="speech-button speech-download" id="downloadAudioBtn"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg> <span>Audio</span></button>
      </div>
      <div class="voice-settings">
        <label for="voiceSelect">Voice</label><select id="voiceSelect"><option value="">Default</option></select>
        <label for="rateSelect">Speed</label><select id="rateSelect"><option value="0.8">0.8×</option><option value="1" selected>1×</option><option value="1.2">1.2×</option><option value="1.5">1.5×</option></select>
      </div>
      <span class="speech-status" id="speechStatus" aria-live="polite">Ready</span>
    </div>
    <div class="reader-progress">
      <span>Progress</span>
      <div class="reader-progress-track"><i id="progressBar"></i></div>
      <span id="progressPercent">0%</span>
    </div>
    <div class="reader-document" id="readerDocument">
      <div class="reader-pages-container">${pagesHtml}</div>
    </div>
    <div class="pagination-controls">
      <button id="prevPageBtn" class="page-btn" ${currentPage === 0 ? 'disabled' : ''}>← Previous</button>
      <span id="pageIndicator" aria-live="polite">Page ${currentPage + 1} of ${totalPages}</span>
      <button id="nextPageBtn" class="page-btn" ${currentPage === totalPages - 1 ? 'disabled' : ''}>Next →</button>
    </div>
  </article>`;

  document.querySelector('#replaceBook').addEventListener('click', openUpload);
  document.querySelector('#removeBook').addEventListener('click', async () => {
    if (!confirm('Remove this book from your account?')) return;
    cancelNarration();
    try {
      await api('/api/books', { method: 'DELETE' });
      try { localStorage.removeItem(highlightsKey()); } catch { /* storage disabled */ }
      highlights = [];
      renderEmpty();
      toast('Book removed');
    } catch (error) { toast(error.message); }
  });

  document.querySelector('#speechStart').addEventListener('click', startNarration);
  document.querySelector('#speechPause').addEventListener('click', toggleNarrationPause);
  document.querySelector('#speechStop').addEventListener('click', stopNarration);
  document.querySelector('#downloadAudioBtn').addEventListener('click', downloadFullAudio);
  document.querySelector('#downloadPdfBtn').addEventListener('click', downloadReaderPdf);
  document.querySelector('#setStartBtn').addEventListener('click', setStartFromViewport);
  document.querySelector('#askBookBtn').addEventListener('click', openBookChat);

  document.querySelector('#readerDocument').addEventListener('click', (e) => {
    if (!window.getSelection().isCollapsed) return;
    const sentence = e.target.closest('.reader-sentence');
    if (sentence) setStartFromSentence(sentence);
  });

  document.querySelector('#prevPageBtn').addEventListener('click', () => { goToPage(currentPage - 1); });
  document.querySelector('#nextPageBtn').addEventListener('click', () => { goToPage(currentPage + 1); });

  configureVoices();

  requestAnimationFrame(() => {
    highlightPosition();
    updateReadProgress();
    applyHighlights();
  });
}

function goToPage(pageIndex, preserveProgress = false) {
  if (pageIndex < 0 || pageIndex >= totalPages) return;
  currentPage = pageIndex;
  document.querySelectorAll('.book-page').forEach((p, i) => p.classList.toggle('active', i === pageIndex));

  const indicator = document.querySelector('#pageIndicator');
  if (indicator) indicator.textContent = `Page ${pageIndex + 1} of ${totalPages}`;

  const prevBtn = document.querySelector('#prevPageBtn');
  const nextBtn = document.querySelector('#nextPageBtn');
  if (prevBtn) prevBtn.disabled = pageIndex === 0;
  if (nextBtn) nextBtn.disabled = pageIndex === totalPages - 1;

  if (!isNarrating && !isPaused && !preserveProgress) {
    progress.segmentIndex = pageIndex * SEGMENTS_PER_PAGE;
    progress.wordOffset = 0;
    highlightPosition();
    updateReadProgress();
    scheduleProgressSave();
  }
}

function updateReadProgress() {
  const bar = document.querySelector('#progressBar');
  const label = document.querySelector('#progressPercent');
  if (!bar || !label) return;
  const percent = readingSegments.length > 0 ? Math.round((progress.segmentIndex / readingSegments.length) * 100) : 0;
  bar.style.width = `${percent}%`;
  label.textContent = `${percent}%`;
}

function configureVoices() {
  const voiceSelect = document.querySelector('#voiceSelect');

  function populateVoiceOptions(select) {
    if (!select) return;
    speechVoices = speechSynthesis.getVoices();
    let savedVoice = '';
    try { savedVoice = localStorage.getItem('margin-voice') || ''; } catch { /* storage disabled */ }
    const oldValue = select.value || savedVoice || '';
    select.innerHTML = '<option value="">System default</option>';
    if (!speechVoices.length) return;
    speechVoices.forEach((voice) => {
      const option = document.createElement('option');
      option.value = voice.name;
      option.textContent = `${voice.name} · ${voice.lang}`;
      select.append(option);
    });
    if ([...select.options].some(option => option.value === oldValue)) select.value = oldValue;
  };

  if (voiceSelect) populateVoiceOptions(voiceSelect);

  if (!voicesBound) {
    voicesBound = true;
    speechSynthesis.addEventListener('voiceschanged', () => {
      const current = document.querySelector('#voiceSelect');
      if (current) populateVoiceOptions(current);
    });
  }

  const rateSelect = document.querySelector('#rateSelect');
  let savedRate = null;
  try { savedRate = localStorage.getItem('margin-rate'); } catch { /* storage disabled */ }
  if (rateSelect) {
    const allowed = ['0.8', '1', '1.2', '1.5'];
    if (allowed.includes(savedRate)) rateSelect.value = savedRate;
    rateSelect.onchange = () => { try { localStorage.setItem('margin-rate', rateSelect.value); } catch { /* storage disabled */ } };
  }

  if (voiceSelect) voiceSelect.onchange = () => { try { localStorage.setItem('margin-voice', voiceSelect.value); } catch { /* storage disabled */ } };
}

function highlightPosition() {
  document.querySelectorAll('.reader-sentence.reading-current').forEach(node => node.classList.remove('reading-current'));
  document.querySelectorAll('.reader-word.reading-current-word').forEach(node => node.classList.remove('reading-current-word'));

  const sentence = document.querySelector(`.reader-sentence[data-segment-index="${progress.segmentIndex}"]`);
  if (!sentence) return;

  sentence.classList.add('reading-current');
  const word = sentence.querySelector(`.reader-word[data-word-index="${progress.wordOffset}"]`);
  if (word) word.classList.add('reading-current-word');
}

function scrollToCurrentSentence() {
  const sentence = document.querySelector(`.reader-sentence[data-segment-index="${progress.segmentIndex}"]`);
  if (sentence) sentence.scrollIntoView({ behavior: pickBehavior(), block: 'center' });
}

function updateSpeechControls() {
  const start = document.querySelector('#speechStart');
  const pause = document.querySelector('#speechPause');
  const stop = document.querySelector('#speechStop');
  const download = document.querySelector('#downloadAudioBtn');
  const status = document.querySelector('#speechStatus');
  if (!start || !pause || !stop || !status) return;
  start.disabled = isNarrating && !isPaused;

  if (isPaused) start.querySelector('span').textContent = 'Resume reading';
  else if (progress.segmentIndex >= readingSegments.length) start.querySelector('span').textContent = 'Read again';
  else if (progress.segmentIndex > 0) start.querySelector('span').textContent = 'Continue reading';
  else start.querySelector('span').textContent = 'Start reading';

  pause.disabled = !isNarrating && !isPaused;
  pause.querySelector('span').textContent = isPaused ? 'Resume' : 'Pause';
  stop.disabled = !isNarrating && !isPaused;
  if (download) download.disabled = Boolean(audioRecorder && audioRecorder.state === 'recording');
  status.textContent = isPaused ? 'Paused' : isNarrating ? 'Reading aloud…' : 'Ready when you are';
}
function selectedVoice() {
  const value = document.querySelector('#voiceSelect')?.value;
  return value === '' || value === undefined ? null : speechVoices.find(v => v.name === value) || null;
}

function startNarration() {
  if (!('speechSynthesis' in window) || !readingSegments.length) { toast('Read aloud is not available in this browser.'); return; }
  if (isPaused) {
    speechSynthesis.resume();
    isPaused = false;
    isNarrating = true;
    updateSpeechControls();
    return;
  }
  if (progress.segmentIndex >= readingSegments.length) progress = { ...progress, segmentIndex: 0, wordOffset: 0 };
  isNarrating = true;
  isPaused = false;
  speechSynthesis.cancel();
  clearTimeout(narrationTimer);
  updateSpeechControls();
  speakCurrentSegment();
}

function speakCurrentSegment() {
  if (!isNarrating || progress.segmentIndex >= readingSegments.length) {
    if (isNarrating) {
      isNarrating = false;
      isPaused = false;
      progress.segmentIndex = readingSegments.length;
      progress.wordOffset = 0;
      apiProgress();
      updateSpeechControls();
      toast('You reached the end of your book.');
    }
    return;
  }
  const segment = readingSegments[progress.segmentIndex];
  const startWord = Math.min(progress.wordOffset, Math.max(0, segment.wordRanges.length - 1));
  const startCharacter = segment.wordRanges[startWord]?.start || 0;
  const spokenText = segment.text.slice(startCharacter);
  if (!spokenText.trim()) {
    progress.segmentIndex += 1;
    progress.wordOffset = 0;
    clearTimeout(narrationTimer);
    narrationTimer = setTimeout(speakCurrentSegment, 10);
    return;
  }
  const utterance = new SpeechSynthesisUtterance(spokenText);
  const voice = selectedVoice();
  if (voice) utterance.voice = voice;
  utterance.rate = Number(document.querySelector('#rateSelect').value) || 1;
  highlightPosition();
  scrollToCurrentSentence();
  utterance.onboundary = event => {
    if (event.name !== 'word') return;
    const character = startCharacter + event.charIndex;
    const wordIndex = segment.wordRanges.findIndex(range => character >= range.start && character < range.end);
    if (wordIndex >= 0) {
      progress.wordOffset = wordIndex;
      highlightPosition();
      if (wordIndex % 5 === 0) scheduleProgressSave();
    }
  };
  utterance.onend = () => {
    if (!isNarrating || isPaused) return;
    progress.segmentIndex += 1;
    progress.wordOffset = 0;
    highlightPosition();
    scheduleProgressSave();
    clearTimeout(narrationTimer);
    narrationTimer = setTimeout(speakCurrentSegment, 45);
  };
  utterance.onerror = event => {
    if (event.error === 'canceled' || event.error === 'interrupted') return;
    isNarrating = false;
    isPaused = false;
    updateSpeechControls();
    toast('Read aloud stopped. Your place is saved.');
  };
  speechSynthesis.speak(utterance);
}

function toggleNarrationPause() {
  if (isPaused) return startNarration();
  if (!isNarrating) return;
  speechSynthesis.pause();
  isPaused = true;
  isNarrating = false;
  updateSpeechControls();
  apiProgress();
}

function stopNarration() {
  if (!isNarrating && !isPaused) return;
  isNarrating = false;
  isPaused = false;
  speechSynthesis.cancel();
  clearTimeout(narrationTimer);
  updateSpeechControls();
  apiProgress();
}

function cancelNarration() {
  isNarrating = false;
  isPaused = false;
  clearTimeout(narrationTimer);
  if ('speechSynthesis' in window) speechSynthesis.cancel();
}

function openUpload() {
  if (!requireAuth(openUpload)) return;
  if (currentBook && !confirm('This replaces your current book. Continue?')) return;
  cancelNarration();
  showModal(`<span class="modal-kicker">YOUR PRIVATE LIBRARY</span><h2 id="modalTitle">Choose a book to read.</h2><p>AI Reading keeps one book in your account and lays the whole text out as one continuous reader.</p><label class="upload-zone" id="uploadZone" for="bookFile"><span class="upload-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v14"/><path d="m6 9 6-6 6 6"/><path d="M4 21h16"/></svg></span><strong>Drop a book here or choose a file</strong><span class="upload-support">EPUB, PDF, TXT, Markdown, or DOCX · up to 14 MB</span><span class="upload-label">Choose file</span><input type="file" id="bookFile" accept=".epub,.pdf,.txt,.md,.docx,application/pdf,application/epub+zip,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown" /></label><p class="upload-note">Uploading a different book replaces your current book.</p><div id="uploadMessage" class="upload-message" aria-live="polite"></div>`, 'upload-dialog');
  const zone = document.querySelector('#uploadZone');
  const input = document.querySelector('#bookFile');
  input.addEventListener('change', () => { if (input.files[0]) importBook(input.files[0]); });
  for (const eventName of ['dragenter', 'dragover']) zone.addEventListener(eventName, event => { event.preventDefault(); zone.classList.add('dragging'); });
  for (const eventName of ['dragleave', 'drop']) zone.addEventListener(eventName, event => { event.preventDefault(); zone.classList.remove('dragging'); });
  zone.addEventListener('drop', event => { if (event.dataTransfer.files[0]) importBook(event.dataTransfer.files[0]); });
}

async function importBook(file) {
  if (file.size > 14 * 1024 * 1024) { setUploadError('This file is larger than 14 MB.'); return; }
  const message = document.querySelector('#uploadMessage');
  message.textContent = 'Opening your book…';
  message.classList.add('visible');
  try {
    const extension = file.name.split('.').pop().toLowerCase();
    let result;
    if (extension === 'txt' || extension === 'md') result = await readTextFile(file);
    else if (extension === 'pdf') result = await readPdf(file);
    else if (extension === 'epub') result = await readEpub(file);
    else if (extension === 'docx') result = await readDocx(file);
    else throw new Error('Choose an EPUB, PDF, TXT, Markdown, or DOCX file.');
    if (!result.chapters.some(chapter => chapter.text.trim())) throw new Error('No readable text was found in this file.');
    const title = result.title || file.name.replace(/\.[^.]+$/, '');
    const bookData = { title, author: result.author || '', format: extension, chapters: result.chapters };
    const savedBook = await api('/api/books', { method: 'PUT', body: JSON.stringify(bookData) });
    closeModal();
    renderBook({ ...bookData, documentId: savedBook.documentId, progress: { segmentIndex: 0, wordOffset: 0, scrollPercent: 0 } });
    toast('Your book is ready to read');
  } catch (error) { setUploadError(error.message || 'Could not open this book. Please try another file.'); }
}

function setUploadError(message) {
  const element = document.querySelector('#uploadMessage');
  if (element) { element.textContent = message; element.classList.add('visible', 'error'); }
  else toast(message);
}

async function readTextFile(file) {
  const text = (await file.text()).replaceAll('\r\n', '\n').replaceAll('\r', '\n');
  const headingMatch = text.match(/^#\s+(.+)$/m);
  const firstLine = text.split('\n').map(line => line.trim()).find(Boolean) || '';
  const title = headingMatch ? headingMatch[1].trim() : firstLine.slice(0, 120);
  return { title, author: '', chapters: [{ title: '', text }] };
}

async function readPdf(file) {
  const pdfjs = await import('./vendor/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const info = await pdf.getMetadata().catch(() => ({ info: {} }));
  const pages = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    let pageTextWasEmpty = content.items.length === 0;
    let text = '';
    let lastY = null;
    for (const item of content.items) {
      if (!('str' in item)) continue;
      const y = item.transform ? item.transform[5] : null;
      if (lastY !== null && y !== null && Math.abs(lastY - y) > 2) text += '\n\n';
      else if (text && !text.endsWith('\n')) text += ' ';
      text += item.str;
      if (item.hasEOL) text += '\n\n';
      lastY = y;
    }
    if (pageTextWasEmpty || text.trim().length < 20) {
      if (window.Tesseract) {
        try {
          const viewport = page.getViewport({ scale: 1.5 });
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
          if (!ocrWorkerPromise) {
            if (!confirm('This scanned PDF needs local OCR. The browser will download the open-source English language data once from jsDelivr; document pages are processed in your browser and are not uploaded. Continue?')) {
              throw new Error('OCR was cancelled. This scanned PDF was not imported.');
            }
            ocrWorkerPromise = window.Tesseract.createWorker('eng', 1, {
              workerPath: '/vendor/tesseract.worker.min.js',
              corePath: '/vendor/tesseract-core',
              langPath: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0',
              workerBlobURL: false,
              logger: event => {
                if (event.status === 'recognizing text' && Number.isFinite(event.progress)) {
                  const status = document.querySelector('#uploadMessage');
                  if (status) status.textContent = `Reading scanned page ${activeOcrPage}… ${Math.round(event.progress * 100)}%`;
                }
              },
            }).catch(error => {
              ocrWorkerPromise = null;
              throw error;
            });
          }
          const worker = await ocrWorkerPromise;
          activeOcrPage = pageNumber;
          const ocr = await worker.recognize(canvas);
          if (ocr.data?.text?.trim()) text = ocr.data.text.trim();
        } catch (error) {
          if (error.message?.includes('OCR was cancelled')) throw error;
          console.warn('[margin] OCR failed for PDF page', pageNumber, error);
        }
      }
    }
    pages.push({ title: `Page ${pageNumber}`, text: text.trim(), page: pageNumber });
  }
  return { title: info.info?.Title || '', author: info.info?.Author || '', chapters: pages.filter(page => page.text) };
}

async function readDocx(file) {
  if (!window.mammoth) throw new Error('The DOCX reader could not be loaded. Refresh and try again.');
  const result = await window.mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
  const text = (result.value || '').replace(/\r\n/g, '\n').trim();
  if (!text) throw new Error('No readable text was found in this DOCX.');
  return { title: file.name.replace(/\.[^.]+$/, ''), author: '', chapters: [{ title: '', text }] };
}

async function readEpub(file) {
  if (!window.JSZip) throw new Error('The EPUB reader could not be loaded. Refresh the page and try again.');
  const zip = await window.JSZip.loadAsync(file);
  const containerFile = zip.file('META-INF/container.xml');
  if (!containerFile) throw new Error('This EPUB is missing its book index.');
  const container = new DOMParser().parseFromString(await containerFile.async('string'), 'application/xml');
  const packagePath = container.getElementsByTagNameNS('*', 'rootfile')[0]?.getAttribute('full-path');
  if (!packagePath || !zip.file(packagePath)) throw new Error('Could not find the EPUB book index.');
  const opf = new DOMParser().parseFromString(await zip.file(packagePath).async('string'), 'application/xml');
  const manifestItems = [...opf.getElementsByTagNameNS('*', 'item')].filter(item => item.parentNode?.localName === 'manifest');
  const manifest = new Map(manifestItems.map(item => [item.getAttribute('id'), item]));
  const spine = opf.getElementsByTagNameNS('*', 'spine')[0];
  const pathPrefix = packagePath.includes('/') ? packagePath.slice(0, packagePath.lastIndexOf('/') + 1) : '';
  const resolveZipPath = href => {
    const parts = href.startsWith('/') ? [] : pathPrefix.split('/').filter(Boolean);
    let safeHref = href.split(/[?#]/, 1)[0];
    try { safeHref = decodeURIComponent(safeHref); } catch { /* keep raw */ }
    for (const part of safeHref.replace(/^\//, '').split('/')) {
      if (part === '..') parts.pop();
      else if (part && part !== '.') parts.push(part);
    }
    return parts.join('/');
  };
  const metadataText = name => [...opf.getElementsByTagNameNS('*', name)].map(node => node.textContent?.trim()).find(Boolean) || '';
  const chapters = [];
  for (const ref of spine?.getElementsByTagNameNS('*', 'itemref') || []) {
    const item = manifest.get(ref.getAttribute('idref'));
    if (!item || !/xhtml|html/i.test(item.getAttribute('media-type') || '')) continue;
    const entry = zip.file(resolveZipPath(item.getAttribute('href') || ''));
    if (!entry) continue;
    const doc = new DOMParser().parseFromString(await entry.async('string'), 'text/html');
    doc.querySelectorAll('script,style,svg,nav').forEach(node => node.remove());
    const headingElement = doc.querySelector('h1,h2,h3');
    const heading = headingElement?.textContent?.trim() || '';
    if (headingElement) headingElement.remove();
    const text = (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
    if (text) chapters.push({ title: heading, text });
  }
  if (!chapters.length) throw new Error('This EPUB did not contain readable chapters.');
  return { title: metadataText('title'), author: metadataText('creator'), chapters };
}

// Consumes the /api/rag/stream Server-Sent Events feed. Each frame is
// dispatched to a handler so the UI can render sources first, then tokens as
// they arrive, and finally the citation-verified answer.
async function streamGroundedAnswer(url, payload, handlers) {
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok || !response.body) {
    const failure = await response.json().catch(() => ({}));
    const error = new Error(failure.error || 'The assistant could not answer right now.');
    error.status = response.status;
    throw error;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finalPayload = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary;
    while ((boundary = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const event = /^event: (.+)$/m.exec(frame)?.[1];
      const data = /^data: (.+)$/m.exec(frame)?.[1];
      if (!event || !data) continue;
      const payload = JSON.parse(data);
      if (event === 'sources') handlers.onSources?.(payload.sources);
      if (event === 'token') handlers.onToken?.(payload.text);
      if (event === 'error') throw new Error(payload.error);
      if (event === 'done') { finalPayload = payload; handlers.onDone?.(payload); }
    }
  }
  if (!finalPayload) throw new Error('The connection closed before the answer finished.');
  return finalPayload;
}

async function openBookChat() {
  if (!requireAuth(openBookChat) || !currentBook) return toast('Upload a book before asking questions.');
  const { documents } = await api('/api/documents');
  const options = documents.map(document => `<option value="${document.id}" ${document.title === currentBook.title ? 'selected' : ''}>${escapeHTML(document.title)}</option>`).join('');
  showModal(`<span class="modal-kicker">GROUNDED BOOK CHAT</span><h2 id="modalTitle">Ask your books</h2><label for="chatDocs">Sources (select several for cross-book research)</label><select id="chatDocs" multiple size="4">${options}</select><div class="chat-form"><textarea id="chatQuestion" rows="3" placeholder="Ask for an explanation, summary, or source evidence… (Ctrl+Enter to send)"></textarea><button class="modal-secondary" id="chatSubmit">Ask</button></div><div id="chatAnswer" class="chat-answer" aria-live="polite"></div>`, 'wide-dialog');
  const submit = async () => {
    const question = document.querySelector('#chatQuestion').value.trim();
    const output = document.querySelector('#chatAnswer');
    const button = document.querySelector('#chatSubmit');
    if (!question) return toast('Type a question first.');
    const documentIds = [...document.querySelector('#chatDocs').selectedOptions].map(option => Number(option.value));
    if (!documentIds.length) return toast('Select at least one source book.');
    button.disabled = true;
    button.textContent = 'Thinking…';
    output.innerHTML = '<p class="chat-status">Retrieving passages…</p>';
    let streamed = '';
    const live = document.createElement('div');
    live.className = 'chat-live';
    let streamText = null;
    try {
      const done = await streamGroundedAnswer('/api/rag/stream', { question, documentIds }, {
        onSources: sources => {
          output.innerHTML = `<p class="chat-status">${sources.length} passage(s) retrieved. Generating a grounded answer…</p>`;
          output.appendChild(live);
          streamText = document.createElement('p');
          streamText.className = 'chat-stream';
          live.appendChild(streamText);
        },
        onToken: text => {
          streamed += text;
          if (streamText) streamText.textContent = streamed;
        },
      });
      output.innerHTML = renderGroundedAnswer(done);
    } catch (error) {
      output.innerHTML = `<p class="chat-error" role="alert">${escapeHTML(error.message)}</p><p class="chat-hint">Check that Ollama is running locally and that OLLAMA_MODEL is installed.</p>`;
    } finally {
      button.disabled = false;
      button.textContent = 'Ask';
    }
  };
  document.querySelector('#chatSubmit').addEventListener('click', submit);
  document.querySelector('#chatQuestion').addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submit(); }
  });
  document.querySelector('#chatQuestion').focus();
}

function renderGroundedAnswer(done) {
  const citations = (done.citations || []).map(citation => `<li><button class="citation-link" data-document-id="${citation.documentId}" data-title="${escapeHTML(citation.title)}" data-chapter="${escapeHTML(citation.chapter || '')}" data-page="${citation.pageNumber || ''}">[source:${citation.sourceIndex}] ${escapeHTML(citation.title)}${citation.chapter ? ` — ${escapeHTML(citation.chapter)}` : ''}${citation.pageNumber ? `, page ${citation.pageNumber}` : ''}</button><p>${escapeHTML(citation.passage)}</p></li>`).join('');
  const badges = [
    done.cached ? '<span class="chat-badge">cached</span>' : '',
    done.trace?.latencyMs != null ? `<span class="chat-badge">${Math.round(done.trace.latencyMs)} ms</span>` : '',
    done.trace?.citationCoverage != null ? `<span class="chat-badge">${Math.round(done.trace.citationCoverage * 100)}% cited</span>` : '',
  ].join('');
  const warning = done.trace?.uncitedClaimCount ? `<p class="grounding-warning">Grounding check: ${done.trace.uncitedClaimCount} generated statement(s) lacked a valid citation and were removed. Review the sources before relying on them.</p>` : '';
  return `<div class="chat-badges">${badges}</div><p class="chat-final">${escapeHTML(done.answer)}</p>${warning}${citations ? `<h3>Sources</h3><ol>${citations}</ol>` : '<p>No validated citation was available.</p>'}`;
}

// Reading-time tracking: while a book is open and the tab is visible, report
// 30-second slices. The server validates and aggregates them into the stats.
let readingTimer = null;
function startReadingTimer() {
  stopReadingTimer();
  readingTimer = setInterval(() => {
    if (document.visibilityState !== 'visible' || !currentDocumentId) return;
    api('/api/reading-session', { method: 'POST', body: JSON.stringify({ documentId: currentDocumentId, seconds: 30 }) }).catch(() => {});
  }, 30000);
}
function stopReadingTimer() {
  if (readingTimer) clearInterval(readingTimer);
  readingTimer = null;
}

async function openInsights() {
  if (!requireAuth(openInsights)) return;
  const { stats } = await api('/api/stats');
  const minutes = Math.round(stats.readingSeconds / 60);
  const card = (value, label) => `<div class="insight-card"><strong>${escapeHTML(String(value))}</strong><span>${escapeHTML(label)}</span></div>`;
  const cards = [
    card(stats.documents, 'books indexed'),
    card(stats.chunks, 'passages searchable'),
    card(minutes >= 60 ? `${(minutes / 60).toFixed(1)} h` : `${minutes} min`, 'reading time'),
    card(stats.activeDays, 'active reading days'),
    card(`${stats.flashcardsDue}/${stats.flashcards}`, 'flashcards due'),
    card(`${Math.round(stats.progressPercent)}%`, stats.activeBookTitle ? `progress in ${stats.activeBookTitle}` : 'progress in current book'),
  ].join('');
  const heatmap = await api('/api/insights/heatmap').then(renderHeatmap).catch(() => '');
  showModal(`<span class="modal-kicker">INSIGHTS</span><h2 id="modalTitle">Your reading at a glance</h2><div class="insight-grid">${cards}</div>${heatmap}<div class="chat-form"><button class="modal-secondary" id="exportLibrary">Export library (JSON)</button></div><p class="chat-hint">Export includes your books' metadata, notes, highlights and study items. Raw book text is not included.</p>`, 'wide-dialog');
  document.querySelector('#exportLibrary').addEventListener('click', async () => {
    const button = document.querySelector('#exportLibrary');
    button.disabled = true;
    try {
      const data = await api('/api/export');
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `margin-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast('Library exported.');
    } catch (error) {
      toast(error.message);
    } finally {
      button.disabled = false;
    }
  });
}

async function openHighlights() {
  const data = await api('/api/highlights');
  const list = data.highlights.map(item => `<li><p>${escapeHTML(item.text)}</p><button class="modal-secondary delete-highlight" data-id="${item.id}">Delete</button></li>`).join('');
  showModal(`<span class="modal-kicker">PERSONAL KNOWLEDGE</span><h2 id="modalTitle">Highlights</h2>${list ? `<ul class="knowledge-list">${list}</ul>` : '<p>No highlights saved yet. Select text in the reader to save one.</p>'}`, 'wide-dialog');
  document.querySelectorAll('.delete-highlight').forEach(button => button.addEventListener('click', async () => {
    await api(`/api/highlights/${button.dataset.id}`, { method: 'DELETE' }); openHighlights();
  }));
}

async function openNotes() {
  const data = await api('/api/notes');
  const list = data.notes.map(item => `<li><strong>${escapeHTML(item.title || 'Untitled note')}</strong><p>${escapeHTML(item.body)}</p><button class="modal-secondary delete-note" data-id="${item.id}">Delete</button></li>`).join('');
  showModal(`<span class="modal-kicker">PERSONAL KNOWLEDGE</span><h2 id="modalTitle">My notes</h2><div class="chat-form"><input id="noteTitle" placeholder="Note title"><textarea id="noteBody" rows="4" placeholder="Write a note..."></textarea><button class="modal-secondary" id="saveNote">Save note</button></div>${list ? `<ul class="knowledge-list">${list}</ul>` : '<p>No notes yet.</p>'}`, 'wide-dialog');
  document.querySelector('#saveNote').addEventListener('click', async () => {
    const title = document.querySelector('#noteTitle').value;
    const body = document.querySelector('#noteBody').value;
    if (!body.trim()) return toast('Write something before saving.');
    await api('/api/notes', { method: 'POST', body: JSON.stringify({ title, body, documentId: currentDocumentId, location: { segmentIndex: progress.segmentIndex } }) }); openNotes();
  });
  document.querySelectorAll('.delete-note').forEach(button => button.addEventListener('click', async () => {
    await api(`/api/notes/${button.dataset.id}`, { method: 'DELETE' }); openNotes();
  }));
}

// "Explain selection": grounded explanation of highlighted text, with
// citations back to the passages it was built from.
async function openExplain(selectedText) {
  if (!requireAuth(() => openExplain(selectedText))) return;
  showModal(`<span class="modal-kicker">EXPLAIN SELECTION</span><h2 id="modalTitle">Explanation</h2><blockquote class="explain-quote">${escapeHTML(selectedText.slice(0, 400))}</blockquote><div id="explainOutput" class="chat-answer" aria-live="polite"><p class="chat-status">Finding supporting passages…</p></div>`, 'wide-dialog');
  const output = document.querySelector('#explainOutput');
  const documentIds = currentDocumentId ? [currentDocumentId] : [];
  let streamed = '';
  let streamText = null;
  try {
    const done = await streamGroundedAnswer('/api/explain/stream', { text: selectedText, documentIds }, {
      onSources: sources => {
        output.innerHTML = `<p class="chat-status">${sources.length} passage(s) found. Explaining…</p><div class="chat-live"></div>`;
        streamText = document.createElement('p');
        streamText.className = 'chat-stream';
        output.querySelector('.chat-live').appendChild(streamText);
      },
      onToken: text => {
        streamed += text;
        if (streamText) streamText.textContent = streamed;
      },
    });
    const citations = (done.citations || []).map(citation => `<li><button class="citation-link" data-document-id="${citation.documentId}" data-title="${escapeHTML(citation.title)}" data-chapter="${escapeHTML(citation.chapter || '')}" data-page="${citation.pageNumber || ''}">[source:${citation.sourceIndex}] ${escapeHTML(citation.title)}${citation.chapter ? ` — ${escapeHTML(citation.chapter)}` : ''}</button><p>${escapeHTML(citation.passage)}</p></li>`).join('');
    output.innerHTML = `${done.cached ? '<div class="chat-badges"><span class="chat-badge">cached</span></div>' : ''}<p class="chat-final">${escapeHTML(done.explanation || '')}</p>${citations ? `<h3>Sources</h3><ol>${citations}</ol>` : ''}`;
  } catch (error) {
    output.innerHTML = `<p class="chat-error" role="alert">${escapeHTML(error.message)}</p><p class="chat-hint">Explanations need a local Ollama model. Check OLLAMA_MODEL.</p>`;
  }
}

// Reading heatmap: one cell per day for the last year, shaded by minutes read.
function heatmapLevel(minutes) {
  if (minutes <= 0) return 0;
  if (minutes < 10) return 1;
  if (minutes < 30) return 2;
  if (minutes < 60) return 3;
  return 4;
}
function renderHeatmap(data) {
  const cells = data.days.map(day => `<span class="heat-cell level-${heatmapLevel(day.minutes)}" title="${escapeHTML(day.date)}: ${day.minutes} min"></span>`).join('');
  return `<div class="heatmap-meta"><span><strong>${data.currentStreak}</strong> day current streak</span><span><strong>${data.longestStreak}</strong> day best</span><span><strong>${data.activeDays}</strong> active days this year</span></div><div class="heatmap" role="img" aria-label="Reading activity heatmap for the last 365 days">${cells}</div>`;
}

// Security settings: list and revoke signed-in sessions, and rotate password.
async function renderSecuritySection() {
  const container = document.querySelector('#securitySection');
  if (!container) return;
  try {
    const { sessions } = await api('/api/sessions');
    const rows = sessions.map(item => `<li><div><strong>${item.current ? 'This device' : 'Other session'}</strong><p>${item.createdAt ? new Date(item.createdAt).toLocaleString() : 'Created earlier'} · ${escapeHTML(item.sid)}…</p></div>${item.current ? '<span class="chat-badge">current</span>' : `<button class="modal-secondary revoke-session" data-sid="${escapeHTML(item.sid)}">Revoke</button>`}</li>`).join('');
    container.innerHTML = `<h3>Active sessions</h3><ul class="knowledge-list">${rows}</ul>
      <h3>Change password</h3>
      <form id="passwordForm" class="chat-form" autocomplete="on">
        <label>Current password<input type="password" name="currentPassword" autocomplete="current-password" required></label>
        <label>New password (12+ characters)<input type="password" name="nextPassword" autocomplete="new-password" minlength="12" maxlength="128" required></label>
        <button class="modal-secondary" type="submit">Update password</button>
        <p class="chat-hint" id="passwordStatus" role="status"></p>
      </form>`;
    container.querySelectorAll('.revoke-session').forEach(button => button.addEventListener('click', async () => {
      try {
        await api(`/api/sessions/${button.dataset.sid}`, { method: 'DELETE' });
        toast('Session revoked.');
        renderSecuritySection();
      } catch (error) { toast(error.message); }
    }));
    container.querySelector('#passwordForm').addEventListener('submit', async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const status = form.querySelector('#passwordStatus');
      status.textContent = 'Updating…';
      try {
        await api('/api/auth/password', { method: 'POST', body: JSON.stringify({ currentPassword: form.currentPassword.value, nextPassword: form.nextPassword.value }) });
        form.reset();
        status.textContent = 'Password updated. Other devices have been signed out.';
      } catch (error) {
        status.textContent = error.message;
      }
    });
  } catch (error) {
    container.innerHTML = `<p class="chat-error" role="alert">Could not load security settings: ${escapeHTML(error.message)}</p>`;
  }
}

async function openLibrary() {
  const { documents } = await api('/api/documents');
  const books = documents.map(document => `<li><div><strong>${escapeHTML(document.title)}</strong><p>${escapeHTML(document.author || 'Uploaded document')} · ${escapeHTML(document.format.toUpperCase())} · ${escapeHTML(document.status)}</p></div><button class="modal-secondary open-library-book" data-id="${document.id}">Open</button></li>`).join('');
  showModal(`<span class="modal-kicker">MY LIBRARY</span><h2 id="modalTitle">Your indexed books</h2>${books ? `<ul class="knowledge-list">${books}</ul>` : '<p>Your library is empty. Upload a book to start.</p>'}`, 'wide-dialog');
  document.querySelectorAll('.open-library-book').forEach(button => button.addEventListener('click', async () => {
    try {
      const { book } = await api(`/api/documents/${button.dataset.id}/open`, { method: 'POST', body: '{}' });
      renderBook(book);
      closeModal();
      toast(`Opened ${book.title}`);
    } catch (error) { toast(error.message); }
  }));
}

async function openStudy() {
  const { documents } = await api('/api/documents');
  const options = documents.map(document => `<option value="${document.id}" ${currentBook?.title === document.title ? 'selected' : ''}>${escapeHTML(document.title)}</option>`).join('');
  showModal(`<span class="modal-kicker">STUDY WORKSPACE</span><h2 id="modalTitle">Learn from your sources</h2><label for="studyDocs">Choose source books</label><select id="studyDocs" multiple size="4">${options}</select><input id="studyFocus" placeholder="Optional chapter, topic, or question for focused retrieval"><div class="research-actions"><button class="modal-secondary study-generate" data-kind="summary">Summarize source passages</button><button class="modal-secondary study-generate" data-kind="quiz">Generate quiz</button><button class="modal-secondary study-generate" data-kind="flashcards">Create flashcards</button><button class="modal-secondary study-generate" data-kind="mindmap">Create mind map</button></div><p><small>Generated material covers retrieved passages, not necessarily every page of a selected book.</small></p><div id="studyOutput"></div><button class="modal-secondary" id="showFlashcards">Review saved flashcards</button>`, 'wide-dialog');
  document.querySelectorAll('.study-generate').forEach(button => button.addEventListener('click', async () => {
    const output = document.querySelector('#studyOutput');
    const selectedIds = [...document.querySelector('#studyDocs').selectedOptions].map(option => Number(option.value));
    output.textContent = `Generating source-grounded ${button.dataset.kind}…`;
    try {
      const generated = await api('/api/study/generate', { method: 'POST', body: JSON.stringify({ kind: button.dataset.kind, documentIds: selectedIds, question: document.querySelector('#studyFocus').value.trim() }) });
      const result = generated.result;
      let markup = '';
      if (generated.kind === 'summary') {
        markup = `<h3>Summary</h3><p>${escapeHTML(result.summary || '')}</p><ul>${(result.keyPoints || []).map(point => `<li>${escapeHTML(point)}</li>`).join('')}</ul>`;
      } else if (generated.kind === 'quiz') {
        markup = `<ol>${(result.questions || []).map(item => `<li><strong>${escapeHTML(item.question)}</strong><details><summary>Show answer</summary><p>${escapeHTML(item.answer || '')}</p><p>${escapeHTML(item.explanation || '')}</p></details></li>`).join('')}</ol>`;
      } else if (generated.kind === 'flashcards') {
        markup = `<div class="flashcard-grid">${(result.cards || []).map(card => `<article class="flashcard"><strong>${escapeHTML(card.question || '')}</strong><details><summary>Flip to answer</summary><p>${escapeHTML(card.answer || '')}</p></details></article>`).join('')}</div><p>Flashcards were saved to your spaced-repetition deck.</p>`;
      } else {
        const nodes = result.nodes || [];
        const labels = new Map(nodes.map(node => [node.id, node.label]));
        markup = `<h3>${escapeHTML(result.title || 'Concept map')}</h3><div class="mindmap-nodes">${nodes.map(node => `<div class="mindmap-node">${escapeHTML(node.label || '')}</div>`).join('')}</div><ul>${(result.edges || []).map(edge => `<li>${escapeHTML(labels.get(edge.from) || edge.from)} → ${escapeHTML(labels.get(edge.to) || edge.to)}${edge.label ? `: ${escapeHTML(edge.label)}` : ''}</li>`).join('')}</ul>`;
      }
      const sources = (generated.citations || []).map(citation => `<li><strong>[source:${citation.sourceIndex}] ${escapeHTML(citation.title)}</strong>${citation.chapter ? ` — ${escapeHTML(citation.chapter)}` : ''}${citation.pageNumber ? `, page ${citation.pageNumber}` : ''}</li>`).join('');
      output.innerHTML = `${markup}<h3>Grounding sources</h3><ol>${sources}</ol><small>Generated by ${escapeHTML(generated.model)} from ${generated.retrieved} retrieved passages.</small>`;
    } catch (error) { output.textContent = error.message; }
  }));
  document.querySelector('#showFlashcards').addEventListener('click', async () => {
    const output = document.querySelector('#studyOutput');
    try {
      const { items } = await api('/api/study/items');
      const cards = items.filter(item => item.kind === 'flashcard');
      output.innerHTML = cards.length ? `<div class="flashcard-grid">${cards.map(item => `<article class="flashcard"><strong>${escapeHTML(item.content.question || '')}</strong><details><summary>Flip to answer</summary><p>${escapeHTML(item.content.answer || '')}</p></details><div class="research-actions">${[1,3,5].map(grade => `<button class="modal-secondary card-grade" data-id="${item.id}" data-grade="${grade}">${grade === 1 ? 'Again' : grade === 3 ? 'Good' : 'Easy'}</button>`).join('')}</div><small>Due ${item.next_review ? new Date(item.next_review).toLocaleDateString() : 'now'} · ${item.repetitions} reviews</small></article>`).join('')}</div>` : '<p>No saved flashcards yet.</p>';
      output.querySelectorAll('.card-grade').forEach(button => button.addEventListener('click', async () => {
        await api(`/api/study/items/${button.dataset.id}/review`, { method: 'POST', body: JSON.stringify({ grade: Number(button.dataset.grade) }) });
        document.querySelector('#showFlashcards').click();
      }));
    } catch (error) { output.textContent = error.message; }
  });
}

async function openResearch() {
  const { documents } = await api('/api/documents');
  const options = documents.map(document => `<option value="${document.id}">${escapeHTML(document.title)}</option>`).join('');
  showModal(`<span class="modal-kicker">RESEARCH WORKSPACE</span><h2 id="modalTitle">Research across books</h2><label for="researchDocs">Select source books</label><select id="researchDocs" multiple size="4">${options}</select><div class="chat-form"><input id="researchQuery" placeholder="Topic or research question"><div class="research-actions"><button class="modal-secondary" id="researchSubmit">Search passages</button><button class="modal-secondary" id="researchAsk">Compare with AI</button></div></div><div id="researchResults"></div>`, 'wide-dialog');
  const selectedIds = () => [...document.querySelector('#researchDocs').selectedOptions].map(option => Number(option.value));
  document.querySelector('#researchSubmit').addEventListener('click', async () => {
    const query = document.querySelector('#researchQuery').value.trim();
    const output = document.querySelector('#researchResults');
    if (!query) return;
    try {
      const ids = selectedIds();
      const queryString = `q=${encodeURIComponent(query)}${ids.length ? `&documentIds=${ids.join(',')}` : ''}`;
      const data = await api(`/api/search?${queryString}`);
      output.innerHTML = data.results.length ? `<ul class="knowledge-list">${data.results.map(result => `<li><strong>${escapeHTML(result.title)}${result.chapter ? ` — ${escapeHTML(result.chapter)}` : ''}</strong><p>${escapeHTML(result.text)}</p></li>`).join('')}</ul>` : '<p>No relevant passages found.</p>';
    } catch (error) { output.textContent = error.message; }
  });
  document.querySelector('#researchAsk').addEventListener('click', async () => {
    const query = document.querySelector('#researchQuery').value.trim();
    const output = document.querySelector('#researchResults');
    if (!query) return;
    output.textContent = 'Retrieving evidence across the selected books…';
    try {
      const result = await api('/api/rag/query', { method: 'POST', body: JSON.stringify({ question: query, documentIds: selectedIds() }) });
      output.innerHTML = `<p>${escapeHTML(result.answer)}</p><ul class="knowledge-list">${(result.citations || []).map(citation => `<li><strong>${escapeHTML(citation.title)}${citation.chapter ? ` — ${escapeHTML(citation.chapter)}` : ''}</strong><p>${escapeHTML(citation.passage)}</p></li>`).join('')}</ul>`;
    } catch (error) { output.textContent = error.message; }
  });
}

async function openLab() {
  const [documentsData, datasetsData, runsData, tracesData, modelsData] = await Promise.all([
    api('/api/documents'), api('/api/evaluations/datasets'), api('/api/evaluations/runs'),
    api('/api/rag/traces'), api('/api/models'),
  ]);
  const datasetOptions = datasetsData.datasets.map(dataset => `<option value="${dataset.id}">${escapeHTML(dataset.name)} (${dataset.cases.length} cases)</option>`).join('');
  const modelOptions = (modelsData.models || []).map(model => `<option value="${escapeHTML(model)}">${escapeHTML(model)}</option>`).join('');
  const latestTraces = tracesData.traces.slice(0, 6).map(item => `<details class="trace-row"><summary>${escapeHTML(item.question)} · ${item.trace.latencyMs} ms · ${escapeHTML(item.trace.model || 'retrieval only')}</summary><p>Retrieval method: ${escapeHTML(item.trace.retrievalMethod || 'BM25')} · Citation coverage: ${item.trace.citationCoverage ?? 'not measured'} · Invalid citation IDs: ${item.trace.invalidCitationCount ?? 'not measured'}</p><ol>${(item.trace.retrieved || []).map(chunk => `<li><strong>${escapeHTML(chunk.title)}${chunk.chapter ? ` — ${escapeHTML(chunk.chapter)}` : ''}</strong> · RRF ${Number(chunk.retrievalScore || 0).toFixed(4)} · rerank ${Number(chunk.rerankScore || 0).toFixed(3)}<p>${escapeHTML(chunk.text)}</p></li>`).join('')}</ol><details><summary>Selected context</summary><pre>${escapeHTML(item.trace.selectedContext || 'No generation context')}</pre></details></details>`).join('');
  const priorRuns = runsData.runs.map(run => `<li><strong>${escapeHTML(run.name)}</strong> · ${new Date(run.createdAt).toLocaleString()}<p>${escapeHTML(JSON.stringify(run.results.metrics || run.results.models?.map(model => ({ model: model.model, averageLatencyMs: model.averageLatencyMs }))))}</p></li>`).join('');
  showModal(`<span class="modal-kicker">AI ENGINEERING LAB</span><h2 id="modalTitle">Measure the RAG system</h2>
    <p>${documentsData.documents.length} indexed document(s). Retrieval: BM25 with configurable Ollama semantic embeddings and score-fusion reranking · Installed local models: ${modelsData.models?.length || 0} · Embedding model: ${escapeHTML(modelsData.embeddingModel || 'not configured')}.</p>
    <section class="lab-section"><h3>Build semantic vectors</h3><p>Embedding requests are sent only to the configured local Ollama server. This operation is opt-in.</p><ul class="knowledge-list">${documentsData.documents.map(document => `<li>${escapeHTML(document.title)} · ${escapeHTML(document.embedding_model || 'not embedded')} <button class="modal-secondary embed-document" data-id="${document.id}">Embed chunks</button></li>`).join('') || '<li>No indexed documents.</li>'}</ul><div id="embeddingOutput"></div></section>
    <section class="lab-section"><h3>Labelled evaluation dataset</h3><button class="modal-secondary" id="seedDemo">Load self-authored demo benchmark</button>
      <div class="chat-form"><input id="datasetName" placeholder="Dataset name"><select id="labelDocs" multiple size="3">${documentsData.documents.map(item => `<option value="${item.id}">${escapeHTML(item.title)}</option>`).join('')}</select>
      <input id="labelQuestion" placeholder="Question"><input id="labelPhrase" placeholder="Exact supporting phrase from a source"><button class="modal-secondary" id="addEvalCase">Add labeled case</button><div id="evalCases"></div><button class="modal-secondary" id="saveDataset">Save dataset</button></div>
    </section>
    <section class="lab-section"><h3>Run retrieval metrics</h3><select id="datasetSelect">${datasetOptions}</select><button class="modal-secondary" id="runEvaluation" ${datasetsData.datasets.length ? '' : 'disabled'}>Run evaluation</button><div id="evalOutput"></div></section>
    <section class="lab-section"><h3>Compare installed Ollama models</h3><select id="modelSelect" multiple size="4">${modelOptions}</select><button class="modal-secondary" id="compareModels" ${modelsData.models?.length >= 2 && datasetsData.datasets.length ? '' : 'disabled'}>Compare on selected dataset</button><div id="modelOutput"></div></section>
    <section class="lab-section"><h3>Historical runs</h3><ul class="knowledge-list">${priorRuns || '<li>No evaluation runs yet.</li>'}</ul></section>
    <section class="lab-section"><h3>Private retrieval traces</h3><p>Shows retrieval inputs, ranked evidence, selected context, validated citation IDs and measured latency. Model hidden reasoning is not recorded.</p>${latestTraces || '<p>No traces yet. Ask a book question to create one.</p>'}</section>`, 'wide-dialog');

  const cases = [];
  document.querySelectorAll('.embed-document').forEach(button => button.addEventListener('click', async () => {
    const output = document.querySelector('#embeddingOutput');
    output.textContent = 'Embedding chunks locally…';
    try {
      const result = await api(`/api/documents/${button.dataset.id}/embed`, { method: 'POST', body: '{}' });
      output.textContent = `${result.embeddedChunks} chunks embedded with ${result.embeddingModel}.`;
    } catch (error) { output.textContent = error.message; }
  }));
  const refreshCases = () => { document.querySelector('#evalCases').innerHTML = cases.map((item, index) => `<p>${index + 1}. ${escapeHTML(item.question)} → ${escapeHTML(item.expectedTexts[0])}</p>`).join(''); };
  document.querySelector('#addEvalCase').addEventListener('click', () => {
    const question = document.querySelector('#labelQuestion').value.trim();
    const expectedText = document.querySelector('#labelPhrase').value.trim();
    const documentIds = [...document.querySelector('#labelDocs').selectedOptions].map(option => Number(option.value));
    if (!question || !expectedText) return toast('A question and exact source phrase are required.');
    cases.push({ question, expectedTexts: [expectedText], documentIds });
    document.querySelector('#labelQuestion').value = '';
    document.querySelector('#labelPhrase').value = '';
    refreshCases();
  });
  document.querySelector('#saveDataset').addEventListener('click', async () => {
    if (!cases.length) return toast('Add at least one labeled case.');
    try {
      await api('/api/evaluations/datasets', { method: 'POST', body: JSON.stringify({ name: document.querySelector('#datasetName').value, cases }) });
      toast('Labeled dataset saved. Reopen AI Lab to run it.');
    } catch (error) { toast(error.message); }
  });
  document.querySelector('#seedDemo').addEventListener('click', async () => {
    try { await api('/api/evaluations/demo', { method: 'POST', body: '{}' }); openLab(); }
    catch (error) { toast(error.message); }
  });
  document.querySelector('#runEvaluation').addEventListener('click', async () => {
    const output = document.querySelector('#evalOutput');
    const datasetId = Number(document.querySelector('#datasetSelect').value);
    if (!datasetId) return;
    output.textContent = 'Running labeled retrieval evaluation…';
    try {
      const result = await api(`/api/evaluations/datasets/${datasetId}/run`, { method: 'POST', body: JSON.stringify({ k: 5 }) });
      const metrics = result.metrics;
      output.innerHTML = `<p>${metrics.labeledCaseCount}/${metrics.caseCount} cases labeled · Recall@5 ${metrics.recallAtK?.toFixed(3) ?? 'N/A'} · Precision@5 ${metrics.precisionAtK?.toFixed(3) ?? 'N/A'} · MRR ${metrics.mrr?.toFixed(3) ?? 'N/A'} · nDCG@5 ${metrics.ndcgAtK?.toFixed(3) ?? 'N/A'} · mean ${metrics.averageRetrievalLatencyMs?.toFixed(1) ?? 'N/A'} ms · p50 ${metrics.p50RetrievalLatencyMs ?? 'N/A'} ms · p95 ${metrics.p95RetrievalLatencyMs ?? 'N/A'} ms.</p><p>Citation accuracy, faithfulness and answer relevance are not measured by this retrieval-only run.</p>`;
    } catch (error) { output.textContent = error.message; }
  });
  document.querySelector('#compareModels').addEventListener('click', async () => {
    const output = document.querySelector('#modelOutput');
    const models = [...document.querySelector('#modelSelect').selectedOptions].map(option => option.value);
    const datasetId = Number(document.querySelector('#datasetSelect').value);
    output.textContent = 'Running the same labeled questions against each selected model…';
    try {
      const result = await api('/api/evaluations/compare-models', { method: 'POST', body: JSON.stringify({ datasetId, models }) });
      output.innerHTML = `<ul class="knowledge-list">${result.models.map(model => `<li><strong>${escapeHTML(model.model)}</strong><p>Mean latency: ${model.averageLatencyMs.toFixed(1)} ms · Validated citation correctness: ${model.averageCitationCorrectness?.toFixed(3) ?? 'N/A'} · Expected-answer token coverage: ${model.averageExpectedAnswerTokenCoverage?.toFixed(3) ?? 'N/A'}</p></li>`).join('')}</ul><p>${escapeHTML(result.notes)}</p>`;
    } catch (error) { output.textContent = error.message; }
  });
}

async function openSettings() {
  showModal(`<span class="modal-kicker">SETTINGS</span><h2 id="modalTitle">Reader preferences</h2><div class="chat-form"><label>Theme<select id="themeSetting"><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select></label><button class="modal-secondary" id="saveSettings">Save preferences</button><button class="modal-secondary" id="deleteAccount">Delete account and private data</button></div>`, 'simple-dialog');
  document.querySelector('#themeSetting').value = localStorage.getItem('margin-theme') || 'system';
  modalBody.insertAdjacentHTML('beforeend', '<div id="securitySection" class="security-section"></div>');
  renderSecuritySection();
  document.querySelector('#saveSettings').addEventListener('click', () => {
    const value = document.querySelector('#themeSetting').value;
    localStorage.setItem('margin-theme', value);
    document.documentElement.dataset.theme = value;
    toast('Reader preferences saved.');
  });
  document.querySelector('#deleteAccount').addEventListener('click', async () => {
    if (!confirm('Delete your account, books, notes, highlights, and sessions permanently?')) return;
    await api('/api/account', { method: 'DELETE' }).catch(() => {});
    closeModal(); showGuestMode(); renderEmpty(); toast('Account data deleted.');
  });
}

async function openNavigation(view) {
  document.querySelectorAll('.primary-nav [data-view]').forEach(link => link.classList.toggle('active', link.dataset.view === view));
  document.querySelector('#pageCrumb').textContent = view === 'library' ? 'My book' : view[0].toUpperCase() + view.slice(1);
  if (view === 'home') document.querySelector('#librarySection').scrollIntoView({ behavior: 'smooth' });
  if (view === 'library') await openLibrary();
  if (view === 'highlights') await openHighlights();
  if (view === 'notes' || view === 'knowledge') await openNotes();
  if (view === 'study') openStudy();
  if (view === 'research') await openResearch();
  if (view === 'lab') await openLab();
  if (view === 'settings') await openSettings();
  if (view === 'insights') await openInsights();
  document.querySelector('#sidebar').classList.remove('mobile-open');
}

document.querySelector('#authSwitch').addEventListener('click', () => setAuthMode(authMode === 'login' ? 'register' : 'login'));
const authCloseBtn = document.querySelector('#authClose');
if (authCloseBtn) {
  authCloseBtn.setAttribute('aria-label', 'Close sign-in');
  authCloseBtn.addEventListener('click', () => {
    showGuestMode();
    renderEmpty();
  });
}
const mobileMenuBtn = document.querySelector('#mobileMenu');
if (mobileMenuBtn) {
  mobileMenuBtn.setAttribute('aria-label', 'Toggle navigation menu');
}
const profileMenuBtn = document.querySelector('.profile-row button');
if (profileMenuBtn) {
  profileMenuBtn.setAttribute('aria-label', 'Profile options');
}
const searchInputEl = document.querySelector('#searchInput');
if (searchInputEl) {
  searchInputEl.setAttribute('aria-label', 'Search book text');
}
document.querySelector('#authForm').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const username = document.querySelector('#usernameInput').value.trim();
  const password = document.querySelector('#passwordInput').value;
  const button = document.querySelector('#authSubmit');
  const error = document.querySelector('#authError');
  button.disabled = true;
  error.textContent = '';
  try {
    const result = await api(`/api/auth/${authMode === 'register' ? 'register' : 'login'}`, { method: 'POST', body: JSON.stringify({ username, password }) });
    form.reset();
    showApplication(result.user.username);
    await loadUserBook();
    const pending = pendingAuthAction;
    pendingAuthAction = null;
    if (pending) pending();
  } catch (requestError) { error.textContent = requestError.message; }
  finally { button.disabled = false; }
});

document.querySelector('#logoutButton').addEventListener('click', async () => {
  if (!document.body.classList.contains('signed-in')) {
    requireAuth();
    return;
  }
  pendingAuthAction = null;
  stopNarration();
  try { await api('/api/auth/logout', { method: 'POST' }); }
  catch { /* Expired sessions can still return to guest mode. */ }
  currentBook = null;
  closeModal();
  setAuthMode('login');
  showGuestMode();
  renderEmpty();
});

document.querySelector('#addBookButton').addEventListener('click', openUpload);
document.querySelector('#upgradeButton').addEventListener('click', () => showModal('<span class="modal-kicker">LOCAL-FIRST AI</span><h2 id="modalTitle">No paid plan required.</h2><p>Core reading, search, notes, highlights, and source-grounded retrieval use free local capabilities. Optional Ollama inference may be configured by the server owner.</p><button class="modal-secondary" id="upgradeDone">Got it</button>', 'simple-dialog'));
document.querySelector('.workspace-switch').addEventListener('click', () => openNavigation('library'));
document.querySelector('#closeModal').addEventListener('click', closeModal);
modalBackdrop.addEventListener('keydown', event => {
  if (event.key !== 'Tab' || !modalBackdrop.classList.contains('open')) return;
  const focusable = [...modalBackdrop.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')];
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});
modalBackdrop.addEventListener('click', event => { if (event.target === modalBackdrop) closeModal(); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.stopPropagation();
    closeModal();
    hideHighlightButton();
    const sidebar = document.querySelector('#sidebar');
    if (sidebar.classList.contains('mobile-open')) {
      sidebar.classList.remove('mobile-open');
      document.querySelector('#mobileMenu').setAttribute('aria-expanded', 'false');
      sidebar.setAttribute('inert', '');
      sidebar.setAttribute('aria-hidden', 'true');
    }
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); searchInput.focus(); }
});
document.querySelector('#mobileMenu').addEventListener('click', () => {
  const sidebar = document.querySelector('#sidebar');
  const isOpen = sidebar.classList.toggle('mobile-open');
  document.querySelector('#mobileMenu').setAttribute('aria-expanded', String(isOpen));
  if (isOpen) {
    sidebar.removeAttribute('inert');
    sidebar.removeAttribute('aria-hidden');
  } else {
    sidebar.setAttribute('inert', '');
    sidebar.setAttribute('aria-hidden', 'true');
  }
});

let selectionTimeout;
document.addEventListener('selectionchange', () => {
  clearTimeout(selectionTimeout);
  selectionTimeout = setTimeout(() => {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) {
      const range = selection.getRangeAt(0);
      const reader = document.querySelector('#readerDocument');
      if (reader && reader.contains(range.commonAncestorContainer)) {
        const rects = range.getClientRects();
        const rect = rects[0] || range.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          showHighlightButton(rect.left + rect.width / 2, Math.max(8, rect.top - 40));
        }
      }
    }
  }, 200);
});

document.addEventListener('mouseup', (e) => {
  // Events can target the document itself (no closest()), so guard the element check.
  if (e.target instanceof Element && e.target.closest('#readerDocument')) {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) {
      const range = selection.getRangeAt(0);
      const rects = range.getClientRects();
      const rect = rects[0] || range.getBoundingClientRect();
      showHighlightButton(rect.left + rect.width / 2, Math.max(8, rect.top - 40));
    }
  }
});

document.querySelectorAll('[data-view]').forEach(link => link.addEventListener('click', event => { event.preventDefault(); openNavigation(link.dataset.view); }));
window.addEventListener('hashchange', () => openNavigation(location.hash.slice(1) || 'home'));
searchInput.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    const query = searchInput.value.trim().toLowerCase();
    document.querySelectorAll('.reader-paragraph').forEach(paragraph => {
      if (paragraph.dataset.searchText === undefined) {
        paragraph.dataset.searchText = paragraph.textContent.toLowerCase();
      }
      paragraph.classList.toggle('search-match', Boolean(query && paragraph.dataset.searchText.includes(query)));
    });
    const match = document.querySelector('.reader-paragraph.search-match');
    if (match && match.dataset.scrolled !== query) {
      const pageNode = match.closest('.book-page');
      if (pageNode && !pageNode.classList.contains('active')) {
        goToPage(Number(pageNode.dataset.pageIndex), true);
      }
      match.scrollIntoView({ behavior: pickBehavior(), block: 'center' });
      document.querySelectorAll('.reader-paragraph.search-match').forEach(p => delete p.dataset.scrolled);
      match.dataset.scrolled = query;
    }
  }, 150);
});
document.querySelector('#helpButton').addEventListener('click', () => showModal('<span class="modal-kicker">A HAND WHEN YOU NEED ONE</span><h2 id="modalTitle">Read the whole book aloud.</h2><p>Choose a voice and speed, then start reading. The current sentence and spoken word are highlighted. Pause or stop whenever you like; your book and progress are private to your account.</p><button class="modal-secondary" id="helpDone">Got it</button>', 'simple-dialog'));
modalBody.addEventListener('click', async event => {
  if (event.target.closest('#helpDone') || event.target.closest('#upgradeDone')) closeModal();
  const citation = event.target.closest('.citation-link');
  if (citation && currentBook) {
    const citedDocumentId = Number(citation.dataset.documentId);
    if (Number.isSafeInteger(citedDocumentId) && citedDocumentId !== currentDocumentId) {
      try {
        const { book } = await api(`/api/documents/${citedDocumentId}/open`, { method: 'POST', body: '{}' });
        renderBook(book);
      } catch (error) {
        toast(error.message);
        return;
      }
    }
    const page = Number(citation.dataset.page);
    const chapter = citation.dataset.chapter;
    let segmentIndex = -1;
    if (Number.isSafeInteger(page) && page > 0) {
      const chapterIndex = currentBook.chapters.findIndex(item => item.page === page);
      if (chapterIndex >= 0) segmentIndex = readingSegments.findIndex(item => item.chapterIndex === chapterIndex);
    }
    if (segmentIndex < 0 && chapter) {
      const chapterIndex = currentBook.chapters.findIndex(item => item.title === chapter);
      if (chapterIndex >= 0) segmentIndex = readingSegments.findIndex(item => item.chapterIndex === chapterIndex);
    }
    if (segmentIndex >= 0) {
      closeModal();
      progress.segmentIndex = segmentIndex;
      progress.wordOffset = 0;
      goToPage(Math.floor(segmentIndex / SEGMENTS_PER_PAGE), true);
      highlightPosition();
      scrollToCurrentSentence();
    } else toast('The cited source location is not open in the current book.');
  }
});
window.addEventListener('pagehide', () => {
  if (audioRecorder && audioRecorder.state === 'recording') {
    try { audioRecorder.stop(); } catch { /* page is unloading */ }
  }
  apiProgress(true);
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') apiProgress(true);
});
document.querySelector('#authScreen').addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });

document.addEventListener('click', event => {
  if (highlightContainer && highlightContainer.style.display === 'flex' && !highlightContainer.contains(event.target)) {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) hideHighlightButton();
  }
});

async function loadUserBook() {
  try {
    const result = await api('/api/books');
    if (result.book) renderBook(result.book);
    else renderEmpty();
  } catch (error) {
    if (error.status === 401) { showGuestMode(); renderEmpty(); }
    else { renderEmpty(); toast(error.message); }
  }
}

async function initialize() {
  const savedTheme = localStorage.getItem('margin-theme');
  if (savedTheme === 'light' || savedTheme === 'dark') document.documentElement.dataset.theme = savedTheme;
  window.__marginHandle401 = () => {
    stopNarration();
    showGuestMode();
    renderEmpty();
    showAuth('Your session expired. Please sign in again.');
  };
  try {
    const result = await api('/api/auth/me');
    if (result.user) {
      showApplication(result.user.username);
      await loadUserBook();
    } else {
      showGuestMode();
      renderEmpty();
    }
  } catch (error) {
    // Only show guest mode if it's a real 401, otherwise retry or keep the current view
    if (error.status === 401) {
      showGuestMode();
      renderEmpty();
    } else {
      // If it's a network error, try to load the book from cache/local state rather than kicking the user out
      renderEmpty();
    }
  } finally {
    const splash = document.getElementById('appSplash');
    if (splash) splash.classList.add('hidden');
  }
}

initialize();