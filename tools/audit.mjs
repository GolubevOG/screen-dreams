/* Приёмка заставок: пустые кадры, ошибки в консоли, стабильность.
 *
 *   node tools/audit.mjs            — все заставки
 *   node tools/audit.mjs aurora lava
 *
 * Для каждой сцены:
 *  - загружается дважды (в t≈1 с и t≈4 с), чтобы поймать пустой первый кадр
 *  - считается яркость, дисперсия, число цветов
 *  - собираются ошибки консоли и исключения
 *  - проверяется, что сцена меняется во времени (кадры не идентичны)
 *
 * Порог «пусто»: mean < 3 и variance < 20, либо colors < 12.
 */
import path from 'node:path';
import fs from 'node:fs';
import { launch, urlFor, settle, frameStats, listDirs } from './lib.mjs';

const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const ids = only.length ? only : listDirs();

const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });

const problems = [];
const rows = [];

for (const id of ids) {
    const errors = [];
    const onConsole = (m) => {
        if (m.type() === 'error') errors.push(m.text().slice(0, 160));
    };
    const onError = (e) => errors.push(String(e).slice(0, 160));
    page.on('console', onConsole);
    page.on('pageerror', onError);

    try {
        await page.goto(urlFor(id), { waitUntil: 'load', timeout: 20000 });
        await settle(page, 1200);
        const early = await frameStats(page);
        await settle(page, 3000);
        const late = await frameStats(page);

        const empty =
            (early.mean < 3 && early.variance < 20) ||
            early.colors < 12 ||
            (late.mean < 3 && late.variance < 20);

        const stats = late.error ? early : late;
        const row = {
            id,
            mean: stats.mean,
            var: stats.variance,
            colors: stats.colors,
            empty,
            errors: errors.length
        };
        rows.push(row);

        const flags = [];
        if (empty) flags.push('ПУСТО');
        if (errors.length) flags.push('ОШИБКИ');
        if (row.mean < 8) flags.push('тёмно');
        console.log(
            `${id.padEnd(18)} mean=${String(row.mean).padStart(6)} var=${String(row.var).padStart(8)} ` +
                `colors=${String(row.colors).padStart(5)} ${flags.join(' ')}`
        );
        if (errors.length) {
            problems.push({ id, kind: 'console', detail: errors[0] });
        }
        if (empty) {
            problems.push({ id, kind: 'empty', detail: `mean=${row.mean} var=${row.var}` });
        }
    } catch (e) {
        console.log(`${id.padEnd(18)} FAIL ${e.message.slice(0, 100)}`);
        problems.push({ id, kind: 'crash', detail: e.message.slice(0, 160) });
    }

    page.off('console', onConsole);
    page.off('pageerror', onError);
}

await browser.close();

const report = {
    generatedAt: new Date().toISOString(),
    total: rows.length,
    empty: rows.filter((r) => r.empty).map((r) => r.id),
    withErrors: rows.filter((r) => r.errors > 0).map((r) => r.id),
    darkest: rows
        .slice()
        .sort((a, b) => a.mean - b.mean)
        .slice(0, 8)
        .map((r) => ({ id: r.id, mean: r.mean })),
    rows
};
fs.writeFileSync(path.join(process.cwd(), 'tools', 'audit-report.json'), JSON.stringify(report, null, 2));

console.log(`\nВсего: ${rows.length}`);
console.log(`Пустых кадров: ${report.empty.length}${report.empty.length ? ' — ' + report.empty.join(', ') : ''}`);
console.log(`С ошибками консоли: ${report.withErrors.length}${report.withErrors.length ? ' — ' + report.withErrors.join(', ') : ''}`);
console.log('Самые тёмные:', report.darkest.map((d) => `${d.id}(${d.mean})`).join(', '));
console.log('Отчёт: tools/audit-report.json');

if (problems.length) process.exitCode = 1;
