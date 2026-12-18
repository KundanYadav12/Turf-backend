const bcrypt = require('bcryptjs');
const {
  db,
  promptText,
  promptPassword,
  validateEmail,
  validatePassword,
  recordAudit,
  cleanupAndExit
} = require('./cliUtils');

async function main() {
  console.log('\n================================================================');
  console.log('🛡️   TURF PLATFORM: CREATE SUPERADMIN ACCOUNT (CLI UTILITY)');
  console.log('================================================================');
  console.log('Creates a new Superadmin (ADMIN) account with zero hardcoded credentials.\n');

  try {
    const rawName = await promptText('👤 Enter Full Name: ');
    const fullName = String(rawName || '').trim();
    if (!fullName || fullName.length < 2) {
      console.error('\n❌ Error: Full Name must be at least 2 characters.');
      return await cleanupAndExit(1);
    }

    const rawEmail = await promptText('📧 Enter Email Address: ');
    const emailValidation = validateEmail(rawEmail);
    if (!emailValidation.valid) {
      console.error(`\n❌ Error: ${emailValidation.message}`);
      return await cleanupAndExit(1);
    }
    const email = emailValidation.email;

    const existing = await db.query('SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1', [email]);
    if (existing && existing.length > 0) {
      console.error(`\n❌ Error: An account with email "${email}" already exists in the system.`);
      return await cleanupAndExit(1);
    }

    const rawUsername = await promptText('🏷️  Enter Username (optional): ');
    const username =
      String(rawUsername || '').trim() ||
      `superadmin_${Date.now().toString().slice(-5)}`;

    const rawPhone = await promptText('📱 Enter Phone Number (optional): ');
    const phone = String(rawPhone || '').trim() || null;

    const password = await promptPassword('🔑 Enter Password: ');
    const pwValidation = validatePassword(password);
    if (!pwValidation.valid) {
      console.error(`\n❌ Error: ${pwValidation.message}`);
      return await cleanupAndExit(1);
    }

    const confirmPassword = await promptPassword('🔑 Confirm Password: ');
    if (password !== confirmPassword) {
      console.error('\n❌ Error: Passwords do not match.');
      return await cleanupAndExit(1);
    }

    const hash = await bcrypt.hash(password, 10);

    let roles = await db.query("SELECT id FROM roles WHERE name = 'ADMIN' LIMIT 1");
    let roleId = roles?.[0]?.id;
    if (!roleId) {
      const r = await db.query("INSERT INTO roles (name) VALUES ('ADMIN')");
      roleId = r.insertId;
    }

    const userRes = await db.query(
      `INSERT INTO users (full_name, username, email, phone, password_hash, status, deletion_status)
       VALUES (?, ?, ?, ?, ?, 'ACTIVE', 'ACTIVE')`,
      [fullName, username, email, phone, hash]
    );
    const userId = userRes.insertId;

    await db.query('INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)', [userId, roleId]);
    await recordAudit('CLI_CREATE_SUPERADMIN', userId, { email, username });

    console.log('\n✅ SUCCESS: SUPERADMIN ACCOUNT CREATED SUCCESSFULLY');
    console.log(`   User ID:  ${userId}`);
    console.log(`   Email:    ${email}`);
    console.log('   Role:     ADMIN\n');
    return await cleanupAndExit(0);
  } catch (err) {
    console.error('\n❌ Error creating superadmin:', err.message);
    return await cleanupAndExit(1);
  }
}

main();

