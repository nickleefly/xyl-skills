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
3. Click extension icon → "Fetch from this page"
4. Save the Markdown file and check the count, missing links and stop reason. Increase the round limit if the export stopped early.
5. To save JSON, use **Download JSON** before the background worker loses its in-memory copy.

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
