'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig } = require('../backend/config.js');
const { openDb } = require('../backend/db.js');
const { BackupScheduler } = require('../backend/backup.js');
const { startTestServer } = require('./helpers.js');

const quiet = { log() {}, warn() {}, error() {} };
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dangqi-backup-'));

test('备份配置：默认开启（24h / 保留 14）；:memory: 或 BACKUP_INTERVAL_HOURS=0 不启用', () => {
  const c1 = loadConfig({ DB_PATH: path.join(tmpDir, 'x.db') });
  assert.equal(c1.backup.enabled, true);
  assert.equal(c1.backup.intervalMs, 24 * 3600 * 1000);
  assert.equal(c1.backup.keep, 14);
  const c2 = loadConfig({ DB_PATH: ':memory:' });
  assert.equal(c2.backup.enabled, false);
  const c3 = loadConfig({ DB_PATH: path.join(tmpDir, 'y.db'), BACKUP_INTERVAL_HOURS: '0' });
  assert.equal(c3.backup.enabled, false);
});

test('runOnce：生成可读 SQLite 一致性快照；超过 keep 的旧备份自动清理', () => {
  const dbPath = path.join(tmpDir, 'a.db');
  const db = openDb(dbPath);
  db.prepare('INSERT INTO users(id,email,pwd_hash,created_at) VALUES(?,?,?,?)').run('u1', 'a@b.com', 'x', Date.now());
  const dir = path.join(tmpDir, 'a-backups');
  const config = loadConfig({ DB_PATH: dbPath, BACKUP_DIR: dir, BACKUP_KEEP: '2', BACKUP_INTERVAL_HOURS: '24' });
  const sched = new BackupScheduler({ db, dbPath, config, logger: quiet });
  assert.equal(sched.enabled, true);

  // 预置 2 个「历史备份」文件，验证清理逻辑
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'dangqi-20200101-000000.db'), 'old');
  fs.writeFileSync(path.join(dir, 'dangqi-20200102-000000.db'), 'old');

  const f1 = sched.runOnce();
  assert.ok(f1 && fs.existsSync(f1), '应生成第 1 份备份');
  assert.match(path.basename(f1), /^dangqi-\d{8}-\d{6}\.db$/);
  // 备份文件是完整可读的 SQLite：能查到用户数据
  const bdb = openDb(f1);
  assert.equal(bdb.prepare('SELECT count(*) c FROM users').get().c, 1);
  assert.equal(bdb.prepare('SELECT email FROM users').get().email, 'a@b.com');
  bdb.close();

  const f2 = sched.runOnce();   // 同一秒内再备份一次 → 文件名自动加序号，不覆盖
  assert.ok(f2 && f2 !== f1 && fs.existsSync(f2), '第 2 份备份应生成且不与第 1 份重名');

  const names = fs.readdirSync(dir).sort();
  assert.equal(names.length, 2, '只保留最近 2 份：' + names.join(','));
  assert.deepEqual(names, [path.basename(f1), path.basename(f2)].sort());
  assert.ok(!names.includes('dangqi-20200101-000000.db'));

  const st = sched.status();
  assert.equal(st.lastError, null);
  assert.ok(st.lastBackupAt > 0);
  assert.equal(st.lastFile, f2);
  assert.equal(st.keep, 2);
  db.close();
});

test('备份失败（目录不可写/非法）只记录 lastError，不抛异常', () => {
  const dbPath = path.join(tmpDir, 'b.db');
  const db = openDb(dbPath);
  const badDir = path.join(tmpDir, 'b.db', 'not-a-dir');   // 把文件路径当目录用 → mkdir 必失败
  const config = loadConfig({ DB_PATH: dbPath, BACKUP_DIR: badDir });
  const sched = new BackupScheduler({ db, dbPath, config, logger: quiet });
  const r = sched.runOnce();
  assert.equal(r, null);
  assert.ok(sched.status().lastError && sched.status().lastError.length > 0);
  db.close();
});

test('healthz 暴露备份状态；runOnce 后 lastBackupAt 更新', async () => {
  const dbPath = path.join(tmpDir, 'srv.db');
  const S = await startTestServer({ DB_PATH: dbPath, BACKUP_DIR: path.join(tmpDir, 'srv-backups') });
  try {
    const c = S.client();
    const h1 = await c.get('/api/healthz');
    assert.equal(h1.data.backup.enabled, true);
    assert.equal(h1.data.backup.lastBackupAt, null);
    const file = S.app.backup.runOnce();
    assert.ok(file && fs.existsSync(file));
    const h2 = await c.get('/api/healthz');
    assert.ok(h2.data.backup.lastBackupAt > 0);
    assert.equal(h2.data.backup.lastFile, file);
    assert.equal(h2.data.backup.lastError, null);
  } finally { await S.close(); }
});
