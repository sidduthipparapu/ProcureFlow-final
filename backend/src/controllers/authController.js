import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { validateAuth } from '../validators/authValidator.js';
import * as authService from '../services/authService.js';
const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: env.NODE_ENV === 'production', path: '/' };
function sendSession(res, session, status = 200, rememberMe = false) {
  const token = jwt.sign({ sv: session.sessionVersion || 0 }, env.JWT_SECRET, { subject: session.user.id, expiresIn: rememberMe ? '7d' : '8h', algorithm: 'HS256' });
  res.cookie('procureflow_session', token, { ...cookieOptions, ...(rememberMe ? { maxAge: 7 * 24 * 60 * 60 * 1000 } : {}) });
  const { sessionVersion, ...publicSession } = session;
  res.status(status).json(publicSession);
}
export async function register(req, res) { sendSession(res, await authService.register(validateAuth(req.body, true)), 201); }
export async function login(req, res) {
  const data = validateAuth(req.body);
  sendSession(res, await authService.login(data), 200, data.rememberMe === true);
}
export async function me(req, res) { const { sessionVersion, ...session } = await authService.session(req.user); res.json(session); }
export function logout(req, res) { res.clearCookie('procureflow_session', cookieOptions).json({ message: 'Signed out' }); }
