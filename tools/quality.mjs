/* Метрика качества и интересности скринсейверов.
 *
 *   node tools/quality.mjs              — все сцены, отчёт в tools/quality-report.json
 *   node tools/quality.mjs <id ...>     — только указанные
 *   node tools/quality.mjs --top        — ещё и топ/антитоп по метрикам
 *
 * Формула (0..100 на каждую шкалу, total = 0.55*интерес + 0.45*качество):
 *
 * ИНТЕРЕСНОСТЬ — насколько сцену хочется смотреть (5 признаков):
 *   colors    — число уникальных цветов, 10..400, логарифм (22%)
 *   contrast  — дисперсия яркости, 100..4000 (20%)
 *   motion    — средняя разница двух кадров через ~0.4 с, 0.5..6 (22%)
 *   detail    — средний градиент яркости, 1..12 (21%)
 *   saturation— средняя насыщенность, 0.05..0.6 (15%)
 *
 * КАЧЕСТВО — насколько хорошо сделана (5 признаков):
 *   errors    — 0 ошибок консоли/страницы/шейдера (34%)
 *   fps       — headless FPS, 15..55 (20%)
 *   code      — объём собственного кода сцены, до 220 строк (18%)
 *   fallback  — у GPU-сцены есть Canvas 2D fallback (14%)
 *   meta      — описание/теги/категория в манифесте (14%)
 *
 * Параллельность: 4 страницы одновременно (запас под лимит 5 потоков).
 */
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, launch, urlFor, settle, readCatalog, listDirs } from './lib.mjs';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const showTop = process.argv.includes('--top');
const only = args.length ? args : listDirs();
const manifest = readCatalog();
const byId = new Map(manifest.map((s) => [s.id, s]));
const OUT = path.join(ROOT, 'tools', 'quality-report.json');

/* Одна страница последовательно: параллельные вкладки в headless
 * тормозятся фоновым троттлингом rAF, замер выходит медленнее. */
const browser = await launch();
const pages = [];
{
    const p = await browser.newPage();
    await p.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    pages.push(p);
}

/* Два кадра с интервалом + детализация/насыщенность/движение. */
async function measure(page) {
    return page.evaluate(async () => {
        const canvas = document.querySelector('canvas');
        if (!canvas) return { error: 'нет canvas' };

        function grab() {
            const url = canvas.toDataURL();
            return new Promise((resolve) => {
                const img = new Image();
                img.onload = () => {
                    const w = Math.min(img.width, 640);
                    const h = Math.min(img.height, 360);
                    const scratch = document.createElement('canvas');
                    scratch.width = w;
                    scratch.height = h;
                    const g = scratch.getContext('2d');
                    g.drawImage(img, 0, 0, w, h);
                    resolve({ data: g.getImageData(0, 0, w, h).data, w, h });
                };
                img.onerror = () => resolve(null);
                img.src = url;
            });
        }

        function stats(a, w, h) {
            const n = a.length / 4;
            let sum = 0, sumSq = 0, satSum = 0;
            const seen = new Set();
            const lum = new Float32Array(n);
            for (let i = 0, p = 0; i < a.length; i += 4, p++) {
                const r = a[i], g = a[i + 1], bl = a[i + 2];
                const L = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
                lum[p] = L;
                sum += L;
                sumSq += L * L;
                const mx = Math.max(r, g, bl), mn = Math.min(r, g, bl);
                satSum += mx === 0 ? 0 : (mx - mn) / mx;
                if ((p & 15) === 0) seen.add(((r >> 3) << 10) | ((g >> 3) << 5) | (bl >> 3));
            }
            let grad = 0, gradN = 0;
            for (let y = 1; y < h - 1; y += 2) {
                for (let x = 1; x < w - 1; x += 2) {
                    const p = y * w + x;
                    grad += Math.abs(lum[p] - lum[p + 1]) + Math.abs(lum[p] - lum[p + w]);
                    gradN++;
                }
            }
            const mean = sum / n;
            return {
                mean,
                variance: sumSq / n - mean * mean,
                colors: seen.size,
                saturation: satSum / n,
                detail: grad / gradN,
                lum
            };
        }

        /* 3 кадра с паузой: сцены с периодическими вспышками (фейерверк,
           взрывы) в одну точку времени могут попасть в «тихую» фазу.
           Яркость/цвета/детализация берутся по лучшему кадру, движение —
           среднее между соседними парами. */
        const samples = [];
        for (let k = 0; k < 3; k++) {
            const S = await grab();
            if (!S) return { error: 'пустой кадр' };
            samples.push({ S, st: stats(S.data, S.w, S.h) });
            if (k < 2) await new Promise((r) => setTimeout(r, 350));
        }
        let motion = 0, pairs = 0;
        for (let k = 1; k < samples.length; k++) {
            const a = samples[k - 1].S.data, b = samples[k].S.data;
            const la = samples[k - 1].st.lum, lb = samples[k].st.lum;
            let d = 0;
            for (let p = 0; p < la.length; p++) d += Math.abs(la[p] - lb[p]);
            motion += d / la.length;
            pairs++;
        }
        const best = samples.reduce((x, y) => (y.st.colors > x.st.colors ? y : x));
        return {
            mean: +best.st.mean.toFixed(2),
            variance: +best.st.variance.toFixed(2),
            colors: best.st.colors,
            saturation: +best.st.saturation.toFixed(3),
            motion: +(motion / pairs).toFixed(2),
            detail: +best.st.detail.toFixed(2)
        };
    });
}

