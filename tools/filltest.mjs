/* Проверка гипотезы «узкое место — заливка»: fps при разных разрешениях.
 *
 *   node tools/filltest.mjs jellyfish neon waterfall
 */
import { launch, urlFor } from './lib.mjs';

const ids = process.argv.slice(2).length ? process.argv.slice(2) : ['jellyfish'];
const sizes = [
    [1280, 720],
    [900, 506],
    [640, 360]
];

const browser = await launch();
for (const id of ids) {
    const line = [];
    for (const [w, h] of sizes) {
        const page = await browser.newPage();
        await page.setViewport({ width: w, height: h, deviceScaleFactor: 1 });
        await page.goto(urlFor(id), { waitUntil: 'load', timeout: 25000 });
        await new Promise((r) => setTimeout(r, 800));
        /* отключаем авто-снижение качества, чтобы мерить именно разрешение */
        const fps = await page.evaluate(
            () =>
                new Promise((res) => {
                    let n = 0;
                    const t0 = performance.now();
                    function tick() {
                        n++;
                        if (performance.now() - t0 < 1500) requestAnimationFrame(tick);
                        else res(Math.round((n * 1000) / (performance.now() - t0)));
                    }
                    requestAnimationFrame(tick);
                })
        );
        line.push(w + 'x' + h + ': ' + fps + ' fps');
        await page.close();
    }
    console.log(id.padEnd(18) + line.join('   '));
}
await browser.close();
