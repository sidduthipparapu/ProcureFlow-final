import { redactCostFieldsForRole } from '../utils/retailInventoryRules.js';

export function errorMiddleware(err, req, res, next) {
  if (res.headersSent) return next(err);
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status >= 500) console.error(err);
  const payload = { message: status >= 500 ? 'Internal server error' : err.message };
  if (status < 500 && err.code) payload.code = err.code;
  if (status < 500 && err.details !== undefined) {
    payload.details = redactCostFieldsForRole(err.details, req.user?.role);
  }
  res.status(status).json(payload);
}
