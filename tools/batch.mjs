/* Приёмка пачки заставок перед коммитом.
 *
 *   node tools/batch.mjs <id ...>
 *
 * Что проверяет для каждой сцены:
 *  - синтаксис script.js (node --check);
 *  - открывается без ошибок консоли;
 *  - кадр не пустой (яркость и разнообразие цветов);
 *  - не тормозит сильно: предупреждение ниже 30 fps, ошибка ниже 10 fps.
 *
 * Затем обновляет манифест и постеры для этих сцен.
 */
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { launch, urlFor, settle, frameStats, ROOT } from './lib.mjs';

const ids = process.argv.slice(2);
if (!ids.length) {
    console.error('Использование: node tools/batch.mjs <id ...>');
    process.exit(1);
}

const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });

const problems = [];

for (const id of ids) {
    const check = spawnSync(process.execPath, ['--check', path.join(ROOT, 'screensavers', id, 'script.js')], {
        encoding: 'utf8'
    });
    if (check.status !== 0) {
        problems.push(`${id}: синтаксис — ${(check.stderr || '').split('\n')[0]}`);
        continue;
    }

    const errors = [];
    const onConsole = (m) => {
        if (m.type() === 'error') errors.push(m.text());
    };
    const onError = (e) => errors.push(e.message);
    page.on('console', onConsole);
    page.on('pageerror', onError);

    let stats = {};
    let fps = 0;
    try {
        await page.goto(urlFor(id), { waitUntil: 'load', timeout: 20000 });
        await settle(page, 1500);
        fps = await page.evaluate(
            () =>
                new Promise((resolve) => {
                    let frames = 0;
                    const t0 = performance.now();
                    function tick() {
                        frames++;
                        if (performance.now() - t0 < 1500) requestAnimationFrame(tick);
                        else resolve(Math.round((frames * 1000) / (performance.now() - t0)));
                    }
                    requestAnimationFrame(tick);
                })
        );
        stats = await frameStats(page);
    } catch (e) {
        errors.push(e.message);
    }
    page.off('console', onConsole);
    page.off('pageerror', onError);

    const empty = !stats.mean || stats.mean < 3 || stats.colors < 30;
    const mark = empty || errors.length ? 'ОШИБКА' : fps < 30 ? 'медленно' : 'ok';
    console.log(`${id.padEnd(16)} fps ${String(fps).padStart(3)}  яркость ${String(stats.mean ?? '—').padStart(6)}  цветов ${String(stats.colors ?? '—').padStart(4)}  ${mark}`);

    for (const e of errors) problems.push(`${id}: ошибка — ${e}`);
    if (empty) problems.push(`${id}: пустой кадр (mean ${stats.mean}, colors ${stats.colors})`);
    if (fps && fps < 10) problems.push(`${id}: ${fps} fps — слишком медленно`);
}

await browser.close();

if (problems.length) {
    console.log(`\nПроблемы (${problems.length}):`);
    for (const p of problems) console.log('  - ' + p);
    process.exitCode = 1;
} else {
    console.log('\nВсе сцены прошли приёмку.');
}
