'use strict';

const { createHmac, timingSafeEqual } = require('node:crypto');

// Telegram Mini Apps: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
function verifyInitData(raw, token, now = Date.now()) {
  if (typeof raw !== 'string' || !raw || raw.length > 16384 || !token) return null;
  const fields = new URLSearchParams(raw);
  const hash = fields.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return null;

  // Reject ambiguous keys and literal line breaks in the canonical string.
  const seen = new Set();
  for (const [key, value] of fields) {
    if (seen.has(key) || !/^[A-Za-z0-9_]+$/.test(key) || /[\r\n]/.test(value)) return null;
    seen.add(key);
  }

  fields.delete('hash'); // Keep 'signature' for bot-token validation.
  fields.sort();
  const data = [...fields].map(([key, value]) => key + '=' + value).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const expected = createHmac('sha256', secret).update(data).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return null;

  const date = fields.get('auth_date');
  if (!/^\d{1,12}$/.test(date)) return null;
  const age = Math.floor(now / 1000) - Number(date);
  if (age < -60 || age > 86400) return null;

  try {
    const user = JSON.parse(fields.get('user'));
    return Number.isSafeInteger(user?.id) && user.id > 0 && !user.is_bot ? user : null;
  } catch {
    return null;
  }
}

module.exports = { verifyInitData };
