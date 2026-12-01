import { writeFile, mkdir } from 'node:fs/promises';
import WordExtractor from 'word-extractor';

const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; schedule-bot/1.0)' };
const get = async (url, tries = 4) => {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: UA });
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

await mkdir('sources', { recursive: true });

let calendar;
try {
  calendar = await (await get('https://guo-mpk.by/raspisanie/')).text();
} catch (e) {
  // Сайт временно недоступен: оставляем прошлые данные, cron повторит через 30 минут.
  console.log('calendar unavailable, keeping previous data:', e.message);
  process.exit(0);
}
const days = [...new Set(
  [...calendar.matchAll(/raspisanie\/\d{2}-\d{2}-\d{4}-raspisanie-uchashhihsya\/\?occurrence=(\d{4}-\d{2}-\d{2})/g)]
    .map((m) => m[1]),
)].sort();

const extractor = new WordExtractor();
const found = [];
for (const date of days.slice(0, 21)) {
  const [y, m, d] = date.split('-');
  const url = `https://guo-mpk.by/wp-content/uploads/${y}/${m}/${d}.${m}.${y}-raspisanie-uchashhihsya.doc`;
  try {
    const buf = Buffer.from(await (await get(url)).arrayBuffer());
    await writeFile('sources/tmp.doc', buf);
    const doc = await extractor.extract('sources/tmp.doc');
    await writeFile(`sources/doc-${date}.txt`, doc.getBody());
    found.push(date);
    console.log('ok', date);
  } catch (e) {
    console.log('skip', date, e.message);
  }
}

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
await writeFile('sources/days.json', JSON.stringify(found));
console.log('bells', pdfUrl, 'days', found.length);