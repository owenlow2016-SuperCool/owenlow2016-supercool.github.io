// 报头的时间规则：今天几号、第几周、东京／伦敦／纽约开着没有。
// 市场那一段原封不动搬自 docs/_time_ref.js（已经验证过夏令时、圣诞、元旦、周末），不要在这里另外写判断。
// 时段都是当地时间：东京 9–18，伦敦 8–17，纽约 8–17；夏令时交给浏览器的 Intl。显示一律用马来西亚时间。

export const DAY = 864e5, HOUR = 36e5, MYT = 8 * HOUR;
export const MARKETS = {
  1: { tz: 'Asia/Tokyo', open: 9, close: 18, city: '东京' },
  2: { tz: 'Europe/London', open: 8, close: 17, city: '伦敦' },
  3: { tz: 'America/New_York', open: 8, close: 17, city: '纽约' },
};
export const WD = ['日', '一', '二', '三', '四', '五', '六'];
const p2 = (n) => (n < 10 ? '0' : '') + n;

/* ---------- 搬自 _time_ref.js ---------- */
const fmts = {};
function local(tz, t) {
  const f = (fmts[tz] ||= new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }));
  const o = {};
  for (const x of f.formatToParts(t)) o[x.type] = +x.value;
  o.hour %= 24;
  return o;
}
function offset(tz, t) {
  const s = Math.floor(t / 1000) * 1000, o = local(tz, s);
  return Date.UTC(o.year, o.month - 1, o.day, o.hour, o.minute, o.second) - s;
}
// 当地「第 dn 天 h 点」是哪个瞬间
function instant(tz, dn, h) {
  const g = dn * DAY + h * HOUR;
  return g - offset(tz, g - offset(tz, g));
}
export const dayNo = (t) => Math.floor((t + MYT) / DAY); // 马来西亚日期（1970-01-01 起的天数）
const weekday = (dn) => (((dn + 4) % 7) + 7) % 7; // 0 = 星期日
const holiday = (dn) => {
  const d = new Date(dn * DAY), m = d.getUTCMonth(), x = d.getUTCDate();
  return m === 11 && x === 25 ? 1 : m === 0 && x === 1 ? 2 : 0;
};
const cache = new Map();
function session(r, dn) {
  const k = r * 1e6 + dn;
  let s = cache.get(k);
  if (!s) {
    const m = MARKETS[r], wd = weekday(dn);
    s = { o: instant(m.tz, dn, m.open), c: instant(m.tz, dn, m.close), real: wd > 0 && wd < 6 && !holiday(dn) };
    if (cache.size > 400) cache.clear();
    cache.set(k, s);
  }
  return s;
}
// 某个盘现在的状态
export function market(r, t) {
  const d = dayNo(t);
  for (const k of [d - 1, d]) {
    const s = session(r, k);
    if (s.real && s.o <= t && t < s.c) return { r, open: true, o: s.o, c: s.c };
  }
  const hol = holiday(dayNo(t - 6 * HOUR)) || holiday(d);
  let k = d;
  for (;; k++) { const wd = weekday(k); if (wd > 0 && wd < 6 && session(r, k).o > t) break; }
  return { r, open: false, hol, next: session(r, k).o, days: k - d, nextWd: weekday(k), nextHol: holiday(k) };
}
export const hhmm = (t) => { const d = new Date(t + MYT); return p2(d.getUTCHours()) + ':' + p2(d.getUTCMinutes()); };
export function span(ms) {
  const m = Math.max(1, Math.ceil(ms / 6e4)), h = Math.floor(m / 60), r = m % 60;
  return h ? (r ? `${h} 小时 ${r} 分` : `${h} 小时`) : `${r} 分钟`;
}
/* ---------- 搬到这里为止 ---------- */

/** 今天这个盘几点到几点（马来西亚时间，夏令时会自己变）。周末和假期不写 */
export function hours(r, t) {
  const s = session(r, dayNo(t));
  return s.real ? `${hhmm(s.o)}–${hhmm(s.c)}` : '';
}

/** 一个盘怎么写给人看。text 写还有多久；brief 写几点，给手机那么窄的地方用 */
export function say(m, t) {
  if (m.open) return { open: true, text: `还有 ${span(m.c - t)}收`, brief: `${hhmm(m.c)} 收` };
  const shut = (s) => ({ open: false, text: s, brief: s });
  if (m.hol) return shut(m.hol === 1 ? '圣诞休市' : '元旦休市');
  const day = m.days === 0 ? '' : m.days === 1 ? '明天' : '星期' + WD[m.nextWd];
  if (m.nextHol) return shut(`${day}休市`);
  if (m.days === 0) return { open: false, text: `${span(m.next - t)}后开`, brief: `${hhmm(m.next)} 开` };
  return shut(`${day} ${hhmm(m.next)} 开`);
}

/** 马来西亚今天的日期 */
export function today(t) {
  const d = new Date(t + MYT);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), wd: WD[d.getUTCDay()] };
}

// 一年的第 1 周 = 有 1 月 4 号的那个星期，星期一是第一天（ISO 8601）
const week1 = (y) => { const j4 = Date.UTC(y, 0, 4) / DAY; return j4 - ((weekday(j4) + 6) % 7); };

/** 第几周：{ year, no, total }。一年有 52 或 53 个星期（2026 年有 53 个） */
export function week(t) {
  const dn = dayNo(t);
  let year = new Date(dn * DAY).getUTCFullYear();
  if (dn < week1(year)) year--;
  else if (dn >= week1(year + 1)) year++;
  return { year, no: Math.floor((dn - week1(year)) / 7) + 1, total: (week1(year + 1) - week1(year)) / 7 };
}

/** 第 n 周是几月几号到几月几号 */
export function weekRange(year, no) {
  const s = new Date((week1(year) + (no - 1) * 7) * DAY), e = new Date(+s + 6 * DAY);
  const f = (d) => `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
  return `${f(s)} 到 ${f(e)}`;
}
