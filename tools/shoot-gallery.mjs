/* Скриншот галереи в десктопном и мобильном размере.
 *
 *   node tools/shoot-gallery.mjs
 *
 * Нужен, чтобы видеть карточки, фильтры и сетку целиком, а не по одной сцене.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch, ROOT, SHOTS, ensureDir } from './lib.mjs';

ensureDir(SHOTS);
const url = pathToFileURL(path.join(ROOT, 'index.html')).href;
const browser = await launch();

const sizes = [
    { name: 'gallery-desktop', width: 1440, height: 1000 },
    { name: 'gallery-mobile', width: 390, height: 844 }
];

for (const size of sizes) {
    const page = await browser.newPage();
    await page.setViewport({ width: size.width, height: size.height, deviceScaleFactor: 1 });
    await page.goto(url, { waitUntil: 'load', timeout: 20000 });
    // Ждём карточки и первую волну живых превью
    await new Promise((r) => setTimeout(r, 2500));
    await page.screenshot({ path: path.join(SHOTS, size.name + '.png') });
    const count = await page.$$eval('.card', (els) => els.length);
    console.log(`${size.name}: ${size.width}×${size.height}, карточек ${count}`);
    await page.close();
}

await browser.close();
