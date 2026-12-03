// Cloudflare Workers entry. Static files in dist/ are served by Cloudflare
// directly; only /api/* reaches this code (see "run_worker_first" in wrangler.jsonc).
import { handleApi } from './api.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(request, env, ctx);
    return env.ASSETS.fetch(request);
  },
};
