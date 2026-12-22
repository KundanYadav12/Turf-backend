const db = require('../config/database');

async function getValidTableNames() {
  const info = db.getConnectionInfo();
  if (info.engine === 'SQLite') {
    const rows = await db.query(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    );
    return (rows || []).map((r) => r.name);
  }
  const rows = await db.query('SHOW TABLES');
  return (rows || []).map((r) => Object.values(r)[0]).sort();
}

async function getTableColumns(tableName) {
  const info = db.getConnectionInfo();
  if (info.engine === 'SQLite') {
    const rows = await db.query(`PRAGMA table_info(\`${tableName}\`)`);
    return (rows || []).map((r) => ({
      name: r.name,
      type: r.type || 'TEXT',
      nullable: r.notnull === 0,
      isPrimary: r.pk > 0,
      autoIncrement: r.pk > 0 && String(r.type || '').toUpperCase().includes('INT'),
      defaultVal: r.dflt_value
    }));
  }
  const rows = await db.query(`DESCRIBE \`${tableName}\``);
  return (rows || []).map((r) => ({
    name: r.Field,
    type: r.Type,
    nullable: r.Null === 'YES',
    isPrimary: r.Key === 'PRI',
    autoIncrement: String(r.Extra || '').includes('auto_increment'),
    defaultVal: r.Default
  }));
}

function assertValidTable(tableName, validTables) {
  if (!tableName || !validTables.includes(tableName)) {
    const err = new Error(`Table '${tableName}' not found.`);
    err.statusCode = 404;
    throw err;
  }
}

async function getDatabaseInfo(req, res, next) {
  try {
    const info = db.getConnectionInfo();
    const tables = await getValidTableNames();
    res.json({
      success: true,
      data: {
        ...info,
        tableCount: tables.length
      }
    });
  } catch (err) {
    next(err);
  }
}

async function listTables(req, res, next) {
  try {
    const info = db.getConnectionInfo();
    const tableNames = await getValidTableNames();
    const tables = await Promise.all(
      tableNames.map(async (name) => {
        try {
          const countRows = await db.query(`SELECT COUNT(*) as cnt FROM \`${name}\``);
          return {
            name,
            rowCount: Number(countRows?.[0]?.cnt || 0)
          };
        } catch (e) {
          return { name, rowCount: 0 };
        }
      })
    );
    res.json({
      success: true,
      data: {
        connection: info,
        tables
      }
    });
  } catch (err) {
    next(err);
  }
}

async function getTableRows(req, res, next) {
  try {
    const { tableName } = req.params;
    const validTables = await getValidTableNames();
    assertValidTable(tableName, validTables);

    const columns = await getTableColumns(tableName);
    const pkCol = columns.find((c) => c.isPrimary)?.name || columns[0]?.name || 'id';

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 25));
    const offset = (page - 1) * limit;
    const search = String(req.query.search || '').trim();

    let whereSql = '';
    const params = [];
    const isTournamentsTable = tableName === 'tournaments';
    if (search) {
      const likeTerm = `%${search}%`;
      const aliasPrefix = isTournamentsTable ? 't.' : '';
      const clauses = columns.slice(0, 8).map((c) => {
        params.push(likeTerm);
        return `CAST(${aliasPrefix}\`${c.name}\` AS CHAR) LIKE ?`;
      });
      if (isTournamentsTable) {
        params.push(likeTerm, likeTerm);
        clauses.push('CAST(u.full_name AS CHAR) LIKE ?', 'CAST(u.phone AS CHAR) LIKE ?');
      }
      if (clauses.length > 0) {
        whereSql = `WHERE (${clauses.join(' OR ')})`;
      }
    }

    const countSql = isTournamentsTable
      ? `SELECT COUNT(*) as cnt FROM \`tournaments\` t LEFT JOIN \`users\` u ON t.created_by = u.id ${whereSql}`
      : `SELECT COUNT(*) as cnt FROM \`${tableName}\` ${whereSql}`;
    const countRows = await db.query(countSql, params);
    const total = Number(countRows?.[0]?.cnt || 0);

    const hasPk = columns.some((c) => c.name === pkCol);
    const orderSql = hasPk
      ? `ORDER BY ${isTournamentsTable ? 't.' : ''}\`${pkCol}\` DESC`
      : '';
    const selectSql = isTournamentsTable
      ? `SELECT t.*, u.full_name AS user_name, u.phone AS user_phone FROM \`tournaments\` t LEFT JOIN \`users\` u ON t.created_by = u.id ${whereSql} ${orderSql} LIMIT ${limit} OFFSET ${offset}`
      : `SELECT * FROM \`${tableName}\` ${whereSql} ${orderSql} LIMIT ${limit} OFFSET ${offset}`;
    const rows = await db.query(selectSql, params);

    let responseColumns = columns;
    if (isTournamentsTable) {
      const nameIdx = columns.findIndex((c) => c.name === 'name');
      const insertAt = nameIdx >= 0 ? nameIdx + 1 : columns.length;
      responseColumns = [
        ...columns.slice(0, insertAt),
        { name: 'user_name', type: 'varchar (creator)', nullable: true, isPrimary: false, autoIncrement: false, readOnlyVirtual: true },
        { name: 'user_phone', type: 'varchar (creator)', nullable: true, isPrimary: false, autoIncrement: false, readOnlyVirtual: true },
        ...columns.slice(insertAt)
      ];
    }

    res.json({
      success: true,
      data: {
        tableName,
        connection: db.getConnectionInfo(),
        primaryKey: pkCol,
        columns: responseColumns,
        rows: rows || [],
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.max(1, Math.ceil(total / limit))
        }
      }
    });
  } catch (err) {
    next(err);
  }
}

