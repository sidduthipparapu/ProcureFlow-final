import { env } from '../config/env.js';
import { HttpError } from '../utils/HttpError.js';
export function checkOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  // Same-origin / configured frontend origin requests only; CLI clients without Origin may use JSON.
  const requestOrigin = req.get('origin');
  const allowedOrigins = env.ALLOWED_ORIGINS || [env.APP_ORIGIN];
  if (requestOrigin && !allowedOrigins.includes(requestOrigin)) return next(new HttpError(403, 'Origin not allowed'));
  if (!req.is('application/json')) return next(new HttpError(415, 'Use application/json'));
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return next(new HttpError(400, 'Send a JSON object'));
  next();
}
