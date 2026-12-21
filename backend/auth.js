'use strict';
/**
 * 自建账号密码与会话令牌工具（node:crypto，零依赖）。
 * 密码：scrypt + 16 字节随机盐，存储格式 scrypt$<saltHex>$<hashHex>。
 * 会话：32 字节随机令牌放 HttpOnly Cookie，库里只存 sha256(token)。
 */
const crypto = require('node:crypto');

function hashPassword(pwd) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pwd), salt, 64);
  return 'scrypt$' + salt.toString('hex') + '$' + hash.toString('hex');
}

function verifyPassword(pwd, stored) {
  if (!stored || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  let salt, expect;
  try {
    salt = Buffer.from(parts[1], 'hex');
    expect = Buffer.from(parts[2], 'hex');
  } catch (e) { return false; }
  if (!salt.length || !expect.length) return false;
  const got = crypto.scryptSync(String(pwd), salt, expect.length);
  return got.length === expect.length && crypto.timingSafeEqual(got, expect);
}

function newToken() { return crypto.randomBytes(32).toString('base64url'); }
function sha256(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function newUserId() { return 'u' + crypto.randomUUID().replace(/-/g, ''); }

module.exports = { hashPassword, verifyPassword, newToken, sha256, newUserId };
