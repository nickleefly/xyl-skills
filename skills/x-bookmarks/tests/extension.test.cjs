const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, writeFileSync, mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { execFileSync } = require('node:child_process');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');

const script = name => readFileSync(join(__dirname, '../extension', name), 'utf8');
const text = '<div data-testid="tweetText">中文</div>';
const link = '<a href="/i/web/status/123"><time datetime="2026-12-18"></time></a>';

async function fetchPage(html, scroll = () => true, options = {}) {
  if (!html.includes('role="tablist"') && !options.noTab) {
    html = '<div role="tablist"><div role="tab" aria-selected="true">Bookmarks</div></div>' + html;
  }
  html = '<a data-testid="AppTabBar_Profile_Link" href="/tester"></a>' + html;
  const { document } = parseHTML(`<html><body><main>${html}</main></body></html>`);
  let receive, result, steps = 0;
  const window = {
    location: new URL('https://x.com/i/history'),
    scrollY: 0, innerHeight: 900, scrollTo() {},
    scrollBy(x, y) {
      if (scroll(document, ++steps)) this.scrollY += y;
    }
  };
  const chrome = { runtime: {
    onMessage: { addListener(fn) { receive = fn; } },
    async sendMessage(msg) {
      if (msg.type === 'BEGIN') return { success: true, mode: msg.mode, token: 'run',
        entries: options.entries || [], seen: options.seen || [], y: 0 };
      if (msg.type === 'CHECKPOINT') return { success: true };
      result = msg;
      return { success: true, count: msg.tweets.length, files: {} };
    }
  }};
  vm.runInNewContext(script('content.js'), {
    URL, document, window, chrome, crypto: require("node:crypto"), setTimeout: fn => setImmediate(fn), clearTimeout: clearImmediate
  });
  const send = type => new Promise(resolve => receive({ type, mode: options.mode, maxRounds: 6 }, {}, resolve));
  await send('START_FETCH');
  for (let i = 0; i < 20; i++) {
    await new Promise(setImmediate);
    const status = await send('STATUS');
    if (!status.isRunning) return { status, result, steps };
  }
  assert.fail('Fetch did not finish');
}

test('mixed cards retain text, deduplicate IDs and exclude quotes and sidebars', async () => {
  const { result, status, steps } = await fetchPage(`
    <article>${text}</article>
    <div data-testid="cellInnerDiv">${link}<div data-testid="postText">second</div>
      <div data-testid="quoteTweet"><a href="/user/status/99"></a></div>
    </div>
    <article>${link}</article><aside><article>${text}</article></aside>`);
  assert.equal(steps, 6);
  assert.equal(result.stopReason, 'Scroll limit reached');
  assert.equal(status.missingLinks, 1);
  assert.deepEqual(Array.from(result.tweets, t => t.text), ['中文', 'second']);
  assert.equal(result.tweets[1].url, 'https://x.com/i/status/123');
});

test('identical text on distinct cards survives when one has a link', async () => {
  const { result, status } = await fetchPage(`<article>${text}</article><article>${link}${text}</article>`);
  assert.equal(result.tweets.length, 2);
  assert.equal(status.missingLinks, 1);
});

test('ambiguous History selection never defaults to Bookmarks', async () => {
  const { status, result } = await fetchPage(`<article>${link}</article>`, undefined, { noTab: true });
  assert.match(status.error, /Cannot identify/);
  assert.equal(result, undefined);
});

test('incremental run keeps only unseen IDs and unresolved posts', async () => {
  const { result } = await fetchPage(`<article>${link}</article><article>${text}</article>`,
    undefined, { mode: 'new', seen: ['123'] });
  assert.deepEqual(Array.from(result.tweets, t => t.url), [null]);
});

test('checkpoint merges previous IDs and current posts', async () => {
  const { result } = await fetchPage(`<article>${link}</article>`, undefined,
    { entries: [['321', { id: '321', text: 'prior' }]] });
  assert.deepEqual(Array.from(result.tweets, t => t.id), ['321', '123']);
});

test('a late link replaces its text-only entry', async () => {
  const { result, status } = await fetchPage(`<article>${text}</article>`, (doc, step) => {
    if (step === 4) doc.querySelector('article').innerHTML += link;
    return true;
  });
  assert.equal(status.missingLinks, 0);
  assert.equal(result.tweets.length, 1);
  assert.equal(result.tweets[0].id, '123');
});

test('empty moving feed continues, stationary feed reports diagnostics', async () => {
  assert.equal((await fetchPage('')).steps, 6);
  const { status, steps, result } = await fetchPage('<article></article>', () => false);
  assert.equal(steps, 3);
  assert.match(status.error, /cards 1, text 0, links 0/);
  assert.equal(result, undefined);
});

test('switching from Bookmarks to Likes aborts the export', async () => {
  const { status, result } = await fetchPage(`
    <div role="tablist"><div role="tab" aria-selected="true">书签</div>
    <div role="tab">喜欢</div></div><article>${text}</article>`, doc => {
    const tabs = doc.querySelectorAll('[role=tab]');
    tabs[0].setAttribute('aria-selected', 'false');
    tabs[1].setAttribute('aria-selected', 'true');
    return true;
  });
  assert.match(status.error, /Page changed/);
  assert.equal(result, undefined);
});

