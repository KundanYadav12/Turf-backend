const db = require('../config/database');

async function migrate() {
  try {
    console.log('--- Migrating Tournament Highlight Visibility Toggles ---');
    const cols = await db.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tournaments'
         AND COLUMN_NAME IN ('show_highest_scorer', 'show_highest_jodi')`
    );
    const existing = new Set(cols.map((c) => c.COLUMN_NAME));
    if (!existing.has('show_highest_scorer')) {
      await db.query('ALTER TABLE tournaments ADD COLUMN show_highest_scorer TINYINT(1) NOT NULL DEFAULT 1');
      console.log('✓ Added show_highest_scorer column to tournaments');
    }
    if (!existing.has('show_highest_jodi')) {
      await db.query('ALTER TABLE tournaments ADD COLUMN show_highest_jodi TINYINT(1) NOT NULL DEFAULT 1');
      console.log('✓ Added show_highest_jodi column to tournaments');
    }
    console.log('🎉 Highlight Visibility migration complete!');
  } catch (err) {
    console.error('Migration failed:', err.message);
    process.exit(1);
  }
}

if (require.main === module) {
  migrate().then(() => process.exit(0));
}

module.exports = { migrate };

