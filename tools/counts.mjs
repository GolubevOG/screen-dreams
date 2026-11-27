/* Считает, сколько объектов рисуется в кадре: перехватывает вызовы и
 * группирует по первому аргументу (для оценки плотности сцены). */
import { launch, urlFor } from './lib.mjs';

const ids = process.argv.slice(2).length ? process.argv.slice(2) : ['sakura'];

const INSTRUMENT = `
(() => {
    const proto = CanvasRenderingContext2D.prototype;
    const counts = window.__counts = {};
    ['fill', 'stroke', 'fillRect', 'drawImage', 'createLinearGradient', 'createRadialGradient', 'arc']
        .forEach((name) => {
            const orig = proto[name];
            if (!orig) return;
            proto[name] = function (...a) {
                counts[name] = (counts[name] || 0) + 1;
                return orig.apply(this, a);
            };
        });
})();
`;

const browser = await launch();
for (const id of ids) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720 });
    await page.evaluateOnNewDocument(INSTRUMENT);
    await page.goto(urlFor(id), { waitUntil: 'load' });
    await new Promise((r) => setTimeout(r, 1500));
    await page.evaluate(() => {
        for (const k of Object.keys(window.__counts)) delete window.__counts[k];
    });
    const frames = await page.evaluate(
        () =>
            new Promise((res) => {
                let n = 0;
                const t0 = performance.now();
                function tick() {
                    n++;
                    if (performance.now() - t0 < 1000) requestAnimationFrame(tick);
                    else res(n);
                }
                requestAnimationFrame(tick);
            })
    );
    const c = await page.evaluate(() => window.__counts);
    const per = Object.entries(c)
        .map(([k, v]) => k + ' ' + Math.round(v / frames))
        .join(', ');
    console.log(id.padEnd(14) + 'кадров ' + frames + '   за кадр: ' + per);
    await page.close();
}
await browser.close();
