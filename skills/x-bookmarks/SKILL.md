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

1. Open `chrome://extensions` → enable Developer Mode
2. Click "Load unpacked" → select `skills/x-bookmarks/extension/`
3. Open `x.com/i/history` and select **Bookmarks** or **Likes**
4. Click the extension icon → "Fetch from this page"
5. Keep the tab open and save the Markdown file when Chrome prompts you.
6. Check the post count, missing links and stop reason. If the scroll limit was reached, increase **Max scroll rounds** and fetch again. An idle feed can also indicate a loading delay.
7. For JSON, reopen the popup and click **Download JSON** promptly. The last export is held in memory and can disappear when Chrome stops the extension worker.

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