function normalizeCellValue(val) {
  if (val === undefined) return undefined;
  if (val === null || val === 'NULL' || val === '') return val === '' ? '' : null;
  if (typeof val === 'object') return JSON.stringify(val);
  return val;
}

async function updateTableRow(req, res, next) {
  try {
    const { tableName } = req.params;
    const { pkColumn, pkValue, updates } = req.body || {};
    const validTables = await getValidTableNames();
    assertValidTable(tableName, validTables);

    const columns = await getTableColumns(tableName);
    const colNames = new Set(columns.map((c) => c.name));
    const resolvedPk = pkColumn && colNames.has(pkColumn)
      ? pkColumn
      : columns.find((c) => c.isPrimary)?.name;

    if (!resolvedPk || pkValue === undefined || pkValue === null) {
      return res.status(400).json({ success: false, message: 'Primary key column and value are required.' });
    }

    const setClauses = [];
    const values = [];
    for (const [col, rawVal] of Object.entries(updates || {})) {
      if (!colNames.has(col) || col === resolvedPk) continue;
      setClauses.push(`\`${col}\` = ?`);
      values.push(normalizeCellValue(rawVal));
    }

    if (setClauses.length === 0) {
      return res.status(400).json({ success: false, message: 'No valid editable columns provided.' });
    }

    values.push(pkValue);
    await db.query(
      `UPDATE \`${tableName}\` SET ${setClauses.join(', ')} WHERE \`${resolvedPk}\` = ?`,
      values
    );

    const updatedRows = await db.query(
      `SELECT * FROM \`${tableName}\` WHERE \`${resolvedPk}\` = ? LIMIT 1`,
      [pkValue]
    );

    res.json({
      success: true,
      message: `Row updated in ${tableName}.`,
      data: updatedRows?.[0] || null
    });
  } catch (err) {
    next(err);
  }
}

async function insertTableRow(req, res, next) {
  try {
    const { tableName } = req.params;
    const { row } = req.body || {};
    const validTables = await getValidTableNames();
    assertValidTable(tableName, validTables);

    const columns = await getTableColumns(tableName);
    const colNames = new Set(columns.map((c) => c.name));

    const insertCols = [];
    const placeholders = [];
    const values = [];

    for (const [col, rawVal] of Object.entries(row || {})) {
      if (!colNames.has(col)) continue;
      if (rawVal === '' || rawVal === undefined) continue;
      insertCols.push(`\`${col}\``);
      placeholders.push('?');
      values.push(normalizeCellValue(rawVal));
    }

    if (insertCols.length === 0) {
      return res.status(400).json({ success: false, message: 'At least one column value is required.' });
    }

    await db.query(
      `INSERT INTO \`${tableName}\` (${insertCols.join(', ')}) VALUES (${placeholders.join(', ')})`,
      values
    );

    res.status(201).json({
      success: true,
      message: `Row inserted into ${tableName}.`
    });
  } catch (err) {
    next(err);
  }
}

async function deleteTableRow(req, res, next) {
  try {
    const { tableName } = req.params;
    const { pkColumn, pkValue } = req.body || {};
    const validTables = await getValidTableNames();
    assertValidTable(tableName, validTables);

    const columns = await getTableColumns(tableName);
    const colNames = new Set(columns.map((c) => c.name));
    const resolvedPk = pkColumn && colNames.has(pkColumn)
      ? pkColumn
      : columns.find((c) => c.isPrimary)?.name;

    if (!resolvedPk || pkValue === undefined || pkValue === null) {
      return res.status(400).json({ success: false, message: 'Primary key column and value are required.' });
    }

    await db.query(`DELETE FROM \`${tableName}\` WHERE \`${resolvedPk}\` = ?`, [pkValue]);

    res.json({
      success: true,
      message: `Row deleted from ${tableName}.`
    });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getDatabaseInfo,
  listTables,
  getTableRows,
  updateTableRow,
  insertTableRow,
  deleteTableRow
};

