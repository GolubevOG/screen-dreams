/* Скриншоты заставок.
 *
 *   node tools/shoot.mjs            — все заставки
 *   node tools/shoot.mjs aurora     — только указанные
 *   node tools/shoot.mjs --posters  — дополнительно сохранить постеры 640×360 в images/previews
 */
import fs from 'node:fs';
import path from 'node:path';
import { launch, urlFor, settle, ensureDir, captureCanvas, SHOTS, POSTERS, listDirs } from './lib.mjs';

const args = process.argv.slice(2);
const withPosters = args.includes('--posters');
const only = args.filter((a) => !a.startsWith('--'));
const ids = only.length ? only : listDirs();

ensureDir(SHOTS);
if (withPosters) ensureDir(POSTERS);

const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });

const errors = [];

for (const id of ids) {
    const file = path.join(SHOTS, id + '.png');
    const msg = [];
    const onConsole = (m) => {
        if (m.type() === 'error') msg.push(m.text());
    };
    const onError = (e) => msg.push(String(e));
    page.on('console', onConsole);
    page.on('pageerror', onError);

    try {
        await page.goto(urlFor(id), { waitUntil: 'load', timeout: 15000 });
        await settle(page, 2500);
        // GPU-сцены: page.screenshot в headless даёт чёрный кадр (composited
        // canvas). Пробуем toDataURL — он отдаёт реальные пиксели WebGPU.
        // Canvas 2D сцены тоже работают через toDataURL, так что единый путь.
        const shotOk = await captureCanvas(page, file);
        if (!shotOk) await page.screenshot({ path: file });
        if (withPosters) {
            await page.setViewport({ width: 640, height: 360, deviceScaleFactor: 1 });
            await settle(page, 700);
            const posterOk = await captureCanvas(page, path.join(POSTERS, id + '.png'));
            if (!posterOk) await page.screenshot({ path: path.join(POSTERS, id + '.png') });
            await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
        }
        console.log(`${id.padEnd(18)} ok${msg.length ? '  ⚠ ' + msg[0].slice(0, 120) : ''}`);
    } catch (e) {
        console.log(`${id.padEnd(18)} FAIL ${e.message.slice(0, 120)}`);
        errors.push(id);
    }
    page.off('console', onConsole);
    page.off('pageerror', onError);
    if (msg.length) errors.push(`${id}: ${msg[0].slice(0, 200)}`);
}

await browser.close();
if (errors.length) {
    console.log('\nПроблемы:');
    for (const e of errors) console.log('  -', e);
}
