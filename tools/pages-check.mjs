/* Проверка сайта «как на GitHub Pages» по HTTP.
 *
 *   node tools/pages-check.mjs               — сайт из коммита HEAD, все сцены
 *   node tools/pages-check.mjs <коммит>      — любой коммит
 *   node tools/pages-check.mjs <папка>       — уже собранный сайт
 *   node tools/pages-check.mjs --only andromeda galaxy  — отдельные сцены
 *
 * Всё запускается строго по одной сцене за раз: ошибки консоли и упавшие
 * запросы перепутываются, если открывать их пачкой.
 *
 * Поднимает корень репозитория по HTTP и проходит галерею и все заставки,
 * включая режим ?preview=1. Видно то, чего не видно по file://: 404 на
 * ресурсы, CORS на fetch, битые пути, ошибки консоли, пустой кадр, FPS.
 * Если Jekyll на хостинге выбрасывает файлы с «_», запусти с флагом
 * --jekyll — тогда такие пути имитируются как 404.
 *
 * Печатает проблемы и падает с кодом 1, если они есть.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launch } from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const jekyll = args.includes('--jekyll');
const onlyAt = args.indexOf('--only');
const only = onlyAt === -1 ? [] : args.slice(onlyAt + 1).filter((a) => !a.startsWith('--'));
const target = args.filter((a, i) => !a.startsWith('--') && (onlyAt === -1 || i < onlyAt))[0];

const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.md': 'text/markdown; charset=utf-8'
};

/* Источник: папка, а иначе — архив коммита во временную папку */
let site = ROOT;
let temp = '';
if (target && fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    site = path.resolve(target);
} else {
    const ref = target || 'HEAD';
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-pages-'));
    const bundle = path.join(temp, 'site.tar');
    execFileSync('git', ['archive', '--format=tar', '-o', bundle, ref], { cwd: ROOT, stdio: 'inherit' });
    execFileSync('tar', ['-xf', bundle, '-C', temp], { cwd: temp, stdio: 'inherit' });
    fs.unlinkSync(bundle);
    site = temp;
}
console.log(`Сайт: ${site}${jekyll ? ' (режим Jekyll: пути с «_» не отдаются)' : ''}\n`);

