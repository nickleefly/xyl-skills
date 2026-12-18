const $ = id => document.getElementById(id);
let tab, status, archive = [], running = false;
const send = msg => chrome.tabs.sendMessage(tab.id, msg);

async function background(msg) {
  const data = await chrome.runtime.sendMessage(msg);
  if (!data?.success) throw new Error(data?.error || 'Background worker unavailable.');
  return data;
}

function fileStatus(row) {
  return Object.entries(row.files).map(([kind, file]) => kind + ' ' + file.state).join(', ');
}

function showExport() {
  const row = archive.find(r => r.id === $('history').value);
  if (!row) return;
  $('downloadInfo').textContent = [row.stopReason, fileStatus(row)].filter(Boolean).join(' · ');
  $('download').disabled = Object.values(row.files).some(file => file.state === 'pending');
}

async function refresh() {
  const data = await background({ type: 'HISTORY' });
  archive = data.history;
  const previous = $('history').value;
  if ($('history').dataset.signature !== archive.map(row => row.id).join()) {
    $('history').dataset.signature = archive.map(row => row.id).join();
    $('history').replaceChildren(...archive.map(row =>
      new Option([new Date(row.time).toLocaleString(), row.scope.split(':')[0], row.source, row.count].join(' · '), row.id)));
    if (archive.some(row => row.id === previous)) $('history').value = previous;
  }
  $('archive').hidden = !archive.length;
  $('clear').hidden = running || (!archive.length && !Object.keys(data.drafts).length);
  showExport();
  const draft = data.drafts[status?.scope];
  $('start').hidden = running || !!draft;
  $('stop').hidden = !running;
  $('draft').hidden = running || !draft;
  if (draft) $('checkpoint').textContent = `Saved ${draft.mode} run · ${draft.count} posts · ${new Date(draft.time).toLocaleString()}`;
}

async function poll() {
  status = await send({ type: 'STATUS' });
  const finished = running && !status.isRunning;
  running = status.isRunning;
  const ready = status.source !== 'page';
  $('pageDot').className = 'status-dot ' + (ready ? 'ok' : 'warn');
  $('pageInfo').textContent = ready ? [status.account || 'Profile unknown', status.source].join(' · ') :
    'Select Bookmarks or Likes on x.com/i/history.';
  $('all').disabled = !ready;
  $('new').disabled = !ready || !status.account;
  $('resume').disabled = !ready;
  if (status.error) $('error').textContent = status.error;
  if (finished) {
    $('history').selectedIndex = -1;
    delete $('history').dataset.signature;
  }
  await refresh();
  const record = archive.find(row => row.id === status.exportId);
  const message = record ? fileStatus(record) : status.exportId ? '' : status.message;
  $('result').textContent = running ? status.progress : [message, status.stopReason].filter(Boolean).join(' · ');
}

function action(fn) {
  return async () => {
    $('error').textContent = '';
    try { await fn(); } catch (err) { $('error').textContent = err.message; }
  };
}

for (const mode of ['all', 'new', 'resume']) {
  $(mode).onclick = action(async () => {
    if (!$('maxRounds').reportValidity()) return;
    const allowLocal = mode === 'resume' && !status.account;
    if (allowLocal && !confirm('The account is unavailable. Resume only if you are still using the same X account.')) return;
    await send({ type: 'START_FETCH', mode, allowLocal, resume: mode === 'resume',
      format: $('format').value, maxRounds: $('maxRounds').valueAsNumber });
    await poll();
  });
}
$('stop').onclick = action(() => send({ type: 'STOP_FETCH' }));
$('discard').onclick = action(async () => {
  if (!confirm('Discard this unfinished run? Saved exports will remain.')) return;
  await background({ type: 'DISCARD', scope: status.scope });
  await refresh();
});
$('clear').onclick = action(async () => {
  if (!confirm('Delete all local exports, checkpoints and saved post IDs in this Chrome profile? Downloaded files will remain.')) return;
  await background({ type: 'CLEAR' });
  await refresh();
});
$('history').onchange = showExport;
$('download').onclick = action(async () => {
  $('download').disabled = true;
  try {
    await background({ type: 'DOWNLOAD', id: $('history').value, format: $('format').value });
  } finally {
    await refresh();
  }
});

async function init() {
  await refresh();
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (/^https:\/\/(x|twitter)\.com\//.test(tab.url)) {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    await poll();
  } else {
    tab = null;
    $('pageInfo').textContent = 'Open x.com/i/history to fetch posts.';
  }
  async function tick() {
    try {
      if (tab) await poll();
      else await refresh();
      setTimeout(tick, 1500);
    } catch (err) {
      $('error').textContent = err.message;
    }
  }
  setTimeout(tick, 1500);
}
action(init)();
