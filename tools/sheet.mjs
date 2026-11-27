/* Сводный лист: сетка последних заставок для быстрого просмотра глазами.
 *
 *   node tools/sheet.mjs <id ...>
 *
 * Снимает каждую сцену в отдельной вкладке и склеивает в одну картинку
 * %TEMP%\sd-shots\sheet.png: за одну загрузку видно всю пачку.
 */
import path from 'node:path';
import { ROOT, launch, urlFor, settle, SHOTS, ensureDir } from './lib.mjs';
import { pathToFileURL } from 'node:url';

const ids = process.argv.slice(2);
const browser = await launch();

const cells = [];
for (const id of ids) {
    /* Отдельная вкладка на сцену: так сцены не мешают друг другу */
    const page = await browser.newPage();
    await page.setViewport({ width: 800, height: 450 });
    await page.goto(urlFor(id), { waitUntil: 'load' });
    await settle(page, 4000);
    /* Снимок кладём на диск: длинный base64 в разметке может упереться
     * в лимиты страницы и пропасть */
    const file = path.join(SHOTS, 'cell-' + id + '.png');
    await page.screenshot({ path: file });
    await page.close();
    cells.push({ id: id, url: pathToFileURL(file).href });
}

const sheet = await browser.newPage();
await sheet.setViewport({ width: 800, height: 1890 });
await sheet.setContent(
    '<body style="margin:0;background:#05070a;display:grid;grid-template-columns:repeat(2,400px)">' +
        cells
            .map(
                (c) =>
                    '<figure style="margin:0"><img style="width:400px;height:225px;object-fit:cover;display:block" src="' +
                    c.url +
                    '"><figcaption style="color:#888;font:12px monospace;padding:2px 4px">' +
                    c.id +
                    '</figcaption></figure>'
            )
            .join('') +
        '</body>',
    { waitUntil: 'load' }
);
ensureDir(SHOTS);
const out = path.join(SHOTS, 'sheet.png');
await sheet.screenshot({ path: out, fullPage: true });
await browser.close();
console.log(out);
void ROOT;
