---
name: x-bookmarks
description: Fetch and save X/Twitter bookmarks, likes, and individual tweets as Markdown. No auth tokens needed. Use when asked to save, fetch, or export content from X/Twitter.
---

# X Bookmarks Fetcher

Save X/Twitter content as Markdown without manually supplying API tokens or cookies. Bulk exports require a signed-in X tab.

## Components

| Tool | Purpose |
|------|---------|
| `fetch-tweet.js` | CLI — fetch individual tweets by URL via FxTwitter API |
| `extension/` | Chrome extension — scrape bookmarks/likes pages from DOM |
| `filter-bookmarks.js` | Filter bookmark JSON by date (legacy) |
| `convert-bookmarks-to-md.js` | Convert extension or legacy bird JSON to Markdown |

## Quick Start

### Fetch individual tweets (CLI)

```bash
# Single tweet
node skills/x-bookmarks/fetch-tweet.js --url https://x.com/user/status/123

# Multiple tweets
node skills/x-bookmarks/fetch-tweet.js --url URL1 --url URL2 -o my-bookmarks.md

# From a file of URLs (one per line, # comments supported)
node skills/x-bookmarks/fetch-tweet.js --file urls.txt

# From stdin (pipe)
pbpaste | node skills/x-bookmarks/fetch-tweet.js --stdin

# Custom output file
node skills/x-bookmarks/fetch-tweet.js --url URL -o weekly-digest.md
```

### Fetch bookmarks/likes page (Chrome Extension)

1. In Chrome 116 or later, enable Developer mode at `chrome://extensions`. Load unpacked from `skills/x-bookmarks/extension/`. After an update, reload the extension and refresh X.
2. Sign in, open `https://x.com/i/history`, select **Bookmarks** or **Likes**, then check the account and feed in the popup.
3. Choose Markdown, JSON, both, or Obsidian Markdown. Obsidian exports one note with YAML fields for date, authors, source URLs and tags. Save it inside your vault.
4. **Fetch All** collects the visible feed as X loads it. **Fetch New** scans the same feed and excludes post IDs from completed downloads for that account and feed. It requires an identifiable profile. Posts without IDs may repeat.
5. Keep the X tab open. **Stop and save** exports the current result. Use **Resume** on the same feed after an interruption, a stop or the scroll limit. **Discard checkpoint** lets you start over.
6. Check the stop reason and the status of each file in **Local export history**. Retry a canceled or interrupted download there. If one of two formats succeeds, the posts count as exported. Use history for the missing format.

The default limit is 500 scrolls per run, adjustable from 1 to 5000. Three stationary rounds stop collection. A slow feed can look finished. Check the oldest exported post before assuming the export is complete.

Exports and checkpoints contain private post data. They persist locally in the Chrome profile, where anyone with profile access can reopen them. **Clear local history and checkpoints** also resets Fetch New, leaving downloaded files intact.

To convert a saved JSON export, run `node skills/x-bookmarks/convert-bookmarks-to-md.js export.json -o export.md`. Date filters use post creation dates, not the date you bookmarked a post.

## How It Works

- **CLI**: Uses [FxTwitter API](https://docs.fxtwitter.com/) — a free, public, no-auth API that returns tweet data in JSON format
- **Extension**: Scrapes tweets from the DOM on x.com using `data-testid` selectors, then downloads via Chrome's `chrome.downloads` API
- The extension reads rendered posts locally. The individual-post CLI sends post identifiers to FxTwitter.

## Output Format

```markdown
# X Bookmarks

Fetched: 2026-03-30
Source: bookmarks | likes | urls
Total: 42 tweets

---
## @username — 2026-03-30

Tweet text here...

Likes: 42 | Retweets: 10 | Replies: 5 | Views: 12K
[View tweet](https://x.com/user/status/123)

![image](https://pbs.twimg.com/...)

---
```

## Troubleshooting

| Issue | Solution |
|-------|----------|
| Tweet returns 404 | Tweet may be deleted, private, or from a suspended account |
| Extension can't find tweets | Check the selected History tab and visible posts. Record the cards, text, links and timestamps counts from the error. |
| Rate limited | Wait a few minutes and retry |
| Extension HUD not showing | Reload the extension in chrome://extensions, then refresh the X tab |
