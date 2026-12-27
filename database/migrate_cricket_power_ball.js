const db = require('../config/database');

async function migrate() {
  console.log('--- Migrating Cricket Power Ball Columns ---');
  try {
    const ballCols = await db.query('DESCRIBE cricket_balls');
    const colNames = ballCols.map((c) => c.Field);

    if (!colNames.includes('is_power_ball')) {
      await db.query('ALTER TABLE cricket_balls ADD COLUMN is_power_ball TINYINT(1) NOT NULL DEFAULT 0 AFTER extra_runs');
      console.log('✓ Added is_power_ball column to cricket_balls');
    } else {
      console.log('ℹ️ is_power_ball column already exists on cricket_balls');
    }

    if (!colNames.includes('bonus_runs')) {
      await db.query('ALTER TABLE cricket_balls ADD COLUMN bonus_runs INT NOT NULL DEFAULT 0 AFTER is_power_ball');
      console.log('✓ Added bonus_runs column to cricket_balls');
    } else {
      console.log('ℹ️ bonus_runs column already exists on cricket_balls');
    }

    if (!colNames.includes('penalty_runs')) {
      await db.query('ALTER TABLE cricket_balls ADD COLUMN penalty_runs INT NOT NULL DEFAULT 0 AFTER bonus_runs');
      console.log('✓ Added penalty_runs column to cricket_balls');
    } else {
      console.log('ℹ️ penalty_runs column already exists on cricket_balls');
    }

    console.log('✅ Cricket Power Ball migration completed cleanly.');
    process.exit(0);
  } catch (err) {
    console.error('❌ Migration failed:', err.message);
    process.exit(1);
  }
}

migrate();

