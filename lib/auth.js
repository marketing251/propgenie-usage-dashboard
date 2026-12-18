// Built-in sign-in: a short list of named users, each with their own password.
// Users come from DASHBOARD_USERS (JSON {"username": "scrypt$<salt>$<hash>"}) or, locally, the
// git-ignored config/users.local.json. Sessions are HMAC-signed cookies keyed by SESSION_SECRET.
// Removing a user, changing their password or rotating SESSION_SECRET ends their sessions at once.
import { scryptSync, randomBytes, createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const COOKIE = 'pgu_session';
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 7);
export const USERS_FILE = join(dirname(fileURLToPath(import.meta.url)), '..', 'config', 'users.local.json');

function loadUsers() {
  const raw = process.env.DASHBOARD_USERS || (existsSync(USERS_FILE) ? readFileSync(USERS_FILE, 'utf8') : '');
  if (!raw.trim()) return {};
  try {
    return Object.fromEntries(Object.entries(JSON.parse(raw)).map(([u, h]) => [u.trim().toLowerCase(), String(h)]));
  } catch { console.error('DASHBOARD_USERS is not valid JSON — sign-in disabled'); return {}; }
}
const USERS = loadUsers();
const SECRET = process.env.SESSION_SECRET || '';
export const authConfigured = () => Object.keys(USERS).length > 0 && SECRET.length >= 32;
export const userCount = () => Object.keys(USERS).length;

export function hashPassword(password) {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64url')}$${scryptSync(password, salt, 32).toString('base64url')}`;
}
function checkPassword(password, stored) {
  const [kind, salt, hash] = String(stored).split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64url');
  const got = scryptSync(password, Buffer.from(salt, 'base64url'), want.length);
  return timingSafeEqual(got, want);
}

const sign = (s) => createHmac('sha256', SECRET).update(s).digest('base64url');
// Ties a session to the user's current password hash, so a password change logs them out.
const fingerprint = (user) => sign('pw:' + USERS[user]).slice(0, 12);

function readCookie(req) {
  return (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`))?.[1];
}
export function sessionUser(req) {
  if (!authConfigured()) return null;
  const token = readCookie(req);
  if (!token) return null;
  const [body, mac] = token.split('.');
  if (!body || !mac) return null;
  const a = Buffer.from(mac), b = Buffer.from(sign(body));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const { u, exp, fp } = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (!USERS[u] || Date.now() > exp || fp !== fingerprint(u)) return null;
    return u;
  } catch { return null; }
}

const secure = (req) => !!process.env.VERCEL || req.headers['x-forwarded-proto'] === 'https';
const cookieAttrs = (req, maxAge) => `Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure(req) ? '; Secure' : ''}`;

// Best-effort brute-force brake (per server instance): 5 failed tries per IP+user in 15 minutes.
const fails = new Map();
const WINDOW = 15 * 60e3, MAX_FAILS = 5;
const err = (status, message) => Object.assign(new Error(message), { status });

export function login(req, res, { username, password }) {
  if (!authConfigured()) throw err(503, 'Sign-in is not configured.');
  const user = String(username || '').trim().toLowerCase();
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
  const key = `${ip}|${user}`;
  const now = Date.now();
  const recent = (fails.get(key) || []).filter((t) => now - t < WINDOW);
  if (recent.length >= MAX_FAILS) throw err(429, 'Too many attempts. Try again in 15 minutes.');
  // Always run scrypt so unknown usernames take as long as wrong passwords.
  const ok = checkPassword(String(password || ''), USERS[user] || 'scrypt$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA') && !!USERS[user];
  if (!ok) { fails.set(key, [...recent, now]); throw err(401, 'Wrong username or password.'); }
  fails.delete(key);
  const body = Buffer.from(JSON.stringify({ u: user, exp: now + SESSION_DAYS * 864e5, fp: fingerprint(user) })).toString('base64url');
  res.setHeader('set-cookie', `${COOKIE}=${body}.${sign(body)}; ${cookieAttrs(req, SESSION_DAYS * 86400)}`);
  return { user };
}

export function logout(req, res) {
  res.setHeader('set-cookie', `${COOKIE}=; ${cookieAttrs(req, 0)}`);
  return { ok: true };
}
