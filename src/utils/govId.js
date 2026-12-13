// Government ID numbers (Aadhaar, PAN, …): checked, encrypted before saving,
// and shown masked (XXXX XXXX 1234). Only the admin can see the full number.
//
// The encryption key comes from GOV_ID_KEY in .env (64 hex characters). Generate once:
//   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
// KEEP IT SAFE AND NEVER CHANGE IT: if it is lost or changed, saved numbers can't be read.
const crypto = require('crypto');
const { ApiError } = require('./ApiError');

const TYPES = {
  aadhaar: { label: 'Aadhaar', pattern: /^[2-9]\d{11}$/, hint: '12 digits' },
  pan: { label: 'PAN', pattern: /^[A-Z]{5}\d{4}[A-Z]$/, hint: 'like ABCDE1234F' },
  voter_id: { label: 'Voter ID', pattern: /^[A-Z]{3}\d{7}$/, hint: 'like ABC1234567' },
  driving_licence: { label: 'Driving licence', pattern: /^[A-Z]{2}[0-9A-Z]{9,18}$/, hint: 'like UP3220190012345' },
  passport: { label: 'Passport', pattern: /^[A-Z]\d{7}$/, hint: 'like A1234567' },
};

// Aadhaar numbers have a built-in check digit (Verhoeff algorithm) that catches typos.
const D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
function verhoeffValid(num) {
  let c = 0;
  const digits = num.split('').reverse().map(Number);
  digits.forEach((d, i) => { c = D[c][P[i % 8][d]]; });
  return c === 0;
}

function key() {
  const hex = process.env.GOV_ID_KEY || '';
  if (!/^[0-9a-f]{64}$/i.test(hex)) {
    throw new ApiError(503, 'Government ID storage is not set up on the server (GOV_ID_KEY missing in .env)');
  }
  return Buffer.from(hex, 'hex');
}

// "1234 5678 9012" / "abcde1234f" -> "123456789012" / "ABCDE1234F"
const normalize = (n) => String(n || '').toUpperCase().replace(/[\s-]/g, '');

// Checks type + number; returns the fields to store on the user.
function prepare(type, rawNumber, adminId) {
  const t = TYPES[type];
  if (!t) throw new ApiError(400, 'Choose the ID type');
  const number = normalize(rawNumber);
  if (!t.pattern.test(number)) throw new ApiError(400, `${t.label} number looks wrong (${t.hint})`);
  if (type === 'aadhaar' && !verhoeffValid(number)) throw new ApiError(400, 'Aadhaar number is not valid. Please check for a typo.');

  const k = key();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', k, iv);
  const enc = Buffer.concat([cipher.update(number, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    type,
    last4: number.slice(-4),
    enc: [iv, tag, enc].map((b) => b.toString('base64')).join('.'),
    // Same ID always gives the same hash, so one ID can't be registered twice,
    // without storing the number in a searchable form.
    hash: crypto.createHmac('sha256', k).update(`${type}:${number}`).digest('hex'),
    setAt: new Date(),
    setBy: adminId,
  };
}

function reveal(govId) {
  if (!govId?.enc) return null;
  const [iv, tag, enc] = govId.enc.split('.').map((s) => Buffer.from(s, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

function masked(govId) {
  if (!govId?.type) return null;
  const label = TYPES[govId.type]?.label || govId.type;
  const m = govId.type === 'aadhaar' ? `XXXX XXXX ${govId.last4}` : `XXXXXX${govId.last4}`;
  return { type: govId.type, label, masked: m, setAt: govId.setAt };
}

const label = (type) => TYPES[type]?.label || (type === 'other' ? 'Other ID' : 'Government ID');

module.exports = { label, TYPES, prepare, reveal, masked, normalize, verhoeffValid };
