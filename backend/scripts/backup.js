#!/usr/bin/env node
'use strict';
/**
 * SQLite 在线备份：VACUUM INTO 生成一致性快照文件（运行中也安全）。
 * 用法：node backend/scripts/backup.js [输出目录]      （DB_PATH 默认 data/dangqi.db，BACKUP_DIR 可覆盖输出目录）
 */
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const dbPath = process.env.DB_PATH || path.join(__dirname, '..', '..', 'data', 'dangqi.db');
const outDir = path.resolve(process.argv[2] || process.env.BACKUP_DIR || path.join(path.dirname(dbPath), 'backups'));
if (!fs.existsSync(dbPath)) { console.error('[backup] 数据库不存在：' + dbPath); process.exit(1); }
fs.mkdirSync(outDir, { recursive: true });
const d = new Date();
const p = (n) => (n < 10 ? '0' : '') + n;
const name = 'dangqi-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '.db';
const target = path.join(outDir, name);
const db = new DatabaseSync(dbPath);
db.exec("VACUUM INTO '" + target.replace(/'/g, "''") + "'");
db.close();
console.log('[backup] 已生成 ' + target + '（' + fs.statSync(target).size + ' B）');
