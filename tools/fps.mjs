/* Честный замер: своя страница на каждую сцену, чтобы прогон списком не
 * портил результат.
 *
 *   node tools/fps.mjs                 — все сцены
 *   node tools/fps.mjs jellyfish neon  — указанные
 *
 * Печатает fps, среднее время кадра и топ-три операции canvas по времени.
 */
import { launch, urlFor, listDirs } from './lib.mjs';

const ids = process.argv.slice(2).length ? process.argv.slice(2) : listDirs();

const INSTRUMENT = `
(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const stats = window.__profStats = {};
    const frames = window.__profFrames = { n: 0, ms: 0 };
    const bump = (name, ms) => {
        const st = stats[name] || (stats[name] = { n: 0, ms: 0 });
        st.n++; st.ms += ms;
    };
    ['fill', 'stroke', 'fillRect', 'drawImage', 'getImageData', 'putImageData',
     'createRadialGradient', 'createLinearGradient']
        .forEach((name) => {
            const orig = proto[name];
            if (!orig) return;
            proto[name] = function (...args) {
                const t0 = performance.now();
                const r = orig.apply(this, args);
                bump(name, performance.now() - t0);
                return r;
            };
        });
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = function (cb) {
        return raf(function (ts) {
            const t0 = performance.now();
            try { cb(ts); } finally {
                frames.n++; frames.ms += performance.now() - t0;
            }
        });
    };
})();
`;

const browser = await launch();

const rows = [];
for (const id of ids) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    await page.evaluateOnNewDocument(INSTRUMENT);
    let err = '';
    page.on('pageerror', (e) => { err = e.message.slice(0, 80); });
    try {
        await page.goto(urlFor(id), { waitUntil: 'load', timeout: 25000 });
        await new Promise((r) => setTimeout(r, 1200));
        const out = await page.evaluate(
            () =>
                new Promise((res) => {
                    const f0 = { n: window.__profFrames.n, ms: window.__profFrames.ms };
                    let n = 0;
                    const t0 = performance.now();
                    function tick() {
                        n++;
                        if (performance.now() - t0 < 2000) requestAnimationFrame(tick);
                        else {
                            const dfr = window.__profFrames.n - f0.n;
                            const dms = window.__profFrames.ms - f0.ms;
                            res({
                                raf: n,
                                frames: dfr,
                                msPerFrame: dfr ? dms / dfr : 0,
                                stats: window.__profStats
                            });
                        }
                    }
                    requestAnimationFrame(tick);
                })
        );
        const fps = Math.round((out.raf * 1000) / 2000);
        const per = out.msPerFrame;
        const top = Object.entries(out.stats)
            .map(([k, v]) => ({ k, ms: v.ms }))
            .sort((a, b) => b.ms - a.ms)
            .slice(0, 3)
            .map((r) => r.k + ' ' + r.ms.toFixed(0) + 'мс')
            .join(', ');
        rows.push({ id, fps, per, top, err });
        console.log(
            id.padEnd(20) + 'fps ' + String(fps).padStart(3) +
            '   кадр ' + per.toFixed(1).padStart(6) + ' мс   ' + top + (err ? '  ОШИБКА ' + err : '')
        );
    } catch (e) {
        console.log(id.padEnd(20) + 'ошибка: ' + e.message.slice(0, 60));
    }
    await page.close();
}
await browser.close();

const slow = rows.filter((r) => r.fps < 40).sort((a, b) => a.fps - b.fps);
console.log('\nИтого сцен: ' + rows.length + ', ниже 40 fps: ' + slow.length);
if (slow.length) console.log('Слабые: ' + slow.map((r) => r.id + '(' + r.fps + ')').join(' '));
