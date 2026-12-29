// Makes the ADMIN_PASSWORD_HASH value for Vercel from a password you type.
// Run in this folder:   node scripts/admin-password.js
// Then copy the printed line (starting with "scrypt:") into Vercel → Settings →
// Environment Variables → ADMIN_PASSWORD_HASH. The password itself is never saved.

const crypto = require('node:crypto');
const readline = require('node:readline');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.question('New admin password (at least 10 characters): ', (password) => {
  rl.close();
  if (password.length < 10) {
    console.error('\nToo short. Use at least 10 characters, for example three words and a number.');
    process.exit(1);
  }
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32);
  console.log('\nADMIN_PASSWORD_HASH =\n\nscrypt:' + salt.toString('base64') + ':' + hash.toString('base64') + '\n');
  console.log('Clear this terminal after copying (the password you typed is visible above).');
});
