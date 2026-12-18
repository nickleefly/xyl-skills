// --- Markdown Generation ---

function formatCount(n) {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return String(n);
}

function escapeMarkdown(text) {
  if (!text) return '';
  return text.replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function formatDate(dateStr) {
  if (!dateStr) return 'unknown';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr.split('T')[0] || dateStr;
  return d.toISOString().split('T')[0];
}

function buildMarkdown(tweets, source, stopReason, date, obsidian = false) {
  const now = date;
  const lines = [
    source === 'likes' ? '# X Likes' : '# X Bookmarks',
    '',
    `Fetched: ${now}`,
    `Source: ${source}`,
    `Total: ${tweets.length} tweets`,
    `Without links: ${tweets.filter(t => !t.url).length}`,
    `Stopped: ${stopReason}`,
    '',
    '---',
    '',
  ];

  for (const tweet of tweets) {
    const header = tweet.screenName
      ? `## @${tweet.screenName} — ${formatDate(tweet.createdAt)}`
      : `## Tweet — ${formatDate(tweet.createdAt)}`;
    lines.push(header);
    lines.push('');
    lines.push(escapeMarkdown(tweet.text));
    lines.push('');

    const metrics = [];
    if (tweet.likes) metrics.push(`Likes: ${formatCount(tweet.likes)}`);
    if (tweet.retweets) metrics.push(`Retweets: ${formatCount(tweet.retweets)}`);
    if (tweet.replies) metrics.push(`Replies: ${formatCount(tweet.replies)}`);
    if (tweet.views) metrics.push(`Views: ${formatCount(tweet.views)}`);
    if (metrics.length) lines.push(metrics.join(' | '));

    lines.push(tweet.url ? `[View tweet](${tweet.url})` : '*Original post link unavailable.*');

    for (const m of tweet.media || []) {
      lines.push('');
      if (m.type === 'image') {
        lines.push(`![image](${m.url})`);
      }
    }

    lines.push('');
    lines.push('---');
    lines.push('');
  }

  if (obsidian) {
    const authors = [...new Set(tweets.map(t => t.screenName || t.author).filter(Boolean))];
    const urls = tweets.map(t => t.url).filter(Boolean);
    lines.unshift('---', 'date: ' + now, 'author: ' + JSON.stringify(authors),
      'source: ' + JSON.stringify(urls), 'tags: [x, ' + source + ']', '---', '');
  }
  return lines.join('\n');
}

// Keep private history in the extension, inaccessible to page content scripts.
const local = chrome.storage.local;
local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
const read = async key => (await local.get(key))[key];
const write = (key, value) => local.set({ [key]: value });
const summary = ({ tweets, ...info }) => ({ ...info, count: tweets.length });
const formats = ['md', 'json', 'both', 'obsidian'];

// Serialize short storage operations, never a Save As prompt.
let queue = Promise.resolve();
function exclusive(fn) {
  const result = queue.then(fn);
  queue = result.catch(() => {});
  return result;
}

async function save(record) {
  const list = (await read('history') || []).filter(row => row.id !== record.id);
  list.push(summary(record));
  list.sort((a, b) => b.time - a.time);
  await local.set({ history: list, [record.id]: record });
}

let opening;
async function blobUrl(body, mime) {
  if (!(await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length) {
    opening ||= chrome.offscreen.createDocument({
      url: 'blob.html', reasons: ['BLOBS'], justification: 'Create local files for large bookmark exports'
    }).finally(() => { opening = null; });
    await opening;
  }
  return chrome.runtime.sendMessage({ target: 'blob', body, mime });
}

async function settle(id, format, downloadId) {
  const [item] = await chrome.downloads.search({ id: downloadId });
  if (item?.state === 'in_progress') return;
  await exclusive(async () => {
    const record = await read(id);
    const file = record?.files[format];
    if (file?.downloadId !== downloadId || file.state !== 'pending') return;
    if (item?.state === 'complete') {
      const key = 'seen:' + record.scope;
      const seen = new Set(await read(key) || []);
      for (const post of record.tweets) if (post.id) seen.add(post.id);
      await write(key, [...seen]);
      file.state = 'complete';
    } else {
      file.state = item?.error || 'Interrupted or removed';
    }
    await save(record);
    if (item?.url?.startsWith('blob:')) {
      await chrome.runtime.sendMessage({ target: 'blob', release: item.url }).catch(() => {});
    }
  });
}

async function reconcile(changedId) {
  for (const row of await read('history') || []) {
    for (const [format, file] of Object.entries(row.files)) {
      if (file.state === 'pending' && (changedId == null || changedId === file.downloadId)) {
        await settle(row.id, format, file.downloadId);
      }
    }
  }
}
chrome.downloads.onChanged.addListener(change => {
  if (change.state) reconcile(change.id).catch(console.error);
});

async function download(id, format) {
  if (!formats.includes(format)) throw new Error('Choose a format.');
  const record = await read(id);
  if (!record?.tweets.length) throw new Error('Export unavailable.');
  const errors = [];
  for (const kind of format === 'both' ? ['md', 'json'] : [format]) {
    const json = kind === 'json';
    const obsidian = kind === 'obsidian';
    const date = new Date(record.time).toISOString().slice(0, 10);
    const body = json ? JSON.stringify(record.tweets, null, 2) :
      buildMarkdown(record.tweets, record.source, record.stopReason, date, obsidian);
    const filename = 'x-' + record.source + '-' + date + (obsidian ? '-obsidian' : '') + (json ? '.json' : '.md');
    let url;
    const file = {};
    try {
      url = await blobUrl(body, json ? 'application/json' : 'text/markdown;charset=utf-8');
      file.downloadId = await chrome.downloads.download({ url, filename, saveAs: true });
      file.state = 'pending';
    } catch (err) {
      file.state = err.message;
      errors.push(kind + ' ' + err.message);
      if (url) await chrome.runtime.sendMessage({ target: 'blob', release: url }).catch(() => {});
    }
    await exclusive(async () => {
      const current = await read(id);
      if (!current) return;
      current.files[kind] = file;
      await save(current);
    });
    // The completion event can arrive before the download ID has been stored.
    if (file.state === 'pending') await settle(id, kind, file.downloadId);
  }
  if (errors.length) throw new Error(errors.join(', '));
  return summary(await read(id));
}

async function handle(msg) {
  switch (msg.type) {
    case 'HISTORY':
      await reconcile();
      return { history: await read('history') || [], drafts: await read('drafts') || {} };
    case 'BEGIN':
      await reconcile();
      return exclusive(async () => {
        const key = 'draft:' + msg.scope;
        const draft = await read(key);
        if (msg.resume && !draft) throw new Error('No checkpoint for this account and tab.');
        if (draft && !msg.resume) throw new Error('Resume or discard the existing checkpoint first.');
        const token = crypto.randomUUID();
        const state = draft || { scope: msg.scope, mode: msg.mode, entries: [], y: 0 };
        state.token = token;
        const drafts = await read('drafts') || {};
        drafts[msg.scope] = { count: state.entries.length, mode: state.mode, time: Date.now() };
        await local.set({ drafts, [key]: state });
        return { ...state, seen: await read('seen:' + msg.scope) || [] };
      });
    case 'CHECKPOINT':
      return exclusive(async () => {
        const key = 'draft:' + msg.scope;
        if ((await read(key))?.token !== msg.token) throw new Error('Another fetch replaced this run.');
        const drafts = await read('drafts') || {};
        drafts[msg.scope] = { count: msg.entries.length, mode: msg.mode, time: Date.now() };
        await local.set({ drafts, [key]: msg });
        return {};
      });
    case 'DISCARD':
      return exclusive(async () => {
        const drafts = await read('drafts') || {};
        delete drafts[msg.scope];
        await local.remove('draft:' + msg.scope);
        await write('drafts', drafts);
        return {};
      });
    case 'FETCH_COMPLETE': {
      const id = 'export:' + crypto.randomUUID();
      await exclusive(async () => {
        const key = 'draft:' + msg.scope;
        if ((await read(key))?.token !== msg.token) throw new Error('Checkpoint changed. Resume the latest run.');
        if (msg.tweets.length) {
          await save({ id, scope: msg.scope, time: Date.now(), tweets: msg.tweets,
            source: msg.source, stopReason: msg.stopReason, files: {} });
        }
        if (msg.stopReason === 'No more scroll progress') {
          const drafts = await read('drafts') || {};
          delete drafts[msg.scope];
          await local.remove(key);
          await write('drafts', drafts);
        }
      });
      return msg.tweets.length ? download(id, msg.format) : { count: 0 };
    }
    case 'DOWNLOAD': return download(msg.id, msg.format);
    case 'CLEAR':
      await exclusive(() => local.clear());
      return {};
    default: throw new Error('Unknown request.');
  }
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg.target === 'blob') return;
  handle(msg).then(data => reply({ success: true, ...data }), err => reply({ success: false, error: err.message }));
  return true;
});