const misses = [];
const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    let file = path.join(site, url);
    if (url.endsWith('/')) file = path.join(file, 'index.html');
    /* Jekyll выкидывает любой сегмент пути, начинающийся с «_» */
    const dropped = url.split('/').some((seg) => seg.startsWith('_'));
    if (jekyll && dropped) file = path.join(site, '__jekyll_dropped__');
    if (!file.startsWith(site) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        misses.push(url);
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404');
        return;
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/`;

const manifest = JSON.parse(fs.readFileSync(path.join(site, 'data', 'screensavers.json'), 'utf8')).screensavers;
const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });

const problems = [];

/** Копит ошибки консоли и упавшие запросы до конца перехода. */
function watch() {
    const bag = { errors: [], failed: [] };
    const onReq = (r) => {
        const f = r.failure();
        if (f && f.errorText !== 'net::ERR_ABORTED') bag.failed.push(r.url().replace(base, '') + ' — ' + f.errorText);
    };
    const onConsole = (m) => {
        if (m.type() === 'error') bag.errors.push(m.text().slice(0, 160));
    };
    const onError = (e) => bag.errors.push(String(e).slice(0, 160));
    page.on('requestfailed', onReq);
    page.on('console', onConsole);
    page.on('pageerror', onError);
    return () => {
        page.off('requestfailed', onReq);
        page.off('console', onConsole);
        page.off('pageerror', onError);
        for (const e of bag.errors) problems.push(e);
        for (const f of bag.failed) problems.push(f);
    };
}

/** Яркость кадра и число кадров за секунду. */
function measure() {
    return page.evaluate(
        () =>
            new Promise((resolve) => {
                const canvas = document.querySelector('canvas');
                if (!canvas) return resolve({ fps: 0, mean: 0 });
                const scratch = document.createElement('canvas');
                scratch.width = 320;
                scratch.height = 180;
                const g = scratch.getContext('2d');
                let frames = 0;
                const t0 = performance.now();
                function tick() {
                    frames++;
                    if (performance.now() - t0 < 1000) {
                        requestAnimationFrame(tick);
                        return;
                    }
                    g.drawImage(canvas, 0, 0, 320, 180);
                    const d = g.getImageData(0, 0, 320, 180).data;
                    let sum = 0;
                    for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
                    resolve({ fps: frames, mean: +(sum / (d.length / 4)).toFixed(1) });
                }
                requestAnimationFrame(tick);
            })
    );
}

/* 1. Галерея */
if (!only.length) {
    /* Папка, отданная напрямую, — это рабочее дерево, а не коммит */
    const fromCommit = !!temp;
    const stop = watch();
    await page.goto(base, { waitUntil: 'networkidle0', timeout: 40000 });
    await page.waitForSelector('#build', { timeout: 15000 }).catch(() => {});
    const cards = await page.$$eval('.card', (els) => els.length);
    /* Живые превью в обычном режиме монтируются по наведению. Для проверки
     * включаем режим «Живые» кнопкой и ждём, пока появятся iframe. */
    const liveBtn = await page.$('#liveBtn');
    if (liveBtn) {
        await liveBtn.click();
        await new Promise((r) => setTimeout(r, 2500));
    }
    const live = await page.$$eval('iframe', (els) => els.length);
    const build = await page.$eval('#build', (e) => e.textContent).catch(() => '');
    console.log(`Галерея: карточек ${cards}, живых превью ${live}`);
    if (!build) {
        console.log('  сборка из коммита, подвала с версией ещё нет');
    } else {
        console.log(`  подпись сборки: ${build}`);
        if (!/^v\d+\.\d+\.\d+ · обновлено \d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(build)) {
            problems.push('галерея: в подвале нет версии и даты обновления');
        }
    }
    if (cards !== manifest.length) problems.push(`галерея: карточек ${cards}, ожидалось ${manifest.length}`);
    if (!live) problems.push('галерея: превью не смонтировались');
    stop();
}

/* 2. Заставки: полный режим и превью */
const slow = [];
for (const item of manifest.filter((s) => !only.length || only.includes(s.id))) {
    const row = { id: item.id };
    for (const mode of ['', '?preview=1']) {
        const stop = watch();
        try {
            /* domcontentloaded не ждёт долгую отрисовку: иначе медленная сцена
             * висит до таймаута и путается с реальной ошибкой */
            await page.goto(base + item.path + mode, { waitUntil: 'domcontentloaded', timeout: 25000 });
            await new Promise((r) => setTimeout(r, 2500));
            row[mode ? 'preview' : 'full'] = await measure();
        } catch (e) {
            problems.push(`${item.id}${mode}: не открылась — ${e.message.slice(0, 100)}`);
        }
        stop();
    }
    const full = row.full || {};
    console.log(`${item.id.padEnd(16)} fps ${String(full.fps ?? '—').padStart(3)}  яркость ${String(full.mean ?? '—').padStart(5)}`);
    if (!full.mean) problems.push(`${item.id}: пустой кадр`);
    if (full.fps < 40) slow.push(`${item.id} (${full.fps} fps)`);
}

await browser.close();
server.close();
if (temp) fs.rmSync(temp, { recursive: true, force: true });

const uniq = [...new Set(misses)];
if (uniq.length) console.log(`\n404 (${uniq.length}):\n  ` + uniq.slice(0, 20).join('\n  '));
if (slow.length) console.log(`\nМедленнее 40 fps: ${slow.join(', ')}`);
console.log(`\nПроблем: ${problems.length}`);
for (const p of problems) console.log('  - ' + p);
process.exitCode = problems.length ? 1 : 0;
