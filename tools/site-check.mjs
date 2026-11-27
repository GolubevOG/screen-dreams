/* Проверка уже собранного сайта (папка tools/deploy.mjs) по HTTP.
 *
 *   node tools/site-check.mjs <папка сайта>
 *
 * Гоняет галерею и все заставки, включая режим ?preview=1. Список заставок
 * берётся из data/screensavers.json внутри папки — то есть проверяется
 * именно то, что уедет на сервер. Печатает проблемы и падает с кодом 1.
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { launch } from './lib.mjs';

const site = path.resolve(process.argv[2] || '');
if (!fs.existsSync(path.join(site, 'index.html'))) {
    console.error('Не папка сайта: ' + site);
    process.exit(1);
}

const TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.md': 'text/markdown; charset=utf-8'
};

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

const manifest = JSON.parse(fs.readFileSync(path.join(site, 'data', 'screensavers.json'), 'utf8')).screensavers;
const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });

const problems = [];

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

/* Галерея */
{
    const stop = watch();
    await page.goto(base, { waitUntil: 'networkidle0', timeout: 30000 });
    await new Promise((r) => setTimeout(r, 2500));
    const cards = await page.$$eval('.card', (els) => els.length);
    const live = await page.$$eval('iframe', (els) => els.length);
    console.log(`Галерея: карточек ${cards}, живых превью ${live}`);
    if (cards !== manifest.length) problems.push(`галерея: карточек ${cards}, ожидалось ${manifest.length}`);
    if (!live) problems.push('галерея: превью не смонтировались');
    stop();
}

const slow = [];
for (const item of manifest) {
    const row = { id: item.id };
    for (const mode of ['', '?preview=1']) {
        const stop = watch();
        try {
            await page.goto(base + item.path + mode, { waitUntil: 'networkidle0', timeout: 25000 });
            await new Promise((r) => setTimeout(r, 1200));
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

const uniq = [...new Set(misses)];
if (uniq.length) console.log(`\n404 (${uniq.length}):\n  ` + uniq.slice(0, 20).join('\n  '));
if (slow.length) console.log(`\nМедленнее 40 fps: ${slow.join(', ')}`);
console.log(`\nПроблем: ${problems.length}`);
for (const p of problems) console.log('  - ' + p);
process.exitCode = problems.length ? 1 : 0;
