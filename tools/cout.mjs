/* Считает, сколько объектов рисуется в кадре у сцены (для оценки плотности). */
import { launch, urlFor } from './lib.mjs';

const ids = process.argv.slice(2).length ? process.argv.slice(2) : ['sakura'];
const browser = await launch();
for (const id of ids) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.goto(urlFor(id), { waitUntil: 'load' });
    await new Promise((r) => setTimeout(r, 1500));
    const info = await page.evaluate(() => {
        const out = {};
        /* ищем на объекте сцены массивы */
        for (const k of Object.keys(window)) {
            const v = window[k];
            if (v && typeof v === 'object' && Array.isArray(v.branches)) {
                out.branches = v.branches.length;
                out.flowers = v.flowers.length;
                out.petals = v.petals.length;
            }
        }
        return out;
    });
    console.log(id + ': ' + JSON.stringify(info));
    await page.close();
}
await browser.close();
