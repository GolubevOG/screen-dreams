/* Профилировщик кадра: считает, сколько длится один кадр и какие операции
 * canvas съедают время.
 *
 *   node tools/prof.mjs asteroid aquarium ...
 *
 * Печатает: fps, среднее время кадра, топ-операции по суммарному времени и
 * числу вызовов (в пересчёте на один кадр).
 */
import { launch, urlFor } from './lib.mjs';

const ids = process.argv.slice(2);
if (!ids.length) {
    console.error('Использование: node tools/prof.mjs <id ...>');
    process.exit(1);
}

const INSTRUMENT = `
(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const stats = window.__profStats = {};
    const frames = window.__profFrames = { n: 0, ms: 0 };
    const bump = (name, ms) => {
        const st = stats[name] || (stats[name] = { n: 0, ms: 0 });
        st.n++;
        st.ms += ms;
    };
    const wrap = (name) => {
        const orig = proto[name];
        if (!orig) return;
        proto[name] = function (...args) {
            const t0 = performance.now();
            const r = orig.apply(this, args);
            bump(name, performance.now() - t0);
            return r;
        };
    };
    ['fill', 'stroke', 'fillRect', 'drawImage', 'getImageData', 'putImageData',
     'createRadialGradient', 'createLinearGradient', 'arc', 'save', 'restore']
        .forEach(wrap);

    /* Время кадра: от входа в колбэк rAF до его завершения */
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = function (cb) {
        return raf(function (ts) {
            const t0 = performance.now();
            try { cb(ts); } finally {
                frames.n++;
                frames.ms += performance.now() - t0;
            }
        });
    };
})();
`;

const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
await page.evaluateOnNewDocument(INSTRUMENT);

for (const id of ids) {
    page.removeAllListeners('pageerror');
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 100)));
    await page.goto(urlFor(id), { waitUntil: 'load', timeout: 25000 });
    await page.evaluate(
        () =>
            new Promise((res) => {
                const t0 = performance.now();
                function tick() {
                    if (performance.now() - t0 < 2500) requestAnimationFrame(tick);
                    else res();
                }
                requestAnimationFrame(tick);
            })
    );
    const out = await page.evaluate(() => ({ st: window.__profStats, fr: window.__profFrames }));
    const fr = out.fr;
    const n = Math.max(1, fr.n);
    console.log('\n=== ' + id + ' ===  кадров ' + fr.n + ', кадр ' + (fr.ms / n).toFixed(1) + ' мс, fps ' + (1000 / (fr.ms / n)).toFixed(0));
    if (errs.length) console.log('  ошибки: ' + errs.join(' | '));
    const rows = Object.entries(out.st)
        .map(([k, v]) => ({ k, n: v.n, ms: +v.ms.toFixed(1), per: +(v.n / n).toFixed(0) }))
        .sort((a, b) => b.ms - a.ms);
    for (const r of rows.slice(0, 10)) {
        console.log('  ' + r.k.padEnd(20) + String(r.per).padStart(7) + '/кадр' + String(r.ms).padStart(9) + ' мс');
    }
}
await browser.close();
