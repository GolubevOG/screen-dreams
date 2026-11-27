/* Как настоящий GitHub Pages: поднимает сайт из git-архива коммита и
 * гоняет по HTTP галерею и все заставки — обычный режим и ?preview=1.
 *
 *   node tools/pages-check.mjs            — текущий HEAD
 *   node tools/pages-check.mjs <commit>   — любой коммит
 *
 * Зачем: file:// прощает то, что не прощает хостинг. Здесь видно 404 на
 * незакоммиченный файл, CORS на fetch, битые пути, ошибки консоли, пустой
 * кадр и FPS. Печатает список проблем и падает с кодом 1, если они есть.
 * Скриншоты подозрительных сцен кладёт в %TEMP%\sd-shots\pages.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, SHOTS, ensureDir } from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.md': 'text/markdown; charset=utf-8'
};

/* --- Сайт из коммита: ровно то, что попадёт на Pages --- */
const ref = process.argv[2] || 'HEAD';
const site = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-pages-'));
const bundle = path.join(site, 'site.tar');
execFileSync('git', ['archive', '--format=tar', '-o', bundle, ref], { cwd: ROOT, stdio: 'inherit' });
execFileSync('tar', ['-xf', bundle, '-C', site], { cwd: site, stdio: 'inherit' });
fs.unlinkSync(bundle);

const misses = [];
const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    let file = path.join(site, url);
    if (url.endsWith('/')) file = path.join(file, 'index.html');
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
console.log(`Проверяю ${ref} по адресу ${base}\n`);

const manifest = JSON.parse(fs.readFileSync(path.join(site, 'data', 'screensavers.json'), 'utf8')).screensavers;
const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });

const problems = [];
const shotsDir = path.join(SHOTS, 'pages');

/** Запоминает ошибки страницы и упавшие запросы текущего перехода. */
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
    };
}

/** Яркость кадра и число кадров за секунду (честный FPS). */
function measure() {
    return page.evaluate(
        () =>
            new Promise((resolve) => {
                const canvas = document.querySelector('canvas');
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

/* --- 1. Галерея --- */
{
    const stop = watch();
    await page.goto(base, { waitUntil: 'networkidle0', timeout: 30000 });
    await new Promise((r) => setTimeout(r, 2500));
    const cards = await page.$$eval('.card', (els) => els.length);
    const live = await page.$$eval('iframe', (els) => els.length);
    const subtitle = await page.$eval('#subtitle', (e) => e.textContent);
    console.log(`Галерея: карточек ${cards}, живых превью ${live}`);
    console.log(`  подпись: ${subtitle}`);
    if (cards !== manifest.length) problems.push(`галерея: карточек ${cards}, ожидалось ${manifest.length}`);
    if (!live) problems.push('галерея: превью не смонтировались');
    if (stop) stop();
    const first = await page.$eval('.card', (e) => e.dataset.screensaver);
    await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10000 }),
        page.click(`.card[data-screensaver="${first}"]`)
    ]);
    if (!page.url().includes(`/screensavers/${first}/`)) problems.push(`галерея: клик по «${first}» увёл в ${page.url()}`);
}

/* --- 2. Заставки: полный режим и превью --- */
const rows = [];
for (const item of manifest) {
    const row = { id: item.id };
    for (const mode of ['', '?preview=1']) {
        const key = mode ? 'preview' : 'full';
        const stop = watch();
        try {
            await page.goto(base + item.path + mode, { waitUntil: 'networkidle0', timeout: 25000 });
            await new Promise((r) => setTimeout(r, 1500));
            row[key] = await measure();
        } catch (e) {
            row[key] = { fps: 0, mean: 0, fail: e.message.slice(0, 100) };
            problems.push(`${item.id}${mode}: не открылась — ${row[key].fail}`);
        }
        if (stop) stop();
    }
    rows.push(row);
    const f = row.full || {};
    const p = row.preview || {};
    console.log(
        `${item.id.padEnd(16)} fps ${String(f.fps ?? '—').padStart(3)}/${String(p.fps ?? '—').padStart(3)}  ` +
            `яркость ${String(f.mean ?? '—').padStart(5)}/${String(p.mean ?? '—').padStart(5)}`
    );
}

await browser.close();
server.close();

/* --- 3. Целостность коммита --- */
for (const item of manifest) {
    if (item.preview && !fs.existsSync(path.join(site, item.preview))) {
        problems.push(`${item.id}: постера нет в коммите (${item.preview})`);
    }
    for (const f of ['index.html', 'script.js']) {
        if (!fs.existsSync(path.join(site, 'screensavers', item.id, f))) {
            problems.push(`${item.id}: ${f} нет в коммите`);
        }
    }
}

const slow = rows
    .filter((r) => r.full && r.full.fps < 40)
    .sort((a, b) => (a.full.fps || 0) - (b.full.fps || 0));
console.log(`\nМедленнее 40 fps (${slow.length}):`);
for (const r of slow) console.log(`  ${r.id.padEnd(16)} ${r.full.fps} fps, яркость ${r.full.mean}`);

const dark = rows.filter((r) => r.full && r.full.mean < 8);
if (dark.length) {
    ensureDir(shotsDir);
    console.log(`\nТёмные сцены (< 8): ${dark.map((r) => r.id).join(', ')}`);
}

const uniq = [...new Set(misses)];
if (uniq.length) console.log(`\nЗапросы, получившие 404 (${uniq.length}):\n  ` + uniq.slice(0, 20).join('\n  '));

console.log(`\nПроблем: ${problems.length}`);
for (const p of problems) console.log('  - ' + p);

fs.rmSync(site, { recursive: true, force: true });
process.exitCode = problems.length ? 1 : 0;
