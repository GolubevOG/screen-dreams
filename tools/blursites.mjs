/* Считает, какие blur-радиусы и в каких операциях реально включаются за кадр.
 *
 *   node tools/blursites.mjs jellyfish flyingwindows firework
 */
import { launch, urlFor } from './lib.mjs';

const ids = process.argv.slice(2).length ? process.argv.slice(2) : ['jellyfish'];

const INSTRUMENT = `
(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const sites = window.__blurSites = {};
    const op = window.__curOp = { v: 'other' };
    ['fill', 'stroke', 'fillRect', 'drawImage'].forEach((name) => {
        const orig = proto[name];
        if (!orig) return;
        proto[name] = function (...args) {
            const prev = op.v;
            op.v = name;
            try { return orig.apply(this, args); } finally { op.v = prev; }
        };
    });
    const d = Object.getOwnPropertyDescriptor(proto, 'filter');
    Object.defineProperty(proto, 'filter', {
        get() { return d.get.call(this); },
        set(v) {
            const m = typeof v === 'string' ? /^blur\\(([\\d.]+)px\\)$/.exec(v.trim()) : null;
            if (m) {
                const key = op.v + ' blur(' + m[1] + 'px)';
                sites[key] = (sites[key] || 0) + 1;
            }
            return d.set.call(this, 'blur(3px)');
        }
    });
})();
`;

const browser = await launch();
for (const id of ids) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    await page.evaluateOnNewDocument(INSTRUMENT);
    await page.goto(urlFor(id), { waitUntil: 'load', timeout: 25000 });
    await new Promise((r) => setTimeout(r, 1200));
    await page.evaluate(() => { window.__blurSites = {}; });
    const frames = await page.evaluate(
        () =>
            new Promise((res) => {
                let n = 0;
                const t0 = performance.now();
                function tick() {
                    n++;
                    if (performance.now() - t0 < 1500) requestAnimationFrame(tick);
                    else res(n);
                }
                requestAnimationFrame(tick);
            })
    );
    const sites = await page.evaluate(() => window.__blurSites);
    console.log('\n=== ' + id + ' === кадров ' + frames);
    const rows = Object.entries(sites).sort((a, b) => b[1] - a[1]);
    for (const [k, v] of rows.slice(0, 8)) {
        console.log('  ' + k.padEnd(30) + (v / Math.max(1, frames)).toFixed(1) + '/кадр');
    }
    await page.close();
}
await browser.close();
