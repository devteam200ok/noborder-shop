// The shop admin is a single page app (src/assets/admin.js). It talks to
// GitHub with the owner's own token and saves the shop files there; the
// shop rebuilds itself after each save. This file only renders the shell.

import { html, attrs, json } from '../lib/html.js';

export function admin(ctx, meta) {
  return html`<!doctype html>
<html lang="en" dir="ltr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>Admin — ${ctx.s.name}</title>
<meta name="theme-color" content="#111827">
<link rel="icon" href="${ctx.favicon}">
<link rel="stylesheet" href="${ctx.asset('admin.css')}">
</head>
<body>
<div id="app" class="boot" ${attrs({ 'aria-busy': 'true' })}>
  <p class="boot-msg">Loading…</p>
  <noscript><p class="boot-msg">The admin needs JavaScript.</p></noscript>
</div>
<script type="application/json" id="nb-admin">${json(meta)}</script>
<script src="${ctx.asset('admin.js')}" defer></script>
</body>
</html>`;
}