function measureFps(page) {
    return page.evaluate(
        () =>
            new Promise((resolve) => {
                let frames = 0;
                const start = performance.now();
                function tick() {
                    frames++;
                    if (performance.now() - start < 600) requestAnimationFrame(tick);
                    else resolve(Math.round((frames * 1000) / (performance.now() - start)));
                }
                requestAnimationFrame(tick);
            })
    );
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const normLog = (v, lo, hi) => clamp01(Math.log10(Math.max(v, 1) / lo) / Math.log10(hi / lo));
const normLin = (v, lo, hi) => clamp01((v - lo) / (hi - lo));

async function scan(page, id) {
    const errors = [];
    const onConsole = (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 140)); };
    const onError = (e) => errors.push(String(e).slice(0, 140));
    page.on('console', onConsole);
    page.on('pageerror', onError);

    const meta = byId.get(id) || {};
    const jsFile = path.join(ROOT, 'screensavers', id, 'script.js');
    const js = fs.existsSync(jsFile) ? fs.readFileSync(jsFile, 'utf8') : '';
    const sceneStart = js.indexOf('/* script.js */');
    const own = sceneStart >= 0 ? js.slice(sceneStart + 15) : js;
    const isGPU = /gpu:\s*true/.test(own);
    const hasFallback = /drawFallback/.test(own);
    const ownLines = own.split('\n').filter((l) => l.trim()).length;

    let stats = {};
    let fps = 0;
    try {
        await page.goto(urlFor(id), { waitUntil: 'load', timeout: 20000 });
        await settle(page, 900);
        stats = await measure(page);
        fps = await measureFps(page);
    } catch (e) {
        errors.push('crash: ' + e.message.slice(0, 120));
    }

    page.off('console', onConsole);
    page.off('pageerror', onError);

    const colorsN = normLog(stats.colors || 0, 10, 400);
    const contrastN = normLin(stats.variance || 0, 100, 4000);
    const motionN = normLin(stats.motion || 0, 0.5, 6);
    const detailN = normLin(stats.detail || 0, 1, 12);
    const satN = normLin(stats.saturation || 0, 0.05, 0.6);
    const interesting = Math.round(
        (colorsN * 0.22 + contrastN * 0.2 + motionN * 0.22 + detailN * 0.21 + satN * 0.15) * 100
    );

    const noErrors = errors.length ? 0 : 1;
    const fpsScore = normLin(fps, 15, 55);
    const codeScore = clamp01(ownLines / 220);
    const fallbackScore = isGPU ? (hasFallback ? 1 : 0.3) : 1;
    const metaScore = meta.description && meta.tags && meta.tags.length ? 1 : 0;
    const quality = Math.round(
        (noErrors * 0.34 + fpsScore * 0.2 + codeScore * 0.18 + fallbackScore * 0.14 + metaScore * 0.14) * 100
    );

    return {
        id,
        technology: meta.technology || '?',
        gpu: isGPU,
        mean: stats.mean || 0,
        variance: stats.variance || 0,
        colors: stats.colors || 0,
        saturation: stats.saturation || 0,
        motion: stats.motion || 0,
        detail: stats.detail || 0,
        fps,
        ownLines,
        fallback: hasFallback,
        errors: errors.length,
        interesting,
        quality,
        total: Math.round(interesting * 0.55 + quality * 0.45)
    };
}

