/* Хронометраж загрузки заставки: сколько ждать первый кадр и каков FPS.
 *
 *   node tools/bench.mjs galaxy ocean        — указанные сцены
 *   node tools/bench.mjs                      — все
 *
 * Смотрит именно то, что видит зритель на хостинге: время до события load,
 * время до первого отрисованного кадра и число кадров за секунду.
 */
import { launch, urlFor, listDirs } from './lib.mjs';

const ids = process.argv.slice(2).length ? process.argv.slice(2) : listDirs();
const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });

for (const id of ids) {
    /* Ошибки сцены — отдельная строка, зависание видно по таймауту */
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message.slice(0, 120)));

    const nav = await page
        .goto(urlFor(id), { waitUntil: 'load', timeout: 20000 })
        .then(() => 'ok')
        .catch((e) => 'таймаут ' + e.message.slice(0, 40));
    const load = await page.evaluate(
        () => Math.round(performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd || 0)
    );

    /* Первый кадр: ждём не больше 15 с */
    const first = await page
        .evaluate(
            () =>
                new Promise((resolve) => {
                    const t0 = performance.now();
                    function tick() {
                        if (performance.now() - t0 > 15000) return resolve(-1);
                        if (document.querySelector('canvas')) return resolve(Math.round(performance.now() - t0));
                        requestAnimationFrame(tick);
                    }
                    tick();
                })
        )
        .catch(() => -1);

    /* FPS за секунду, только если кадр живой */
    let fps = 0;
    if (first >= 0) {
        fps = await page.evaluate(() => {
            return new Promise((resolve) => {
                let n = 0;
                const t0 = performance.now();
                function tick() {
                    n++;
                    if (performance.now() - t0 < 1000) requestAnimationFrame(tick);
                    else resolve(n);
                }
                requestAnimationFrame(tick);
            });
        });
    }
    page.removeAllListeners('pageerror');

    const flags = [];
    if (nav !== 'ok') flags.push(nav);
    if (first < 0) flags.push('нет кадра');
    if (fps && fps < 30) flags.push('медленно');
    if (errors.length) flags.push('ошибка');
    console.log(`${id.padEnd(16)} DCL ${String(load).padStart(6)} мс  первый кадр ${String(first).padStart(6)} мс  fps ${String(fps).padStart(3)}  ${flags.join(' ')}`);
}

await browser.close();
