const db = require('../config/database');

async function migrate() {
  console.log('--- Migrating EventPass-Style Tournament Pass Management Tables ---');

  try {
    // 1. Pass Templates (Meal-based & General Entry)
    await db.query(`
      CREATE TABLE IF NOT EXISTS tournament_pass_templates (
        id INT AUTO_INCREMENT PRIMARY KEY,
        uuid VARCHAR(36) NOT NULL UNIQUE,
        tournament_id INT NOT NULL,
        created_by INT NOT NULL,
        name VARCHAR(150) NOT NULL,
        pass_type ENUM('MEAL', 'GENERAL_ENTRY') NOT NULL DEFAULT 'GENERAL_ENTRY',
        meal_category VARCHAR(50) NULL,
        description TEXT NULL,
        valid_from DATE NOT NULL,
        valid_until DATE NOT NULL,
        slot_start_time TIME NULL,
        slot_end_time TIME NULL,
        background_image MEDIUMTEXT NULL,
        accent_color VARCHAR(20) NOT NULL DEFAULT '#059669',
        text_color VARCHAR(20) NOT NULL DEFAULT '#ffffff',
        auto_assign_participants TINYINT(1) NOT NULL DEFAULT 1,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_tpt_tournament (tournament_id),
        INDEX idx_tpt_active (tournament_id, is_active),
        FOREIGN KEY (tournament_id) REFERENCES tournaments(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('✓ Verified tournament_pass_templates table');

    // 2. Individual Issued Passes
    await db.query(`
      CREATE TABLE IF NOT EXISTS tournament_passes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        uuid VARCHAR(36) NOT NULL UNIQUE,
        template_id INT NOT NULL,
        tournament_id INT NOT NULL,
        pass_code VARCHAR(32) NOT NULL UNIQUE,
        share_token VARCHAR(64) NOT NULL UNIQUE,
        hmac_sig VARCHAR(64) NOT NULL,
        user_id INT NULL,
        holder_name VARCHAR(150) NOT NULL,
        holder_phone VARCHAR(30) NULL,
        holder_email VARCHAR(191) NULL,
        team_name VARCHAR(150) NULL,
        status ENUM('VALID', 'USED', 'EXPIRED', 'DEACTIVATED') NOT NULL DEFAULT 'VALID',
        valid_from DATE NOT NULL,
        valid_until DATE NOT NULL,
        slot_start_time TIME NULL,
        slot_end_time TIME NULL,
        scanned_at DATETIME NULL,
        scanned_by INT NULL,
        scan_count INT NOT NULL DEFAULT 0,
        assigned_via ENUM('AUTO', 'PHONE_SHARE', 'MANUAL') NOT NULL DEFAULT 'AUTO',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_tp_pass_code (pass_code),
        INDEX idx_tp_share_token (share_token),
        INDEX idx_tp_tournament_status (tournament_id, status),
        INDEX idx_tp_user (user_id),
        INDEX idx_tp_phone (holder_phone),
        INDEX idx_tp_template (template_id),
        FOREIGN KEY (template_id) REFERENCES tournament_pass_templates(id) ON DELETE CASCADE,
        FOREIGN KEY (tournament_id) REFERENCES tournaments(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
        FOREIGN KEY (scanned_by) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('✓ Verified tournament_passes table');

    // 3. Scan History & Audit Log
    await db.query(`
      CREATE TABLE IF NOT EXISTS tournament_pass_scans (
        id INT AUTO_INCREMENT PRIMARY KEY,
        pass_id INT NULL,
        tournament_id INT NOT NULL,
        pass_code VARCHAR(32) NOT NULL,
        scanner_user_id INT NULL,
        scanner_name VARCHAR(150) NULL,
        scanner_role VARCHAR(50) NULL,
        scan_result ENUM('VALID', 'USED', 'EXPIRED', 'INVALID', 'OUTSIDE_TIME_SLOT', 'DEACTIVATED', 'UNAUTHORIZED') NOT NULL,
        reason VARCHAR(255) NULL,
        scan_source VARCHAR(40) NOT NULL DEFAULT 'camera',
        ip_address VARCHAR(64) NULL,
        scanned_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_tps_tournament_time (tournament_id, scanned_at),
        INDEX idx_tps_pass (pass_id),
        INDEX idx_tps_code (pass_code),
        FOREIGN KEY (pass_id) REFERENCES tournament_passes(id) ON DELETE SET NULL,
        FOREIGN KEY (tournament_id) REFERENCES tournaments(id) ON DELETE CASCADE,
        FOREIGN KEY (scanner_user_id) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('✓ Verified tournament_pass_scans table');

    // 4. Authorized Gate Scanners (assigned by tournament creator)
    await db.query(`
      CREATE TABLE IF NOT EXISTS tournament_pass_scanners (
        id INT AUTO_INCREMENT PRIMARY KEY,
        tournament_id INT NOT NULL,
        user_id INT NOT NULL,
        added_by INT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_tps_tournament_user (tournament_id, user_id),
        FOREIGN KEY (tournament_id) REFERENCES tournaments(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (added_by) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('✓ Verified tournament_pass_scanners table');

    console.log('🎉 Tournament Pass Management migration completed cleanly.');
    process.exit(0);
  } catch (err) {
    console.error('❌ Migration failed:', err.message);
    process.exit(1);
  }
}

migrate();