const rows = new Array(only.length);
let next = 0;
let done = 0;

async function worker(page) {
    while (true) {
        const i = next++;
        if (i >= only.length) return;
        rows[i] = await scan(page, only[i]);
        done++;
        if (done % 20 === 0) {
            console.log(`... ${done}/${only.length}`);
            // Промежуточная запись в отдельный файл, чтобы не затереть
            // итоговый отчёт, в который подмешиваются прошлые партии.
            fs.writeFileSync(
                path.join(ROOT, 'tools', 'quality-partial.json'),
                JSON.stringify({ generatedAt: new Date().toISOString(), partial: true, total: done, rows: rows.filter(Boolean) }, null, 2)
            );
        }
    }
}

await Promise.all(pages.map((p) => worker(p)));

/* headless browser.close() зависает на ~20 с (SwiftShader-потоки) —
 * не ждём его, выходим сразу после записи отчёта. */
try { browser.process()?.kill(); } catch (e) { /* уже мёртв */ }

rows.sort((a, b) => a.id.localeCompare(b.id));
const scanned = rows.slice();

/* В режиме подмножества (id ...) подмешиваем результаты в существующий отчёт:
 * так полный скан можно гонять частями. При пустом списке — начинаем заново. */
if (only.length && only.length < listDirs().length && fs.existsSync(OUT)) {
    try {
        const prev = JSON.parse(fs.readFileSync(OUT, 'utf8'));
        if (prev && Array.isArray(prev.rows)) {
            const map = new Map(prev.rows.map((r) => [r.id, r]));
            for (const r of rows) map.set(r.id, r);
            const merged = [...map.values()].sort((a, b) => a.id.localeCompare(b.id));
            rows.length = 0;
            rows.push(...merged);
        }
    } catch (e) { /* битый отчёт — просто перезапишем */ }
}

const report = {
    generatedAt: new Date().toISOString(),
    total: rows.length,
    avgInteresting: +(rows.reduce((s, r) => s + r.interesting, 0) / rows.length).toFixed(1),
    avgQuality: +(rows.reduce((s, r) => s + r.quality, 0) / rows.length).toFixed(1),
    avgTotal: +(rows.reduce((s, r) => s + r.total, 0) / rows.length).toFixed(1),
    rows
};
fs.writeFileSync(OUT, JSON.stringify(report, null, 2));

for (const r of scanned) {
    const flags = [];
    if (r.errors) flags.push('ОШИБКИ(' + r.errors + ')');
    if (r.interesting < 30) flags.push('скучно');
    if (r.quality < 50) flags.push('низкое качество');
    console.log(
        `${r.id.padEnd(18)} интерес=${String(r.interesting).padStart(3)} ` +
            `качество=${String(r.quality).padStart(3)} ` +
            `цвета=${String(r.colors).padStart(4)} контраст=${String(r.variance).padStart(7)} ` +
            `движ=${String(r.motion).padStart(5)} детал=${String(r.detail).padStart(5)} ` +
            `fps=${String(r.fps).padStart(3)} ${flags.join(' ')}`
    );
}

console.log(
    `\nВсего: ${rows.length} · интересность ${report.avgInteresting} · качество ${report.avgQuality} · итог ${report.avgTotal}`
);
console.log('Отчёт: tools/quality-report.json');

if (showTop) {
    const by = (key) => rows.slice().sort((a, b) => b[key] - a[key]);
    console.log('\nТоп-10 по интересности:');
    for (const r of by('interesting').slice(0, 10)) console.log(`  ${r.interesting} ${r.id}`);
    console.log('\nТоп-10 по качеству:');
    for (const r of by('quality').slice(0, 10)) console.log(`  ${r.quality} ${r.id}`);
    console.log('\nХудшие-10 по интересности:');
    for (const r of by('interesting').slice(-10)) console.log(`  ${r.interesting} ${r.id}`);
}

process.exit(0);
