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

async function fetchPage(html, scroll = () => true) {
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
      result = msg;
      return { success: true, count: msg.tweets.length };
    }
  }};
  vm.runInNewContext(script('content.js'), {
    URL, document, window, chrome, setTimeout: fn => setImmediate(fn), clearTimeout: clearImmediate
  });
  const send = type => new Promise(resolve => receive({ type, maxRounds: 6 }, {}, resolve));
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
  let listener, markdown;
  vm.runInNewContext(script('background.js'), { chrome: {
    runtime: { onMessage: { addListener(fn) { listener = fn; } } },
    downloads: { async download(options) { markdown = decodeURIComponent(options.url); } }
  }});
  const response = await new Promise(resolve => listener(result, {}, resolve));
  assert.equal(response.success, true);
  assert.match(markdown, /Without links: 1/);
  assert.match(markdown, /Stopped: Scroll limit reached/);
  assert.match(markdown, /Original post link unavailable/);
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
