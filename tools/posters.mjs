/* WebP-версии постеров для быстрой загрузки галереи.
 *
 *   node tools/posters.mjs            — пересобрать все
 *   node tools/posters.mjs matrix crt — только указанные
 *
 * Мастер-файл остаётся images/previews/<id>.png (640×360), рядом ложится
 * <id>.webp — в 3–4 раза легче (48 МБ PNG → ~6 МБ WebP). Браузер может
 * отдать WebP по <img src>, старые браузеры — PNG (манифест хранит
 * preview на webp, если файл есть, иначе на png).
 */
import fs from 'node:fs';
import path from 'node:path';
import { launch, ROOT, listDirs } from './lib.mjs';

const PREVIEWS = path.join(ROOT, 'images', 'previews');
const only = process.argv.slice(2);
const ids = only.length ? only : listDirs();

const browser = await launch();
const page = await browser.newPage();

let before = 0;
let after = 0;
let done = 0;
const missing = [];

for (const id of ids) {
    const png = path.join(PREVIEWS, id + '.png');
    if (!fs.existsSync(png)) {
        missing.push(id);
        continue;
    }
    const b64 = fs.readFileSync(png).toString('base64');
    const webp64 = await page.evaluate(
        async ({ b64, width, height, quality }) => {
            const img = new Image();
            img.src = 'data:image/png;base64,' + b64;
            await img.decode();
            const c = document.createElement('canvas');
            c.width = width;
            c.height = height;
            const g = c.getContext('2d');
            g.imageSmoothingEnabled = true;
            g.imageSmoothingQuality = 'high';
            g.drawImage(img, 0, 0, width, height);
            return c.toDataURL('image/webp', quality).split(',')[1] || '';
        },
        { b64, width: 640, height: 360, quality: 0.74 }
    );
    if (!webp64) {
        missing.push(id + ' (webp не собрался)');
        continue;
    }
    const out = path.join(PREVIEWS, id + '.webp');
    fs.writeFileSync(out, Buffer.from(webp64, 'base64'));
    before += fs.statSync(png).size;
    after += fs.statSync(out).size;
    done++;
    const kb = (s) => Math.round(s / 1024) + ' KB';
    console.log(`${id.padEnd(18)} ${kb(fs.statSync(png).size).padStart(9)} → ${kb(fs.statSync(out).size).padStart(8)}`);
}

await browser.close();
console.log(`\nWebP: ${done} шт., ${(before / 1048576).toFixed(1)} МБ → ${(after / 1048576).toFixed(1)} МБ (${before ? Math.round((after * 100) / before) : 0}%)`);
if (missing.length) console.log('Пропущено: ' + missing.join(', '));
