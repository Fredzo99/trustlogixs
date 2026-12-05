// Usage: npm run reset-password            (the main account, ADMIN_EMAIL)
//        npm run reset-password -- someone@example.com
// Gives that one account a new password and writes it to data/first-admin.txt. Other accounts are not touched.
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './lib/config.js';
import { get, run } from './lib/db.js';
import { ensureAdmin, hashPassword } from './lib/auth.js';

const email = (process.argv[2] || config.adminEmail).toLowerCase();
const user = get('SELECT id, email FROM admins WHERE lower(email) = ?', email);

if (user) {
  const password = randomBytes(12).toString('base64url');
  run('UPDATE admins SET password_hash = ?, active = 1 WHERE id = ?', hashPassword(password), user.id);
  run('DELETE FROM sessions WHERE admin_id = ?', user.id);
  const file = join(config.dataDir, 'first-admin.txt');
  writeFileSync(file, `Admin login\nEmail: ${user.email}\nPassword: ${password}\n\nChange it under My account, then delete this file.\n`, { mode: 0o600 });
  console.log(`New password for ${user.email} saved in ${file}`);
} else {
  // Only creates an account when no active Super Administrator exists at all.
  console.log(ensureAdmin() || `No account uses ${email}. Nothing was changed.`);
}
