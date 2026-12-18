# X Bookmarks Plugin

Save X/Twitter content as Markdown without API tokens.

## Project Structure

```
skills/x-bookmarks/
├── SKILL.md                    # Skill definition
├── guide.md                    # This file
├── fetch-tweet.js              # CLI tool — fetch tweets via FxTwitter API
├── filter-bookmarks.js         # Filter bookmark JSON by date (legacy)
├── convert-bookmarks-to-md.js  # Convert extension or legacy JSON to Markdown
└── extension/                  # Chrome extension for bookmarks/likes scraping
    ├── manifest.json           # Manifest V3
    ├── content.js              # DOM scraper
    ├── background.js           # Service worker (download handler)
    ├── popup.html              # Popup UI
    └── popup.js                # Popup logic
```

## Two Approaches

### 1. CLI (`fetch-tweet.js`)

For fetching specific tweets by URL. Uses FxTwitter API (no auth needed).

```bash
# Single URL
node skills/x-bookmarks/fetch-tweet.js --url https://x.com/user/status/123

# Batch from file
node skills/x-bookmarks/fetch-tweet.js --file urls.txt -o bookmarks.md

# From clipboard
pbpaste | node skills/x-bookmarks/fetch-tweet.js --stdin
```

Features:
- Deduplication by URL (won't re-fetch already saved tweets)
- Append mode (adds to existing output file)
- Error section for failed fetches
- Supports `# comments` and blank lines in URL files

### 2. Chrome Extension

For bulk-fetching from the Bookmarks tab (`x.com/i/history`) or likes page.

How to use:
1. Load extension in Chrome (developer mode → load unpacked)
2. Open `x.com/i/history` and select **Bookmarks** or **Likes**
3. Select Markdown, JSON, both, or Obsidian Markdown. Choose **Fetch All** or **Fetch New**. See [the skill instructions](SKILL.md) for incremental export rules.
4. Check the progress counts. Repeated observations include posts visible across scrolls. Skipped posts are previously saved IDs excluded from Fetch New. Unlinked posts are kept even when captions match.
5. Resume a checkpoint on the same account and feed after a stop or reload. X can reset the scroll position, so the extension may revisit earlier posts. Posts without stable IDs can repeat.
6. In **Local export history**, check that each file shows **complete**. To retry, select an export and a format, then click **Download selected export**.

Chrome 116 or later is required. The extension uses local storage with the unlimitedStorage permission for large histories and checkpoints. An offscreen document creates local Blob URLs for downloads. No post data is sent to a separate server. Clear local history in shared profiles when finished.

No Native Host or Python installer needed — uses `chrome.downloads` API.

## Development

- `fetch-tweet.js`: Pure Node.js, no dependencies. Edit to change output format.
- `extension/content.js`: DOM selectors depend on X's `data-testid` attributes. May need updates if X changes their UI.
- `extension/background.js`: Handles markdown generation and file download.

## Style Guidelines

- No external dependencies — use Node.js built-in modules only
- Output Markdown follows GitHub Flavored Markdown
- Skill definition follows Claude Code skill format

## Regression tests

Run `npm ci && npm test` in `skills/x-bookmarks/tests`. These tests use simulated X pages and Chrome APIs. For a live check, reload the extension and X tab, export a short list, and compare the first and last visible posts with the saved file.
