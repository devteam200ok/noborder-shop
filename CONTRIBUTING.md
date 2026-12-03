# Contributing

Thank you for helping. NoBorder Shop stays small on purpose: a shop owner who cannot code should be able to run it, and a developer should be able to read all of it in an afternoon.

## Ground rules

- No runtime dependencies. The build (`src/build.mjs`) uses only Node.js built-ins, and the browser code is plain JavaScript without frameworks.
- No database and nothing that costs money on Cloudflare's free plan (no D1, R2 or KV). Shop data lives in `shop/` as files.
- Prices are always calculated on the server (`src/shared/order.js`, used by both the browser and the Worker).
- No third-party scripts on shop pages. Keep the Content Security Policy in `src/build.mjs` strict.
- Every visible text goes through the language packs in `locales/`. When you add a key to `locales/en.json`, the other packs fall back to English until they are translated.

## Working on the code

```bash
npm install
npm run dev       # build + local server at http://localhost:8787 (no Cloudflare login needed)
npm test          # prices, Stripe, PayPal, notifications (fakes, no real keys)
npm run check     # shop data and all language packs
```

- `src/build.mjs` — the static site generator. Page templates are in `src/pages/`, styles and browser scripts in `src/assets/`.
- `src/worker/api.js` — the checkout API, shared by Workers (`src/worker/index.js`) and Pages (`functions/api/[[path]].js`).
- `src/assets/admin.js` — the admin, a single page that edits `shop/` through the GitHub API.

Test changes to pages on a phone-sized window and in Safari (WebKit) as well as Chrome.

## Translations

Native speakers are the best reviewers. Edit `locales/<code>.json`, keep every `{placeholder}` and brand name as it is, and run `npm run check`. To add a language, copy `locales/en.json` to `locales/<code>.json` and fill in `_meta`.

## Pull requests

Keep them focused, describe what changes for shop owners and buyers, and include tests for anything that touches prices or payments.
