import { writeFile, mkdir } from 'node:fs/promises';
import WordExtractor from 'word-extractor';

const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; schedule-bot/1.0)' };
const CALENDAR_URL = 'https://guo-mpk.by/raspisanie/';
const AJAX_URL = 'https://guo-mpk.by/wp-admin/admin-ajax.php';
// Сколько месяцев вперед обходим после текущего. Переход через год
// делает сам сайт: в ответе приходит next_month уже с новым годом.
const MONTHS_AHEAD = 2;
const MAX_DAYS = 31;

const get = async (url, tries = 4, init) => {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { ...init, headers: { ...UA, ...(init?.headers ?? {}) } });
      if (r.ok) return r;
      if (r.status < 500) throw new Error(`${r.status} ${url}`);
      console.log('retry', r.status, url, i + 1);
    } catch (e) {
      if (i === tries - 1) throw e;
      console.log('retry net', url, i + 1);
    }
    await new Promise((resolve) => setTimeout(resolve, 5000 * (i + 1)));
  }
  throw new Error(`unreachable ${url}`);
};

const DAY_LINK = /raspisanie\/\d{2}-\d{2}-\d{4}-raspisanie-uchashhihsya\/\?occurrence=(\d{4}-\d{2}-\d{2})/g;
const occurrenceDates = (html) => [...new Set([...html.matchAll(DAY_LINK)].map((m) => m[1]))];

// Кнопка "следующий месяц" на сайте не ссылка, а JS: она шлет этот AJAX.
const loadMonth = async (year, month, atts) => {
  const body = `action=mec_monthly_view_load_month&mec_year=${year}`
    + `&mec_month=${String(month).padStart(2, '0')}&apply_sf_date=0&navigator_click=1`
    + (atts ? `&${atts}` : '');
  const res = await get(AJAX_URL, 3, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    body,
  });
  return JSON.parse(await res.text());
};

const nextMonthOnPage = (html) => {
  const nav = html.match(/mec-next-month[^>]*data-mec-year="(\d{4})"\s+data-mec-month="(\d{1,2})"/);
  if (nav) return { year: Number(nav[1]), month: Number(nav[2]) };
  const cur = html.match(/"current_year":"(\d{4})","current_month":"(\d{1,2})"/);
  if (!cur) return null;
  const year = Number(cur[1]);
  const month = Number(cur[2]);
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 };
};

await mkdir('sources', { recursive: true });

let calendar;
try {
  calendar = await (await get(CALENDAR_URL)).text();
} catch (e) {
  // Сайт временно недоступен: оставляем прошлые данные, cron повторит через 30 минут.
  console.log('calendar unavailable, keeping previous data:', e.message);
  process.exit(0);
}

const atts = calendar.match(/atts:\s*"([^"]+)"/)?.[1] ?? '';
const dates = new Set(occurrenceDates(calendar));
let next = nextMonthOnPage(calendar);
for (let i = 0; i < MONTHS_AHEAD && next; i++) {
  try {
    const page = await loadMonth(next.year, next.month, atts);
    const found = occurrenceDates(`${page.events_side ?? ''}${page.month ?? ''}`);
    found.forEach((d) => dates.add(d));
    console.log('month', page.current_month?.id ?? `${next.year}-${next.month}`, 'days', found.length);
    next = page.next_month
      ? { year: Number(page.next_month.year), month: Number(page.next_month.month) }
      : null;
  } catch (e) {
    // Не смогли листнуть дальше: работаем с тем, что уже собрали.
    console.log('month skip', next.year, next.month, e.message);
    break;
  }
}

// Сайт живет в Минске (UTC+3), а cron в UTC: иначе на границе суток
// ближайшие дни уедут в "прошлые" и обрежутся лимитом.
const today = new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
const all = [...dates].sort();
const upcoming = all.filter((d) => d >= today);
const past = all.filter((d) => d < today);
const days = [...upcoming, ...past].slice(0, MAX_DAYS);
console.log('calendar days', all.length, 'upcoming', upcoming.length, 'taking', days.length);

const extractor = new WordExtractor();

const docUrlGuess = (date) => {
  const [y, m, d] = date.split('-');
  return `https://guo-mpk.by/wp-content/uploads/${y}/${m}/${d}.${m}.${y}-raspisanie-uchashhihsya.doc`;
};

const eventUrl = (date) => {
  const [y, m, d] = date.split('-');
  return `https://guo-mpk.by/raspisanie/${d}-${m}-${y}-raspisanie-uchashhihsya/?occurrence=${date}`;
};

// Имя файла на сайте может отличаться от шаблона, поэтому умеем
// вытащить настоящую ссылку со страницы события.
const docUrlFromEvent = async (date) => {
  const page = await (await get(eventUrl(date))).text();
  const embedded = page.match(/[?&]src=(https%3A%2F%2F[^&"'\s]+\.doc)/i);
  if (embedded) return decodeURIComponent(embedded[1]);
  return page.match(/https:\/\/guo-mpk\.by\/wp-content\/uploads\/[^"'&\s<>]+\.doc/i)?.[0] ?? null;
};

const extractDoc = async (url) => {
  const buf = Buffer.from(await (await get(url)).arrayBuffer());
  await writeFile('sources/tmp.doc', buf);
  const body = (await extractor.extract('sources/tmp.doc')).getBody();
  if (!body.includes('│')) throw new Error('no schedule table in doc');
  return body;
};

const found = [];
for (const date of days) {
  let body = null;
  try {
    body = await extractDoc(docUrlGuess(date));
  } catch (e) {
    console.log('guess failed', date, e.message);
    try {
      const url = await docUrlFromEvent(date);
      if (url) body = await extractDoc(url);
    } catch (e2) {
      console.log('skip', date, e2.message);
    }
  }
  if (body == null) continue;
  await writeFile(`sources/doc-${date}.txt`, body);
  found.push(date);
  console.log('ok', date);
}

try {
  const bellsPageRaw = await (await get('https://guo-mpk.by/raspisanie-zvonkov/')).text();
  const bellsPage = bellsPageRaw.replaceAll('&#038;', '&').replaceAll('&amp;', '&');
  const fileParam = bellsPage.match(/[?&]file=(https%3A%2F%2F[^&"#]+)/);
  let pdfUrl;
  if (fileParam) {
    pdfUrl = decodeURIComponent(fileParam[1]);
  } else {
    const direct = bellsPage.match(/https:\/\/guo-mpk\.by\/wp-content\/uploads\/[^"'&\s<>]*raspisanie[^"'&\s<>]*\.pdf/);
    if (!direct) throw new Error('bells pdf url not found');
    pdfUrl = direct[0];
  }
  const pdf = Buffer.from(await (await get(pdfUrl)).arrayBuffer());
  await writeFile('sources/bells.pdf', pdf);
  await writeFile('sources/bells-url.txt', pdfUrl);
  console.log('bells', pdfUrl);
} catch (e) {
  // Звонки не скачались: parse.mjs оставит проверенный bells.json,
  // а расписание за дни все равно должно обновиться.
  console.log('bells unavailable, keeping previous:', e.message);
}

await writeFile('sources/days.json', JSON.stringify(found));
console.log('days', found.length);