/* Сводный лист: сетка последних заставок для быстрого просмотра глазами.
 *
 *   node tools/sheet.mjs <id ...>
 *
 * Снимает каждую сцену в отдельной вкладке и склеивает в одну картинку
 * %TEMP%\sd-shots\sheet.png: за одну загрузку видно всю пачку.
 */
import path from 'node:path';
import { launch, urlFor, settle, SHOTS, ensureDir } from './lib.mjs';

const ids = process.argv.slice(2);
const browser = await launch();

const cells = [];
for (const id of ids) {
    /* Отдельная вкладка на сцену: так сцены не мешают друг другу */
    const page = await browser.newPage();
    await page.setViewport({ width: 800, height: 450 });
    await page.goto(urlFor(id), { waitUntil: 'load' });
    await settle(page, 4000);
    /* Снимок кадра кладём PNG прямо в разметку: ссылку на файл со страницы
     * без file-доступа в headless не открыть */
    const shot = await page.screenshot({ encoding: 'base64' });
    await page.close();
    cells.push({ id: id, src: 'data:image/png;base64,' + shot });
}

const sheet = await browser.newPage();
/* Высота окна по числу снимков: при слишком большом окне headless
 * отдаёт чёрную страницу */
const rows = Math.ceil(cells.length / 2);
await sheet.setViewport({ width: 800, height: Math.min(1200, rows * 249 + 12) });
await sheet.setContent(
    '<body style="margin:0;background:#05070a;display:grid;grid-template-columns:repeat(2,400px)">' +
        cells
            .map(
                (c) =>
                    '<figure style="margin:0"><img style="width:400px;height:225px;object-fit:cover;display:block" src="' +
                    c.src +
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
