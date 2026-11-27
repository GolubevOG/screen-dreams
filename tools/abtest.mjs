/* Эксперимент: сколько fps даёт сцена с выключенным фильтром blur.
 *
 *   node tools/abtest.mjs asteroid
 *
 * Открывает сцену дважды: как есть и с подменой ctx.filter на 'none'.
 * Разница показывает цену полноэкранного блюра.
 */
import { launch, urlFor } from './lib.mjs';

const ids = process.argv.slice(2);
if (!ids.length) {
    console.error('Использование: node tools/abtest.mjs <id ...>');
    process.exit(1);
}

async function fpsOf(page, id, killBlur) {
    if (killBlur) {
        await page.evaluateOnNewDocument(`
            (() => {
                const proto = CanvasRenderingContext2D.prototype;
                const d = Object.getOwnPropertyDescriptor(proto, 'filter');
                Object.defineProperty(proto, 'filter', {
                    get() { return 'none'; },
                    set(v) {}
                });
            })();
        `);
    }
    await page.goto(urlFor(id), { waitUntil: 'load', timeout: 25000 });
    const fps = await page.evaluate(
        () =>
            new Promise((res) => {
                let n = 0;
                const t0 = performance.now();
                function tick() {
                    n++;
                    if (performance.now() - t0 < 2000) requestAnimationFrame(tick);
                    else res(Math.round((n * 1000) / (performance.now() - t0)));
                }
                requestAnimationFrame(tick);
            })
    );
    return fps;
}

const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });

for (const id of ids) {
    const normal = await fpsOf(page, id, false);
    const fresh = await browser.newPage();
    await fresh.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    const noBlur = await fpsOf(fresh, id, true);
    await fresh.close();
    console.log(id.padEnd(18) + 'как есть ' + String(normal).padStart(4) + ' fps   без blur ' + String(noBlur).padStart(4) + ' fps');
}
await browser.close();
