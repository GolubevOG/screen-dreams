/* Замер fps с параметром ?blur=raw|off|soft плюс половинное разрешение.
 *
 *   node tools/blurmode.mjs jellyfish neon waterfall
 */
import { launch, urlFor } from './lib.mjs';

const ids = process.argv.slice(2).length ? process.argv.slice(2) : ['jellyfish'];

const HALF = `
(() => {
    const proto = HTMLCanvasElement.prototype;
    const dw = Object.getOwnPropertyDescriptor(proto, 'width');
    const dh = Object.getOwnPropertyDescriptor(proto, 'height');
    Object.defineProperty(proto, 'width', {
        get() { return dw.get.call(this); },
        set(v) { dw.set.call(this, Math.round(v * 0.5)); }
    });
    Object.defineProperty(proto, 'height', {
        get() { return dh.get.call(this); },
        set(v) { dh.set.call(this, Math.round(v * 0.5)); }
    });
})();
`;

async function measure(browser, id, query, half) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    if (half) await page.evaluateOnNewDocument(HALF);
    await page.goto(urlFor(id, query), { waitUntil: 'load', timeout: 25000 });
    await new Promise((r) => setTimeout(r, 800));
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
    await page.close();
    return fps;
}

const browser = await launch();
for (const id of ids) {
    const soft = await measure(browser, id, '?blur=soft', false);
    const raw = await measure(browser, id, '?blur=raw', false);
    const off = await measure(browser, id, '?blur=off', false);
    const offHalf = await measure(browser, id, '?blur=off', true);
    console.log(
        id.padEnd(18) +
            'soft ' + String(soft).padStart(3) +
            '   raw ' + String(raw).padStart(3) +
            '   off ' + String(off).padStart(3) +
            '   off+half ' + String(offHalf).padStart(3)
    );
}
await browser.close();
