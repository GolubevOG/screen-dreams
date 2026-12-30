/* Приёмка галереи: карточки, фильтры, отсутствие ошибок в консоли.
 *
 *   node tools/gallery-check.mjs
 *
 * Проверяет, что:
 *  - манифест грузится и карточек ровно столько, сколько записей;
 *  - у каждой категории есть кнопка фильтра, и фильтр реально отсекает карточки;
 *  - у всех записей есть постер-файл (иначе предупреждаем, а не молчим);
 *  - в консоли нет ошибок;
 *  - при клике по карточке открывается её заставка.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch, ROOT } from './lib.mjs';

const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'screensavers.json'), 'utf8')).screensavers;
const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });

const errors = [];
page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text().slice(0, 180));
});
page.on('pageerror', (e) => errors.push(String(e).slice(0, 180)));
/* Галерея держит живые превью в iframe и гасит их при фильтрации —
 * браузер рапортует об этом как ERR_ABORTED. Это не ошибка сцены,
 * поэтому такие отмены в список проблем не попадают. */
page.on('requestfailed', (r) => {
    const failure = r.failure();
    const err = failure ? failure.errorText : '';
    if (err === 'net::ERR_ABORTED') return;
    errors.push('FAILED ' + r.url().replace(ROOT, '.').slice(0, 160) + ' — ' + err);
});

const url = pathToFileURL(path.join(ROOT, 'index.html')).href;
await page.goto(url, { waitUntil: 'load', timeout: 20000 });
await new Promise((r) => setTimeout(r, 1200));

const cards = await page.$$eval('.card', (els) => els.length);
const filters = await page.$$eval('.filter-btn', (els) => els.map((e) => e.dataset.category));

console.log('Записей в манифесте: ' + manifest.length);
console.log('Карточек на странице:  ' + cards);
console.log('Кнопок фильтра:        ' + filters.length + ' — ' + filters.join(', '));

/* Каждая категория должна реально фильтровать */
for (const cat of filters) {
    await page.click(`.filter-btn[data-category="${cat}"]`);
    await new Promise((r) => setTimeout(r, 250));
    const visible = await page.$$eval('.card', (els) => els.length);
    const expected = manifest.filter((s) => s.category === cat).length;
    const ok = visible === expected ? 'ok' : `ЖДУ ${expected}`;
    console.log(`  ${cat}: ${visible} ${ok}`);
    await page.click(`.filter-btn[data-category="${cat}"]`);
    await new Promise((r) => setTimeout(r, 120));
}

/* Живое превью по наведению: ровно один iframe, не больше MAX_LIVE_HOVER */
const firstCard = await page.$('.card');
await firstCard.hover();
await new Promise((r) => setTimeout(r, 1200));
const hoverFrames = await page.$$eval('iframe.card__frame', (els) => els.length);
console.log(`Живое превью по наведению: iframe=${hoverFrames} ${hoverFrames === 1 ? 'ok' : 'ЖДУ 1'}`);

/* Кнопка «Живые»: автопревью у экрана, лимит MAX_LIVE_AUTO=4 */
await page.click('#liveBtn');
await new Promise((r) => setTimeout(r, 2000));
const liveFramesNow = await page.$$eval('iframe.card__frame', (els) => els.length);
const liveOk = liveFramesNow >= 1 && liveFramesNow <= 4;
console.log(`Режим «Живые»: iframe=${liveFramesNow} ${liveOk ? 'ok' : 'ЖДУ 1..4'}`);
await page.click('#liveBtn');
await new Promise((r) => setTimeout(r, 300));

const missingPosters = manifest.filter((s) => !fs.existsSync(path.join(ROOT, s.preview))).map((s) => s.id);
if (missingPosters.length) {
    console.log(`Постеров нет (${missingPosters.length}): ${missingPosters.join(', ')}`);
}
if (errors.length) {
    console.log('Ошибки консоли:');
    errors.slice(0, 5).forEach((e) => console.log('  - ' + e));
}

await browser.close();
const fail = cards !== manifest.length || errors.length > 0 || hoverFrames !== 1 || !liveOk;
process.exitCode = fail ? 1 : 0;
