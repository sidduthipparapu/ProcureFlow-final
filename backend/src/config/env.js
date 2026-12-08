import 'dotenv/config';
const {
  MONGODB_URI,
  JWT_SECRET,
  NODE_ENV = 'development',
  APP_ORIGIN = 'http://localhost:5174',
  HOST = '0.0.0.0',
} = process.env;
const PORT = Number(process.env.PORT || 5000);
if (!MONGODB_URI || !JWT_SECRET || JWT_SECRET.length < 32 || JWT_SECRET === 'REPLACE_WITH_RANDOM_SECRET') {
  throw new Error('Set MONGODB_URI and a random JWT_SECRET (at least 32 characters) in backend/.env');
}
const ALLOWED_ORIGINS = APP_ORIGIN.split(',').map(s => s.trim()).filter(Boolean);
export const env = { PORT, HOST, MONGODB_URI, JWT_SECRET, NODE_ENV, APP_ORIGIN: ALLOWED_ORIGINS[0] || APP_ORIGIN, ALLOWED_ORIGINS };
