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
  const DEFAULT_MAX_ROUNDS = 20;

  // --- State ---

  let isRunning = false;
  let lastError = '';
  let hudTimer;
  let stopRequested = false;
  const collected = new Map();
  const linkedText = new Set();
  let missingLinks = 0;
  let stopReason = '';
  let stats = { rounds: 0, saved: 0, deduped: 0, idle: 0 };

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

  // --- Toast ---

  function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    const bg = type === 'success' ? '#00ba7c' : type === 'error' ? '#f4212e' : '#1d9bf0';
    toast.style.cssText = `
      position: fixed; bottom: 20px; right: 20px; z-index: 99999;
      background: ${bg}; color: white; padding: 10px 16px;
      border-radius: 8px; font: 13px/1.4 system-ui, sans-serif;
      box-shadow: 0 2px 8px rgba(0,0,0,0.3); max-width: 300px;
      transition: opacity 0.3s;
    `;
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = '0';
      setTimeout(() => toast.remove(), 300);
    }, 3000);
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

  function scrollToTop() {
    window.scrollTo(0, 0);
    return new Promise((r) => setTimeout(r, 800));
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
      const key = JSON.stringify([author, data.createdAt, data.text]);
      if (post) {
        // A timestamp link can render one scroll later than its text.
        if (collected.delete(key)) missingLinks--;
        if (data.createdAt) {
          const undated = JSON.stringify([author, '', data.text]);
          if (collected.delete(undated)) missingLinks--;
          linkedText.add(undated);
        }
        linkedText.add(key);
        if (!collected.has(post.id) || !collected.get(post.id).text) {
          collected.set(post.id, { ...data, id: post.id });
        }
      } else if (data.text && !linkedText.has(key) && !collected.has(key)) {
        collected.set(key, data);
        missingLinks++;
      }
    }
    return collected.size - before;
  }

  async function runFetch(maxRounds) {
    if (isRunning) {
      showToast('Already running!', 'error');
      return;
    }

    isRunning = true;
    lastError = '';
    stopRequested = false;
    clearTimeout(hudTimer);
    collected.clear();
    linkedText.clear();
    missingLinks = 0;
    stopReason = '';
    stats = { rounds: 0, saved: 0, deduped: 0, idle: 0 };

    try {
      createHUD();
      const source = detectSource();
      if (source === 'page') throw new Error('Open x.com/i/history and select Bookmarks or Likes.');
      await collectRounds(maxRounds, source);
      if (!collected.size) {
        const root = timeline();
        const count = selector => root.querySelectorAll(selector).length;
        throw new Error(`No posts detected (cards ${count(CARD)}, text ${count(TEXT)}, links ${count(LINK)}, timestamps ${count('time')}).`);
      }
      updateHUD('Requesting download...');
      const result = await chrome.runtime.sendMessage({
        type: 'FETCH_COMPLETE',
        tweets: Array.from(collected.values()),
        source,
        stopReason,
      });
      if (!result?.success) throw new Error(result?.error || 'No response from X Fetcher');
      updateHUD(`Download started for ${result.count} tweets${missingLinks ? ` (${missingLinks} without links)` : ''}`);
    } catch (err) {
      lastError = err.message;
      updateHUD(lastError);
    } finally {
      isRunning = false;
      hudTimer = setTimeout(removeHUD, lastError ? 10000 : 3000);
    }
  }

  async function collectRounds(maxRounds, source) {
    await scrollToTop();
    if (detectSource() !== source) throw new Error('Page changed. Select the original tab and retry.');

    // Collect whatever is visible at the top before first scroll
    stats.saved += collectVisibleTweets();

    let consecutiveIdle = 0;
    for (let round = 0; round < maxRounds && !stopRequested; round++) {
      const before = window.scrollY;
      const height = document.documentElement.scrollHeight;
      window.scrollBy(0, Math.floor(window.innerHeight * 0.8));
      await new Promise((r) => setTimeout(r, SCROLL_DELAY_MS));

      if (detectSource() !== source) throw new Error('Page changed. Return to the original page and retry.');
      const newCount = collectVisibleTweets();
      stats.rounds = round + 1;
      stats.saved += newCount;

      // Virtualized timelines can keep the same height while scrolling.
      const advanced = window.scrollY > before || document.documentElement.scrollHeight > height;
      consecutiveIdle = advanced || newCount ? 0 : consecutiveIdle + 1;
      updateHUD(`Round ${round + 1}/${maxRounds} | ${collected.size} tweets found${missingLinks ? ` (${missingLinks} without links)` : ''}`);
      if (consecutiveIdle >= MAX_IDLE_ROUNDS) {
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
      const active = tabs.find(tab => tab.getAttribute('aria-selected') === 'true');
      if (!active) return 'bookmarks';
      const label = (active.textContent || active.getAttribute('aria-label') || '').trim();
      if (/^(likes|喜欢|喜歡|赞|讚|点赞|いいね)$/i.test(label)) return 'likes';
      if (/^(bookmarks|书签|書籤|收藏|ブックマーク)$/i.test(label)) return 'bookmarks';
      // X lists Bookmarks first and Likes second in localized two-tab views.
      if (tabs.length === 2) return active === tabs[0] ? 'bookmarks' : 'likes';
      return 'page';
    }
    if (/^\/i\/bookmarks(?:\/|$)/.test(p)) return 'bookmarks';
    if (/^\/[^/]+\/likes\/?$/.test(p)) return 'likes';
    return 'page';
  }

  // --- Message Handling ---

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'START_FETCH') {
      runFetch(msg.maxRounds || DEFAULT_MAX_ROUNDS);
      sendResponse({ started: true });
    }
    if (msg.type === 'STOP_FETCH') {
      stopRequested = true;
      sendResponse({ stopped: true });
    }
    if (msg.type === 'STATUS') {
      sendResponse({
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
