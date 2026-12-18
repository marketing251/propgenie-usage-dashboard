// Manage dashboard sign-in users (stored hashed in the git-ignored config/users.local.json).
//   npm run users -- add <username> [password]   add or reset a user; prints a generated password if none given
//   npm run users -- remove <username>
//   npm run users -- list
//   npm run users -- env                         prints DASHBOARD_USERS JSON to paste into Vercel
// After any change, copy the `env` output into the DASHBOARD_USERS variable on Vercel and redeploy.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { hashPassword, USERS_FILE } from '../lib/auth.js';

const [cmd, name, given] = process.argv.slice(2);
const users = existsSync(USERS_FILE) ? JSON.parse(readFileSync(USERS_FILE, 'utf8')) : {};
const save = () => { mkdirSync(dirname(USERS_FILE), { recursive: true }); writeFileSync(USERS_FILE, JSON.stringify(users, null, 2) + '\n'); };
const user = String(name || '').trim().toLowerCase();

if (cmd === 'add') {
  if (!/^[a-z0-9._@-]{2,64}$/.test(user)) throw new Error('Username: 2-64 chars of a-z, 0-9, . _ @ -');
  if (given && given.length < 12) throw new Error('Password must be at least 12 characters.');
  // 18 random bytes → 24 URL-safe characters (~144 bits).
  const password = given || randomBytes(18).toString('base64url');
  const existed = !!users[user];
  users[user] = hashPassword(password);
  save();
  console.log(`${existed ? 'Reset' : 'Added'} ${user}${given ? '' : `\npassword: ${password}`}`);
} else if (cmd === 'remove') {
  if (!users[user]) throw new Error(`No user ${user}`);
  delete users[user]; save();
  console.log(`Removed ${user}`);
} else if (cmd === 'list') {
  console.log(Object.keys(users).join('\n') || '(no users)');
} else if (cmd === 'env') {
  console.log(JSON.stringify(users));
} else {
  console.log('Usage: npm run users -- add <username> [password] | remove <username> | list | env');
}
