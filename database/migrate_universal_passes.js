const db = require('../config/database');

async function migrate() {
  console.log('--- Migrating Universal Barcode & Automatic Renewal Pass Tables ---');

  try {
    // 1. Participant Universal Barcodes (1 barcode per participant per tournament)
    await db.query(`
      CREATE TABLE IF NOT EXISTS tournament_participant_barcodes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        uuid VARCHAR(36) NOT NULL UNIQUE,
        tournament_id INT NOT NULL,
        user_id INT NULL,
        holder_name VARCHAR(150) NOT NULL,
        holder_phone VARCHAR(30) NULL,
        holder_email VARCHAR(191) NULL,
        team_name VARCHAR(150) NULL,
        universal_code VARCHAR(32) NOT NULL UNIQUE,
        hmac_sig VARCHAR(64) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_tpb_tournament (tournament_id),
        INDEX idx_tpb_user (tournament_id, user_id),
        INDEX idx_tpb_phone (tournament_id, holder_phone),
        FOREIGN KEY (tournament_id) REFERENCES tournaments(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('✓ Verified tournament_participant_barcodes table');

    // 2. Drop UNIQUE constraint on tournament_passes.pass_code so multiple passes share 1 universal code
    const passIdx = await db.query('SHOW INDEX FROM tournament_passes WHERE Column_name = ?', ['pass_code']);
    const uniquePassCodeIdx = passIdx.find((i) => i.Non_unique === 0 && i.Key_name !== 'PRIMARY');
    if (uniquePassCodeIdx) {
      await db.query(`ALTER TABLE tournament_passes DROP INDEX \`${uniquePassCodeIdx.Key_name}\``);
      console.log(`✓ Dropped unique index ${uniquePassCodeIdx.Key_name} on tournament_passes.pass_code`);
    }
    const nonUniqueIdx = passIdx.find((i) => i.Key_name === 'idx_tp_pass_code');
    if (!nonUniqueIdx) {
      await db.query('ALTER TABLE tournament_passes ADD INDEX idx_tp_pass_code (pass_code)');
    }

    // Add participant_barcode_id to tournament_passes if missing
    const tpCols = await db.query('DESCRIBE tournament_passes');
    const tpColNames = tpCols.map((c) => c.Field);
    if (!tpColNames.includes('participant_barcode_id')) {
      await db.query('ALTER TABLE tournament_passes ADD COLUMN participant_barcode_id INT NULL AFTER tournament_id, ADD INDEX idx_tp_pb (participant_barcode_id)');
      console.log('✓ Added participant_barcode_id to tournament_passes');
    }

    // 3. Renewal fields on tournament_pass_templates
    const tplCols = await db.query('DESCRIBE tournament_pass_templates');
    const tplColNames = tplCols.map((c) => c.Field);
    if (!tplColNames.includes('renewal_mode')) {
      await db.query(`ALTER TABLE tournament_pass_templates ADD COLUMN renewal_mode ENUM('NONE', 'DAILY', 'CUSTOM_INTERVAL') NOT NULL DEFAULT 'DAILY' AFTER layout_config`);
      console.log('✓ Added renewal_mode to tournament_pass_templates');
    }
    if (!tplColNames.includes('renewal_interval_hours')) {
      await db.query('ALTER TABLE tournament_pass_templates ADD COLUMN renewal_interval_hours INT NOT NULL DEFAULT 24 AFTER renewal_mode');
      console.log('✓ Added renewal_interval_hours to tournament_pass_templates');
    }
    if (!tplColNames.includes('renewal_time')) {
      await db.query(`ALTER TABLE tournament_pass_templates ADD COLUMN renewal_time TIME NOT NULL DEFAULT '00:00:00' AFTER renewal_interval_hours`);
      console.log('✓ Added renewal_time to tournament_pass_templates');
    }
    if (!tplColNames.includes('timezone')) {
      await db.query(`ALTER TABLE tournament_pass_templates ADD COLUMN timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata' AFTER renewal_time`);
      console.log('✓ Added timezone to tournament_pass_templates');
    }

    // 4. Per-cycle pass redemptions (atomic unique constraint per pass + cycle)
    await db.query(`
      CREATE TABLE IF NOT EXISTS tournament_pass_redemptions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        pass_id INT NOT NULL,
        template_id INT NOT NULL,
        tournament_id INT NOT NULL,
        universal_code VARCHAR(32) NOT NULL,
        cycle_key VARCHAR(64) NOT NULL,
        redeemed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        redeemed_by INT NULL,
        scanner_name VARCHAR(150) NULL,
        scan_source VARCHAR(40) NOT NULL DEFAULT 'camera',
        ip_address VARCHAR(64) NULL,
        UNIQUE KEY uq_tpr_pass_cycle (pass_id, cycle_key),
        INDEX idx_tpr_tournament_code (tournament_id, universal_code),
        INDEX idx_tpr_cycle (pass_id, cycle_key),
        FOREIGN KEY (pass_id) REFERENCES tournament_passes(id) ON DELETE CASCADE,
        FOREIGN KEY (template_id) REFERENCES tournament_pass_templates(id) ON DELETE CASCADE,
        FOREIGN KEY (tournament_id) REFERENCES tournaments(id) ON DELETE CASCADE,
        FOREIGN KEY (redeemed_by) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('✓ Verified tournament_pass_redemptions table');

    // 5. Renewal Policy table (Global Super Admin + Per-Tournament settings)
    await db.query(`
      CREATE TABLE IF NOT EXISTS tournament_pass_policies (
        id INT AUTO_INCREMENT PRIMARY KEY,
        scope ENUM('GLOBAL', 'TOURNAMENT') NOT NULL DEFAULT 'TOURNAMENT',
        tournament_id INT NULL UNIQUE,
        allow_creator_renewal_config TINYINT(1) NOT NULL DEFAULT 1,
        allow_daily TINYINT(1) NOT NULL DEFAULT 1,
        allow_custom_interval TINYINT(1) NOT NULL DEFAULT 1,
        allow_no_renewal TINYINT(1) NOT NULL DEFAULT 1,
        min_interval_hours INT NOT NULL DEFAULT 1,
        default_renewal_mode ENUM('NONE', 'DAILY', 'CUSTOM_INTERVAL') NOT NULL DEFAULT 'DAILY',
        default_renewal_time TIME NOT NULL DEFAULT '00:00:00',
        default_timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
        updated_by INT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (tournament_id) REFERENCES tournaments(id) ON DELETE CASCADE,
        FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    // Seed GLOBAL default policy if not present
    const globalRows = await db.query("SELECT id FROM tournament_pass_policies WHERE scope = 'GLOBAL' LIMIT 1");
    if (globalRows.length === 0) {
      await db.query(
        `INSERT INTO tournament_pass_policies (scope, tournament_id, allow_creator_renewal_config, allow_daily, allow_custom_interval, allow_no_renewal, min_interval_hours, default_renewal_mode, default_renewal_time, default_timezone)
         VALUES ('GLOBAL', NULL, 1, 1, 1, 1, 1, 'DAILY', '00:00:00', 'Asia/Kolkata')`
      );
      console.log('✓ Seeded GLOBAL pass renewal policy');
    }

    // Backfill existing passes into tournament_participant_barcodes if any exist
    const existingPasses = await db.query('SELECT * FROM tournament_passes WHERE participant_barcode_id IS NULL ORDER BY id ASC');
    for (const p of existingPasses) {
      const tail10 = String(p.holder_phone || '').replace(/\D/g, '').slice(-10);
      let existingPb = [];
      if (p.user_id) {
        existingPb = await db.query(
          'SELECT * FROM tournament_participant_barcodes WHERE tournament_id = ? AND user_id = ? LIMIT 1',
          [p.tournament_id, p.user_id]
        );
      }
      if (existingPb.length === 0 && tail10) {
        existingPb = await db.query(
          'SELECT * FROM tournament_participant_barcodes WHERE tournament_id = ? AND RIGHT(REPLACE(REPLACE(holder_phone, "+", ""), " ", ""), 10) = ? LIMIT 1',
          [p.tournament_id, tail10]
        );
      }
      let pbId;
      let uCode;
      if (existingPb.length > 0) {
        pbId = existingPb[0].id;
        uCode = existingPb[0].universal_code;
      } else {
        const crypto = require('crypto');
        const ins = await db.query(
          `INSERT INTO tournament_participant_barcodes (uuid, tournament_id, user_id, holder_name, holder_phone, holder_email, team_name, universal_code, hmac_sig)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [crypto.randomUUID(), p.tournament_id, p.user_id, p.holder_name, p.holder_phone, p.holder_email, p.team_name, p.pass_code, p.hmac_sig]
        );
        pbId = ins.insertId;
        uCode = p.pass_code;
      }
      await db.query('UPDATE tournament_passes SET participant_barcode_id = ?, pass_code = ? WHERE id = ?', [pbId, uCode, p.id]);
    }
    if (existingPasses.length > 0) {
      console.log(`✓ Backfilled ${existingPasses.length} existing pass(es) to universal participant barcodes`);
    }

    console.log('🎉 Universal Barcode & Renewal migration completed cleanly.');
    process.exit(0);
  } catch (err) {
    console.error('❌ Migration failed:', err);
    process.exit(1);
  }
}

migrate();

