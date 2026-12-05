# NoBorder Shop

A free online shop you run yourself. It works on Cloudflare's free plan, needs no database and no monthly fee, and speaks 52 languages. Customers pay with Stripe, PayPal, bank transfer or QR, cash on delivery, or by sending their order in a chat app.

[Live demo](https://demo.nobordermarket.org) · [Guides](https://www.nobordermarket.org/docs/) · [Website](https://www.nobordermarket.org)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/devteam200ok/noborder-shop)

## What you get

- A fast, mobile-first storefront: home page, categories, product pages with photo galleries and options (size, colour), cart and checkout.
- 52 language packs for every button, form and message, including right-to-left languages. Visitors can switch language, and the admin translates your own product texts with one click.
- Payments with your own accounts. The money goes straight to you; NoBorder Shop takes nothing.
  - Stripe: cards, Apple Pay, Google Pay and local methods.
  - PayPal.
  - Bank transfer or QR payment (PromptPay, UPI, PIX, your bank's QR), with your details shown after the order.
  - Cash on delivery.
  - Order by message: the order is written into WhatsApp, LINE, Telegram, Messenger, email and other apps, so you can sell in any country.
- Wholesale, for selling larger quantities across borders: volume prices that can apply in the cart, minimum orders, samples, production time, a quote request form, and quotations with a page in the buyer's language, deposit and balance payments, production photos and printable proforma invoice, commercial invoice and packing list.
- Reputation that buyers can check: your Google Maps rating, your Facebook page, featured reviews with links to the originals, and a "write a review" link after each order.
- Order and quote request notifications to Telegram, Discord, Slack or any webhook.
- A web admin at `/admin` for products, photos, prices, shipping zones, payments, reviews, policies and languages. It saves to your GitHub repository, and the shop rebuilds itself.
- A message translator in the admin, so you can read and answer customers in their language.
- Search-friendly pages: one URL per language with hreflang, a sitemap, product structured data and share previews.

## How it works

Your shop is a folder of files: `shop/settings.json`, one JSON file per product in `shop/products/`, and photos in `shop/images/`. A small build script turns them into static pages in every language. Cloudflare serves those pages for free. A tiny Worker handles only the checkout (`/api/*`): it prices the order from your files, so nobody can change a price in the browser, then sends the buyer to Stripe or PayPal, or records the order and notifies you.

There is no database. Stripe and PayPal keep the payment records, and the order details reach you by notification or chat. When you save in the admin, it commits the changed files to your GitHub repository; Cloudflare sees the commit, rebuilds, and the shop is updated in about a minute. If a build ever fails, the previous version stays online.

## Start your shop

You need a free [GitHub](https://github.com/signup) account and a free [Cloudflare](https://dash.cloudflare.com/sign-up) account.

### Option 1: one click (Cloudflare Workers)

1. Press **Deploy to Cloudflare** above.
2. Sign in to Cloudflare, connect GitHub and choose a name. Cloudflare copies this project into your GitHub account and builds it.
3. Open the address Cloudflare gives you (`https://<name>.<you>.workers.dev`). You will see the sample shop.
4. Open `/admin`, create a GitHub token with the link shown there, and sign in. Change the shop name, add your products, turn off the demo banner and press **Publish**.

### Option 2: connect your own copy

1. Press **Use this template** on GitHub to copy this repository into your account (private is fine).
2. In Cloudflare, go to **Workers & Pages → Create**, import your repository from GitHub, and keep the build command `npm run build` and deploy command `npx wrangler deploy`.
3. Every push to your repository rebuilds the shop.

Classic Cloudflare Pages works too: build command `npm run build`, output directory `dist`; `functions/` serves the checkout, and a Workers AI binding named `AI` enables translation.

### Option 3: on your computer

```bash
git clone https://github.com/<you>/<your-shop>.git
cd <your-shop>
npm install
npm run dev        # http://localhost:8787, works offline
npm test           # checkout tests
npx wrangler deploy
```

Node.js 18 or newer. The build itself has no dependencies; `wrangler` is only used to run and deploy.

## Payments and notifications

Turn payment methods on or off in the admin (**Payments**). Keys are never stored in your files or in the admin: add them as secrets in Cloudflare (**your Worker → Settings → Variables and Secrets → Add → Secret**). All are optional.

| Secret | What it is for |
| --- | --- |
| `STRIPE_SECRET_KEY` | Stripe secret key, or a restricted key with **Checkout Sessions: Write** and **PaymentIntents: Write**. Test keys show a test-mode notice to buyers. |
| `STRIPE_WEBHOOK_SECRET` | Optional. If you add a Stripe webhook for `https://<your-shop>/api/stripe/webhook` (event `checkout.session.completed`), you are notified even if the buyer closes the page after paying. With this secret set, card payment notices come from the webhook only. |
| `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET` | A PayPal REST app from [developer.paypal.com](https://developer.paypal.com/dashboard/applications/live). Live or sandbox is detected automatically (`PAYPAL_ENV` can force it). |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Order and quote request notifications in Telegram. The admin helps you find the chat ID. |
| `NOTIFY_WEBHOOK_URL` | Order and quote request notifications to Discord, Slack, ntfy or any URL that accepts JSON. |

Stripe accounts are available to businesses in about 46 countries and PayPal in more than 200 markets. Bank transfer, cash on delivery and chat orders work everywhere.

## What it costs

| | Cost |
| --- | --- |
| NoBorder Shop | Free, MIT licence |
| Cloudflare Workers, free plan | Free. Static pages and images are free and unlimited; the checkout Worker has 100,000 requests a day. |
| Workers AI (admin translation) | Free daily allowance of 10,000 neurons, enough for many product translations a day |
| GitHub | Free (public or private repository) |
| Stripe, PayPal | Their usual fee per payment, taken by them |
| Your own domain | Optional, from any registrar |

## Your files

```
shop/
  settings.json        shop name, languages, currency, contacts, payments, shipping, reviews, policies, wholesale
  products/*.json      one file per product; the file name is the web address
  quotes/*.json        wholesale quotations made in the admin; the file name is the random part of the quote link
  images/              photos (the admin adds a small version "*.sm.webp" for product grids)
locales/*.json         52 language packs
src/                   build script, page templates, styles, browser code, checkout Worker
functions/api/         Cloudflare Pages entry for the same checkout code
tests/                 tests for prices and payments (npm test)
```

A product file looks like this. Texts can be a plain string or one value per language:

```json
{
  "name": { "en": "Ocean Glaze Mug", "th": "แก้วเคลือบสีฟ้าทะเล" },
  "price": 18,
  "category": "ceramics",
  "images": ["images/products/ocean-glaze-mug-1.webp"],
  "description": { "en": "A hand-thrown stoneware mug.\n\n- Dishwasher safe" },
  "options": [
    { "name": { "en": "Size" }, "values": [ { "name": { "en": "Small" }, "price": 0 }, { "name": { "en": "Large" }, "price": 4 } ] }
  ]
}
```

Full reference: [nobordermarket.org/docs/files](https://www.nobordermarket.org/docs/files/).

## Wholesale

Turn on **Wholesale** in **Admin → Shop details** to sell larger quantities, for example 20 hammocks from a workshop in Cambodia to a campsite in Korea.

- **Product pages** show volume prices, the minimum order, a sample price, production time, capacity and what can be customized. Volume prices can apply automatically in the cart: the quantity of a product counts across all its options.
- **Quote requests**: buyers fill in the form at `/quote/`. The minimum order counts a product across all its rows, like volume prices. You get the request as a notification with a link that opens a ready-made quote in the admin. If no notification channel is set up, the buyer sends the request to you by chat instead.
- **Quotes** are files in `shop/quotes/`, made in the admin. Each one has a page at `/q/<random id>/` in the buyer's language, with a link to yours: items, delivery terms, production progress with photos and tracking numbers, and what can be paid now (a deposit and the balance, or the full amount) by Stripe, PayPal or bank transfer. A part shows as paid only after you record it in the admin. Before a payment, the shop asks Stripe whether that part was already paid by card, so it is not offered twice.
- **Documents**: a printable proforma invoice, commercial invoice and packing list for each quote, with labels in both languages.
- **Ask in your language**: product and quote pages link to [NoBorder Talk](https://talk.nobordermarket.org), a free phrasebook for trade messages in 52 languages, already set to the buyer's and your language.
- **Privacy**: quote pages are not indexed and not linked from your shop, but in a public repository anyone can list `shop/quotes/` and the photos in `shop/images/quotes/`, and so open every quote. Quote links are private only when your repository is private: if you send quotes, make the repository private. A quote file keeps only the buyer's name, company and country, never an email address, phone number or street address.

A product's wholesale details:

```json
"wholesale": {
  "unit": "piece",
  "moq": 10,
  "tiers": [ { "min": 10, "price": 32 }, { "min": 50, "price": 27 } ],
  "cart": true,
  "sample": 45,
  "leadTime": [3, "week"],
  "capacity": [40, "week"],
  "custom": ["color", "logo"]
}
```

Guide: [nobordermarket.org/docs/wholesale](https://www.nobordermarket.org/docs/wholesale/).

## Languages

The shop and the admin are available in: English, Español, Português, Français, Deutsch, Italiano, Nederlands, Polski, Română, Čeština, Magyar, Ελληνικά, Svenska, Dansk, Suomi, Norsk bokmål, Русский, Українська, Български, Türkçe, العربية, עברית, فارسی, اردو, हिन्दी, বাংলা, தமிழ், తెలుగు, मराठी, नेपाली, සිංහල, Bahasa Indonesia, Bahasa Melayu, Filipino, ไทย, Tiếng Việt, ខ្មែរ, ລາວ, မြန်မာ, 简体中文, 繁體中文, 日本語, 한국어, Монгол, Қазақ тілі, Oʻzbekcha, ქართული, Kiswahili, አማርኛ, Hausa, Yorùbá, isiZulu.

The packs were drafted with AI help and checked for structure. If you speak one of these languages, corrections are very welcome: edit `locales/<code>.json` and run `npm run check`. To add a language, copy `locales/en.json` to `locales/<code>.json`, translate it and fill in `_meta`.

## Updating

Your data lives in `shop/`; everything else is the shop software. To update, copy the new release's files over your repository except `shop/`, or merge from this repository. The admin shows when a new version is out. Details: [nobordermarket.org/docs/update](https://www.nobordermarket.org/docs/update/).

## Security

- Prices are always recalculated on the server from your files, including volume prices and quote payments.
- Payment keys live only in Cloudflare secrets. Card details are entered on Stripe or PayPal, never on your shop.
- In Discord and Slack notices, what buyers typed cannot ping `@everyone` or hide a link behind other text.
- The admin uses your GitHub token from your own browser and sends it only to GitHub and to your shop's own API. Use a fine-grained token limited to your shop repository.
- Pages are served with a strict Content Security Policy and no third-party scripts. Google and Facebook embeds load only on the About page. If you turn on Cloudflare Web Analytics (cookie-free visit counts) for your domain, the policy allows it.

## Licence

MIT. See [LICENSE](LICENSE). Icons: Tabler Icons (MIT) and Simple Icons (CC0), see [THIRD_PARTY.md](THIRD_PARTY.md).

NoBorder Shop is part of [NoBorder Market](https://www.nobordermarket.org), open tools for selling across borders.
