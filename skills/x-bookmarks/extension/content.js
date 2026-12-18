/**
 * X Fetcher — Content Script
 *
 * Scrapes tweets from x.com DOM on bookmarks and likes pages.
 * Uses scroll-to-load pattern to collect all visible tweets.
 */

(function () {
  'use strict';

  if (globalThis.xFetcherLoaded) return;
  globalThis.xFetcherLoaded = true;

  const SCROLL_DELAY_MS = 2000;
  const MAX_IDLE_ROUNDS = 3;
  const DEFAULT_MAX_ROUNDS = 500;

  // --- State ---

  let isRunning = false;
  let lastError = '';
  let hudTimer;
  let stopRequested = false;
  const collected = new Map();
  let cardKeys;
  let seen;
  let run;
  const prior = new Set();
  let message = '';
  let exportId;
  const skipped = new Set();
  let missingLinks = 0;
  let stopReason = '';
  let stats = { rounds: 0, duplicates: 0 };

  // --- HUD ---

  function createHUD() {
    let hud = document.getElementById('x-fetcher-hud');
    if (hud) return hud;

    hud = document.createElement('div');
    hud.id = 'x-fetcher-hud';
    hud.style.cssText = `
      position: fixed; top: 12px; right: 12px; z-index: 99999;
      background: #1d9bf0; color: white; padding: 12px 16px;
      border-radius: 8px; font: 13px/1.5 system-ui, sans-serif;
      box-shadow: 0 2px 12px rgba(0,0,0,0.3); min-width: 220px;
    `;
    hud.innerHTML = '<b>X Fetcher</b><br><span id="x-fetcher-status">Starting...</span>';
    document.body.appendChild(hud);
    return hud;
  }

  function updateHUD(text) {
    const el = document.getElementById('x-fetcher-status');
    if (el) el.textContent = text;
  }

  function removeHUD() {
    const hud = document.getElementById('x-fetcher-hud');
    if (hud) hud.remove();
  }

  // --- DOM Extraction ---

  const CARD = 'article, [role="article"], [data-testid="tweet"], [data-testid="post"], [data-testid="cellInnerDiv"], [role="listitem"]';
  const TEXT = '[data-testid="tweetText"], [data-testid="postText"]';
  const LINK = 'a[href*="/status/"], a[href*="/statuses/"], a[href*="/post/"]';
  const EXCLUDED = '[data-testid="quoteTweet"], [data-testid="sidebarColumn"], [aria-hidden="true"], aside';

  function timeline() {
    return document.querySelector('[data-testid="primaryColumn"]') ||
      document.querySelector('main, [role="main"]') || document;
  }

  function parsePostLink(link) {
    let url;
    try {
      url = new URL(link.getAttribute('href'), window.location.href);
    } catch {
      return null;
    }
    if (!/^(?:www\.|mobile\.)?(?:x|twitter)\.com$/i.test(url.hostname)) return null;
    const match = url.pathname.match(/^\/(i\/web|[\w]+)\/(?:status|statuses|post)\/(\d+)(?:\/|$)/);
    if (!match) return null;
    const [, owner, id] = match;
    const screenName = owner === 'i' || owner === 'i/web' ? '' : owner;
    return { id, screenName, url: `https://x.com/${screenName || 'i'}/status/${id}` };
  }

  function postContainer(link, root) {
    const card = link.closest(CARD);
    if (card) return card;
    // Some layouts use plain divs. Stop before crossing into another post.
    let best = link;
    for (let el = link.parentElement; el && el !== root; el = el.parentElement) {
      if (el.querySelectorAll('time').length > 1 || el.querySelectorAll(TEXT).length > 1) break;
      best = el;
      if (el.querySelector(TEXT)) break;
    }
    return best;
  }

  function extractTweetFromArticle(article, data) {
    // Author name
    const userEl = article.querySelector('[data-testid="User-Name"]');
    if (userEl) {
      const nameEl = userEl.querySelector('span');
      if (nameEl) data.author = nameEl.textContent.trim();
    }

    // Text
    const textEl = article.querySelector(TEXT) || article.querySelector('div[lang]');
    data.text = textEl ? textEl.innerText.trim() : '';

    // Date
    const timeEl = article.querySelector('time');
    data.createdAt = timeEl?.getAttribute('datetime') || '';

    // Metrics
    const group = article.querySelector('[role="group"]');
    if (group) {
      data.likes = extractCount(group.querySelector('[data-testid="like"]'));
      data.retweets = extractCount(group.querySelector('[data-testid="retweet"]'));
      data.replies = extractCount(group.querySelector('[data-testid="reply"]'));
    }
    const analyticsLink = article.querySelector('a[href*="/analytics"]');
    if (analyticsLink) {
      data.views = parseMetricText(analyticsLink.getAttribute('aria-label') || '');
    }

    // Media
    data.media = [];
    const images = article.querySelectorAll('[data-testid="tweetPhoto"] img');
    for (const img of images) {
      const src = img.src;
      if (src && !src.includes('profile_images')) {
        data.media.push({ type: 'image', url: src });
      }
    }

    return data;
  }

  function extractCount(el) {
    if (!el) return 0;
    const label = el.getAttribute('aria-label') || '';
    return parseMetricText(label);
  }

  function parseMetricText(text) {
    if (!text) return 0;
    const match = text.match(/([\d,]+\.?\d*[KkMm]?)/);
    if (!match) return 0;
    let num = match[1].replace(/,/g, '');
    const lower = num.toLowerCase();
    if (lower.endsWith('k')) num = String(parseFloat(num) * 1000);
    else if (lower.endsWith('m')) num = String(parseFloat(num) * 1000000);
    return parseInt(num, 10) || 0;
  }

  // --- Scroll + Collect ---

  async function request(msg) {
    const response = await chrome.runtime.sendMessage(msg);
    if (!response?.success) throw new Error(response?.error || 'X Fetcher did not respond.');
    return response;
  }

  function context() {
    const source = detectSource();
    const profile = document.querySelector('[data-testid="AppTabBar_Profile_Link"]');
    const account = profile?.getAttribute('href')?.split('/')[1]?.toLowerCase() || '';
    const path = window.location.pathname.toLowerCase().replace(/\/$/, '');
    const feed = /^\/i\/history(?:\/(likes|bookmarks))?$/.test(path) ? source : path;
    return { source, account, scope: [account || 'local', source, feed].join(':') };
  }

  function progress() {
    return `Round ${stats.rounds} · ${collected.size + skipped.size} total · ${collected.size - prior.size} new · ${collected.size} to export · ${stats.duplicates} repeats · ${skipped.size} skipped · ${missingLinks} without links`;
  }

  function collectVisibleTweets() {
    const root = timeline();
    const cards = new Map();
    for (const el of root.querySelectorAll(`${LINK}, ${TEXT}`)) {
      if (el.closest(EXCLUDED)) continue;
      if (el.matches(TEXT)) {
        const card = el.closest(CARD) || el.parentElement;
        if (!cards.has(card)) cards.set(card, null);
        continue;
      }
      const post = parsePostLink(el);
      if (!post) continue;
      const card = postContainer(el, root);
      if (!cards.get(card) || el.querySelector('time')) cards.set(card, post);
    }

    const before = collected.size;
    for (const [card, post] of cards) {
      const author = card.querySelector('[data-testid="User-Name"]')?.innerText || '';
      const screenName = post?.screenName || author.match(/@(\w+)/)?.[1] || '';
      const data = extractTweetFromArticle(card, { screenName, url: post?.url || null });
      const previous = cardKeys.get(card);
      const same = previous && previous.text === data.text && previous.author === author &&
        (!previous.date || !data.createdAt || previous.date === data.createdAt);
      // Upgrade only this DOM card. Identical captions on other posts are independent.
      if (post) {
        if (same && previous.key.startsWith('temp:') && collected.delete(previous.key)) missingLinks--;
        cardKeys.set(card, { key: post.id, author, text: data.text, date: data.createdAt });
        if (seen.has(post.id) && run.mode === 'all') prior.add(post.id);
        if (seen.has(post.id) && run.mode === 'new') {
          if (skipped.has(post.id)) stats.duplicates++;
          skipped.add(post.id);
          continue;
        }
        const old = collected.get(post.id);
        if (old) stats.duplicates++;
        if (!old || data.text.length > old.text.length) collected.set(post.id, { ...data, id: post.id });
      } else if (data.text && !same) {
        const key = 'temp:' + crypto.randomUUID();
        cardKeys.set(card, { key, author, text: data.text, date: data.createdAt });
        collected.set(key, data);
        missingLinks++;
      } else if (same) {
        stats.duplicates++;
      }
    }
    return collected.size - before;
  }

  async function checkpoint() {
    if (context().scope !== run.scope) throw new Error('Page changed. Resume on the original tab.');
    const added = collectVisibleTweets();
    await request({ type: 'CHECKPOINT', ...run, y: window.scrollY, entries: [...collected] });
    updateHUD(progress());
    return added;
  }

  async function runFetch(options) {
    if (isRunning) return;
    isRunning = true;
    lastError = message = stopReason = '';
    exportId = null;
    stopRequested = false;
    clearTimeout(hudTimer);
    collected.clear();
    skipped.clear();
    prior.clear();
    cardKeys = new WeakMap();
    missingLinks = 0;
    stats = { rounds: 0, duplicates: 0 };

    try {
      createHUD();
      const { source, scope, account } = context();
      if (source === 'page') throw new Error('Cannot identify the selected tab. Select Bookmarks or Likes on X History.');
      if (!account && (options.mode === 'new' || (options.resume && !options.allowLocal))) {
        throw new Error('Cannot identify the X account. Show the profile navigation and try again.');
      }
      const state = await request({ type: 'BEGIN', scope, mode: options.mode || 'all', resume: options.resume });
      run = { scope, token: state.token, mode: state.mode };
      seen = new Set(state.seen);
      for (const [key, post] of state.entries) {
        if (seen.has(post.id) && run.mode === 'all') prior.add(post.id);
        if (seen.has(post.id) && run.mode === 'new') skipped.add(post.id);
        else collected.set(key, post);
        if (!post.id) missingLinks++;
      }
      const limit = Math.min(5000, Math.max(1, parseInt(options.maxRounds, 10) || DEFAULT_MAX_ROUNDS));
      await collectRounds(limit, state.y);
      if (!collected.size && !skipped.size) {
        const root = timeline();
        const count = selector => root.querySelectorAll(selector).length;
        throw new Error(`No posts detected (cards ${count(CARD)}, text ${count(TEXT)}, links ${count(LINK)}, timestamps ${count('time')}).`);
      }
      updateHUD('Saving export…');
      const result = await request({ type: 'FETCH_COMPLETE', ...run, tweets: [...collected.values()],
        source, stopReason, format: options.format || 'md' });
      exportId = result.id;
      message = result.count ? Object.entries(result.files).map(([kind, file]) => kind + ' ' + file.state).join(', ') :
        'No new posts found';
      updateHUD(message + ' · ' + stopReason);
    } catch (err) {
      lastError = err.message;
      updateHUD(lastError);
    } finally {
      isRunning = false;
      hudTimer = setTimeout(removeHUD, lastError ? 10000 : 5000);
    }
  }

  async function collectRounds(maxRounds, y) {
    // Reloaded virtual feeds may clamp the restored position. Continue from
    // the last reachable viewport and merge the saved IDs as content loads.
    window.scrollTo(0, Math.max(0, (y || 0) - window.innerHeight));
    await new Promise(resolve => setTimeout(resolve, 800));
    await checkpoint();
    let idle = 0;
    for (let round = 0; round < maxRounds && !stopRequested; round++) {
      const before = window.scrollY;
      const height = document.documentElement.scrollHeight;
      window.scrollBy(0, Math.floor(window.innerHeight * 0.8));
      await new Promise(resolve => setTimeout(resolve, SCROLL_DELAY_MS));
      stats.rounds++;
      const added = await checkpoint();
      const moved = window.scrollY > before || document.documentElement.scrollHeight > height;
      idle = moved || added > 0 ? 0 : idle + 1;
      if (idle >= MAX_IDLE_ROUNDS) {
        stopReason = 'No more scroll progress';
        return;
      }
    }
    stopReason = stopRequested ? 'Stopped by user' : 'Scroll limit reached';
  }

  function detectSource() {
    const p = window.location.pathname;
    if (/^\/i\/history(?:\/|$)/.test(p)) {
      if (/^\/i\/history\/likes\/?$/.test(p)) return 'likes';
      if (!/^\/i\/history(?:\/bookmarks)?\/?$/.test(p)) return 'page';

      // History can switch tabs without changing the URL.
      const column = document.querySelector('[data-testid="primaryColumn"]') || document;
      const tabs = Array.from(column.querySelectorAll('[role="tablist"] [role="tab"]'));
      const selected = tabs.filter(tab => tab.getAttribute('aria-selected') === 'true');
      if (selected.length > 1) return 'page';
      const active = selected[0];
      if (!active) return /^\/i\/history\/bookmarks\/?$/.test(p) ? 'bookmarks' : 'page';
      const label = active.textContent.trim() || active.getAttribute('aria-label')?.trim() || '';
      if (/^(likes|喜欢|喜歡|赞|讚|点赞|いいね)$/i.test(label)) return 'likes';
      if (/^(bookmarks|书签|書籤|收藏|ブックマーク)$/i.test(label)) return 'bookmarks';
      return 'page';
    }
    if (/^\/i\/bookmarks(?:\/|$)/.test(p)) return 'bookmarks';
    if (/^\/[^/]+\/likes\/?$/.test(p)) return 'likes';
    return 'page';
  }

  // --- Message Handling ---

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'START_FETCH') {
      runFetch(msg);
      sendResponse({ started: true });
    }
    if (msg.type === 'STOP_FETCH') {
      stopRequested = true;
      sendResponse({ stopped: true });
    }
    if (msg.type === 'STATUS') {
      sendResponse({
        ...context(),
        progress: progress(), message, exportId,
        error: lastError,
        isRunning,
        count: collected.size,
        missingLinks,
        stopReason,
        rounds: stats.rounds,
        pathname: window.location.pathname,
      });
    }
  });
})();
