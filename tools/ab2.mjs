/* A/B: что именно съедает пиксельное время.
 *
 *   node tools/ab2.mjs jellyfish neon waterfall
 *
 * Варианты:
 *   base       — как есть
 *   noLighter  — globalCompositeOperation='lighter' превращается в 'source-over'
 *   noBlur     — filter всегда 'none'
 *   noShadow   — shadowBlur = 0
 *   halfres    — canvas в половинном разрешении
 */
import { launch, urlFor } from './lib.mjs';

const ids = process.argv.slice(2).length ? process.argv.slice(2) : ['jellyfish'];

const PATCHES = {
    noLighter: `
        (() => {
            const proto = CanvasRenderingContext2D.prototype;
            const d = Object.getOwnPropertyDescriptor(proto, 'globalCompositeOperation');
            Object.defineProperty(proto, 'globalCompositeOperation', {
                get() { return d.get.call(this); },
                set(v) { d.set.call(this, v === 'lighter' ? 'source-over' : v); }
            });
        })();
    `,
    noBlur: `
        (() => {
            const proto = CanvasRenderingContext2D.prototype;
            const d = Object.getOwnPropertyDescriptor(proto, 'filter');
            Object.defineProperty(proto, 'filter', { get() { return 'none'; }, set() {} });
        })();
    `,
    noShadow: `
        (() => {
            const proto = CanvasRenderingContext2D.prototype;
            const d = Object.getOwnPropertyDescriptor(proto, 'shadowBlur');
            Object.defineProperty(proto, 'shadowBlur', { get() { return 0; }, set() {} });
        })();
    `
};

async function measure(browser, id, patch, scale) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    if (patch) await page.evaluateOnNewDocument(patch);
    if (scale) {
        await page.evaluateOnNewDocument(`
            (() => {
                const proto = HTMLCanvasElement.prototype;
                const d = Object.getOwnPropertyDescriptor(proto, 'width');
                Object.defineProperty(proto, 'width', {
                    get() { return d.get.call(this); },
                    set(v) { d.set.call(this, Math.round(v * ${scale})); }
                });
                const d2 = Object.getOwnPropertyDescriptor(proto, 'height');
                Object.defineProperty(proto, 'height', {
                    get() { return d2.get.call(this); },
                    set(v) { d2.set.call(this, Math.round(v * ${scale})); }
                });
            })();
        `);
    }
    await page.goto(urlFor(id), { waitUntil: 'load', timeout: 25000 });
    await new Promise((r) => setTimeout(r, 700));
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
    await page.close();
    return fps;
}

const browser = await launch();
for (const id of ids) {
    const base = await measure(browser, id, null);
    const noLighter = await measure(browser, id, PATCHES.noLighter);
    const noBlur = await measure(browser, id, PATCHES.noBlur);
    const noShadow = await measure(browser, id, PATCHES.noShadow);
    const half = await measure(browser, id, null, 0.5);
    console.log(
        id.padEnd(18) +
            'base ' + String(base).padStart(3) +
            '  noLighter ' + String(noLighter).padStart(3) +
            '  noBlur ' + String(noBlur).padStart(3) +
            '  noShadow ' + String(noShadow).padStart(3) +
            '  halfres ' + String(half).padStart(3)
    );
}
await browser.close();
