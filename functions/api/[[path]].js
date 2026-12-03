// Cloudflare Pages entry: the same API as the Worker. dist/_routes.json sends
// only /api/* here, so every other request is a free static file.
import { handleApi } from '../../src/worker/api.js';

export const onRequest = (context) => handleApi(context.request, context.env, context);
