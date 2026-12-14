// 纯叶子模块：HTTP-date（RFC 9110 §5.6.7）—— 三种格式解析、格式化、比较。零内部 import。
//
// 必须接受三种格式：
//   IMF-fixdate  Sun, 06 Nov 1994 08:49:37 GMT
//   rfc850       Sunday, 06-Nov-94 08:49:37 GMT     （两位年：50 年规则，需要 now）
//   asctime      Sun Nov  6 08:49:37 1994
//
// 判定纪律：
//   · 日历必须真实（Feb 30 非法、24:00:00 非法、非闰年 Feb 29 非法）；
//   · weekday 不参与校验（语料明确：Mon, 06 Nov 1994 仍合法）；
//   · 大小写敏感（gmt 非法）；日期列表（两个日期用逗号连起来）不是合法 HTTP-date；
//   · 不读系统时钟：rfc850 的两位年需要一个基准时刻 now，调用方不传时用固定基准
//     REFERENCE_NOW（2026-12-14T00:00:00Z）—— 输出必须可复现，不能随运行年份漂移。

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_FULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const D3 = '(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)';
const DFULL = '(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)';
const MON = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)';
const TIME = '(\\d{2}):(\\d{2}):(\\d{2})';

const IMF_RE = new RegExp(`^${D3}, (\\d{2}) (${MON}) (\\d{4}) ${TIME} GMT$`);
const RFC850_RE = new RegExp(`^${DFULL}, (\\d{2})-(${MON})-(\\d{2}) ${TIME} GMT$`);
const ASCTIME_RE = new RegExp(`^${D3} (${MON}) ( \\d|\\d{2}) ${TIME} (\\d{4})$`);

// 固定基准时刻：2026-12-14T00:00:00Z。只用于 rfc850 两位年的 50 年规则。
export const REFERENCE_NOW = Math.floor(Date.UTC(2026, 11, 14, 0, 0, 0) / 1000);

function utcSeconds(year, monthIdx, day, hour, minute, second) {
  const dt = new Date(0);
  dt.setUTCFullYear(year, monthIdx, day);
  dt.setUTCHours(hour, minute, second, 0);
  return Math.floor(dt.getTime() / 1000);
}

function daysInMonth(year, monthIdx) {
  const dt = new Date(utcSeconds(year, monthIdx + 1, 0, 0, 0, 0) * 1000);
  return dt.getUTCDate();
}

function validParts(year, monthIdx, day, hour, minute, second) {
  if (!Number.isInteger(year) || year < 0 || year > 9999) return 'bad-year';
  if (monthIdx < 0 || monthIdx > 11) return 'bad-month';
  if (day < 1 || day > daysInMonth(year, monthIdx)) return 'bad-day';
  if (hour > 23) return 'bad-hour';
  if (minute > 59) return 'bad-minute';
  if (second > 59) return 'bad-second';
  return null;
}

// rfc850 两位年：取当前世纪 + 两位年；若落在 now 的 50 年之后，减 100 年。
function expandTwoDigitYear(yy, nowSeconds) {
  const nowYear = new Date(nowSeconds * 1000).getUTCFullYear();
  let year = Math.floor(nowYear / 100) * 100 + yy;
  if (year > nowYear + 50) year -= 100;
  return year;
}

export function parseHttpDate(value, now = REFERENCE_NOW) {
  if (typeof value !== 'string') return { valid: false, reason: 'not-a-string' };
  let s = value;
  let a = 0;
  let b = s.length;
  while (a < b && (s[a] === ' ' || s[a] === '\t')) a += 1;
  while (b > a && (s[b - 1] === ' ' || s[b - 1] === '\t')) b -= 1;
  s = s.slice(a, b);
  if (s.length === 0) return { valid: false, reason: 'empty' };

  let m = IMF_RE.exec(s);
  if (m) {
    const day = Number(m[1]);
    const monthIdx = MONTHS.indexOf(m[2]);
    const year = Number(m[3]);
    const hour = Number(m[4]);
    const minute = Number(m[5]);
    const second = Number(m[6]);
    const bad = validParts(year, monthIdx, day, hour, minute, second);
    if (bad) return { valid: false, reason: bad };
    return { valid: true, seconds: utcSeconds(year, monthIdx, day, hour, minute, second), format: 'imf' };
  }

  m = RFC850_RE.exec(s);
  if (m) {
    const day = Number(m[1]);
    const monthIdx = MONTHS.indexOf(m[2]);
    const year = expandTwoDigitYear(Number(m[3]), now);
    const hour = Number(m[4]);
    const minute = Number(m[5]);
    const second = Number(m[6]);
    const bad = validParts(year, monthIdx, day, hour, minute, second);
    if (bad) return { valid: false, reason: bad };
    return { valid: true, seconds: utcSeconds(year, monthIdx, day, hour, minute, second), format: 'rfc850' };
  }

  m = ASCTIME_RE.exec(s);
  if (m) {
    const monthIdx = MONTHS.indexOf(m[1]);
    const day = Number(m[2].trim());
    const hour = Number(m[3]);
    const minute = Number(m[4]);
    const second = Number(m[5]);
    const year = Number(m[6]);
    const bad = validParts(year, monthIdx, day, hour, minute, second);
    if (bad) return { valid: false, reason: bad };
    return { valid: true, seconds: utcSeconds(year, monthIdx, day, hour, minute, second), format: 'asctime' };
  }

  return { valid: false, reason: 'unrecognized-format' };
}

export function formatHttpDate(seconds) {
  const dt = new Date(seconds * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${DAY3[dt.getUTCDay()]}, ${pad(dt.getUTCDate())} ${MONTHS[dt.getUTCMonth()]} ${dt.getUTCFullYear()} `
    + `${pad(dt.getUTCHours())}:${pad(dt.getUTCMinutes())}:${pad(dt.getUTCSeconds())} GMT`;
}