test('converter handles extension and legacy JSON together', t => {
  const dir = mkdtempSync(join(tmpdir(), 'x-fetch-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const input = join(dir, 'in.json');
  const output = join(dir, 'out.md');
  writeFileSync(input, JSON.stringify([
    { author: 'Name', screenName: 'nick', url: 'https://x.com/nick/status/1', likes: 23 },
    { text: 'text only', url: null },
    { author: { username: 'legacy' }, id: '2', likeCount: 34 }
  ]));
  execFileSync(process.execPath, [join(__dirname, '../convert-bookmarks-to-md.js'), input, '-o', output]);
  const md = readFileSync(output, 'utf8');
  assert.match(md, /Name \(@nick\)/);
  assert.match(md, /Likes: 23/);
  assert.match(md, /legacy\/status\/2/);
  assert.doesNotMatch(md, /undefined|\(null\)/);
});

function worker(store = {}, states = ['complete']) {
  let handler, changed;
  const bodies = [], downloads = [];
  const chrome = {
    storage: { local: {
      setAccessLevel() {},
      async get(key) { return { [key]: structuredClone(store[key]) }; },
      async set(values) { Object.assign(store, structuredClone(values)); },
      async remove(key) { delete store[key]; },
      async clear() { for (const key of Object.keys(store)) delete store[key]; }
    } },
    runtime: {
      onMessage: { addListener(fn) { handler = fn; } },
      async getContexts() { return [{}]; },
      async sendMessage(msg) {
        if (msg.release) return;
        bodies.push(msg.body);
        return 'blob:test';
      }
    },
    downloads: {
      onChanged: { addListener(fn) { changed = fn; } },
      async download({ url }) {
        const state = states.shift();
        if (state === 'cancel') throw Error('Canceled');
        return downloads.push({ url, state, error: state === 'interrupted' ? 'USER_CANCELED' : '' });
      },
      async search({ id }) { return [downloads[id - 1]]; }
    }
  };
  vm.runInNewContext(script('background.js'), { chrome, crypto: require('node:crypto'), console });
  const send = (type, data = {}) => new Promise(resolve =>
    handler({ type, scope: 'tester:bookmarks', ...data }, {}, resolve));
  return { send, bodies, downloads, changed, store };
}

const sample = { source: 'bookmarks', format: 'md', stopReason: 'No more scroll progress',
  tweets: [{ id: '123', text: 'hello', screenName: 'test', url: 'https://x.com/test/status/123' },
    { text: 'unlinked', url: null }] };

test('download verification, both formats, history across restarts and Obsidian', async () => {
  const { send, bodies, store } = worker({}, ['complete', 'interrupted']);
  const { token } = await send('BEGIN', { mode: 'all' });
  const result = await send('FETCH_COMPLETE', { ...sample, token, format: 'both' });
  assert.equal(result.files.md.state, 'complete');
  assert.equal(result.files.json.state, 'USER_CANCELED');
  assert.match(bodies[0], /Without links: 1/);
  assert.match(bodies[0], /Stopped: No more scroll progress/);
  assert.match(bodies[0], /Original post link unavailable/);
  assert.deepEqual(JSON.parse(bodies[1]), sample.tweets);
  const next = worker(store);
  assert.equal((await next.send('HISTORY')).history.length, 1);
  await next.send('DOWNLOAD', { id: result.id, format: 'obsidian' });
  assert.match(next.bodies[0], /^---\ndate: .+\nauthor: \["test"\]\nsource: .*123.*\ntags: \[x, bookmarks\]/);
  assert.deepEqual((await next.send('BEGIN', { mode: 'new' })).seen, ['123']);
  assert.equal((await next.send('BEGIN', { mode: 'new', scope: 'tester:likes' })).seen.length, 0);
  await next.send('CLEAR');
  assert.equal(Object.keys(store).length, 0);
});

test('canceled downloads are retryable and pending files are not marked seen', async () => {
  const { send, store, downloads } = worker({}, ['cancel', 'in_progress']);
  const { token } = await send('BEGIN', { mode: 'all' });
  const result = await send('FETCH_COMPLETE', { ...sample, token });
  assert.match(result.error, /Canceled/);
  const [row] = (await send('HISTORY')).history;
  assert.equal(row.files.md.state, 'Canceled');
  const retry = await send('DOWNLOAD', { id: row.id, format: 'md' });
  assert.equal(retry.files.md.state, 'pending');
  assert.equal(store['seen:tester:bookmarks'], undefined);
  downloads[0].state = 'complete';
  assert.equal((await send('HISTORY')).history[0].files.md.state, 'complete');
  assert.deepEqual(store['seen:tester:bookmarks'], ['123']);
});

test('checkpoint survives worker restart and rejects stale writers', async () => {
  const { send, store } = worker();
  const { token } = await send('BEGIN', { mode: 'new' });
  const snapshot = { token, mode: 'new', entries: [['123', sample.tweets[0]]], y: 640 };
  await send('CHECKPOINT', snapshot);
  const next = worker(store);
  const resumed = await next.send('BEGIN', { resume: true });
  assert.equal(resumed.y, 640);
  assert.equal(resumed.mode, 'new');
  assert.deepEqual(resumed.entries, snapshot.entries);
  assert.equal((await send('CHECKPOINT', snapshot)).success, false);
  await next.send('DISCARD');
  assert.equal((await next.send('BEGIN', { resume: true })).success, false);
});
