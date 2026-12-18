/**
 * X Fetcher — Popup Script
 */

const $ = (id) => document.getElementById(id);

async function getCurrentTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function isXPage(url) {
  return url && ['https://x.com', 'https://twitter.com'].includes(new URL(url).origin);
}

function detectPageType(url) {
  if (!url) return 'unknown';
  const path = new URL(url).pathname;
  if (/^\/i\/history(?:\/|$)/.test(path)) return 'history';
  if (/^\/i\/bookmarks(?:\/|$)/.test(path)) return 'bookmarks';
  if (/^\/[^/]+\/likes\/?$/.test(path)) return 'likes';
  return 'x-page';
}

// --- Check stored data ---

async function checkStoredData() {
  try {
    const data = await chrome.runtime.sendMessage({ type: 'GET_STORED_DATA' });
    if (data && data.count) {
      $('downloadCard').style.display = 'block';
      $('downloadInfo').textContent = `${data.count} tweets from ${data.source} (last non-empty fetch)`;
    }
  } catch {
    // background not ready
  }
}

// --- Init ---

async function init() {
  const tab = await getCurrentTab();
  const dot = $('pageDot');
  const info = $('pageInfo');
  const fetchBtn = $('fetchBtn');

  // Check for stored data first
  await checkStoredData();

  if (!isXPage(tab.url)) {
    dot.className = 'status-dot err';
    info.textContent = 'Not on x.com — open a bookmarks or likes page';
    fetchBtn.disabled = true;
    return;
  }

  const pageType = detectPageType(tab.url);
  if (pageType === 'history') {
    dot.className = 'status-dot ok';
    info.textContent = 'History — select the Bookmarks or Likes tab before fetching.';
  } else if (pageType === 'bookmarks' || pageType === 'likes') {
    dot.className = 'status-dot ok';
    info.textContent = `On ${pageType} page — ready to fetch`;
  } else {
    dot.className = 'status-dot warn';
    info.textContent = 'Open x.com/i/history and select Bookmarks or Likes.';
    fetchBtn.disabled = true;
    return;
  }

  // Check if content script is running
  try {
    const status = await chrome.tabs.sendMessage(tab.id, { type: 'STATUS' });
    if (status.error) $('error').textContent = status.error;
    if (status.isRunning) {
      startPolling(tab.id);
      fetchBtn.disabled = true;
      $('stopBtn').style.display = 'block';
      info.textContent = `Fetching... ${status.count} tweets found`;
    }
  } catch {
    // Content script not loaded yet — will inject on fetch
  }
}

// --- Fetch ---

async function startFetch() {
  const tab = await getCurrentTab();
  const maxRounds = parseInt($('maxRounds').value, 10) || 20;

  $('fetchBtn').disabled = true;
  $('result').textContent = 'Fetching tweets...';
  $('error').textContent = '';

  try {
    // Inject content script if needed
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['content.js'],
    });

    // Start fetching
    await chrome.tabs.sendMessage(tab.id, {
      type: 'START_FETCH',
      maxRounds,
    });

    $('result').textContent = 'Scraping in progress — check page for HUD';
    $('stopBtn').style.display = 'block';

    // Poll for completion every 2s
    startPolling(tab.id);
  } catch (err) {
    $('error').textContent = `Error: ${err.message}`;
    $('fetchBtn').disabled = false;
  }
}

// --- Polling ---

let pollTimer = null;

function startPolling(tabId) {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    try {
      const status = await chrome.tabs.sendMessage(tabId, { type: 'STATUS' });
      if (!status.isRunning) {
        clearInterval(pollTimer);
        pollTimer = null;
        $('stopBtn').style.display = 'none';
        $('fetchBtn').disabled = false;

        $('error').textContent = status.error || '';
        $('result').textContent = status.error ? '' : `Download started for ${status.count} tweets${status.missingLinks ? ` (${status.missingLinks} without links)` : ''}. ${status.stopReason}.`;
        await checkStoredData();
      } else {
        $('result').textContent = `Fetching... ${status.count} tweets found`;
      }
    } catch (err) {
      $('error').textContent = err.message;
      $('stopBtn').style.display = 'none';
      $('fetchBtn').disabled = false;
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }, 2000);
}

// --- Stop ---

async function stopFetch() {
  try {
    const tab = await getCurrentTab();
    await chrome.tabs.sendMessage(tab.id, { type: 'STOP_FETCH' });
    $('result').textContent = 'Finishing current round...';
  } catch (err) {
    $('error').textContent = err.message;
  }
}

async function downloadFile(format) {
  $('error').textContent = '';
  $('result').textContent = '';
  try {
    const data = await chrome.runtime.sendMessage({ type: 'GET_STORED_DATA' });
    if (!data?.count) throw new Error('No data to download. Fetch first.');
    const now = new Date().toISOString().split('T')[0];
    const filename = `x-${data.source}-${now}.${format}`;
    const json = format === 'json';
    const mime = json ? 'application/json' : 'text/markdown';
    const body = json ? JSON.stringify(data.tweets, null, 2) : data.markdown;
    const url = `data:${mime};charset=utf-8,${encodeURIComponent(body)}`;
    await chrome.downloads.download({ url, filename, saveAs: true });
    $('result').textContent = 'Download started.';
  } catch (err) {
    $('error').textContent = err.message;
  }
}

// --- Event Listeners ---

$('fetchBtn').addEventListener('click', startFetch);
$('stopBtn').addEventListener('click', stopFetch);
$('downloadBtn').addEventListener('click', () => downloadFile('md'));
$('downloadJsonBtn').addEventListener('click', () => downloadFile('json'));

init();
