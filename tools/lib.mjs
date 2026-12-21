import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');
export const SHOTS = path.join(process.env.TEMP || '/tmp', 'sd-shots');
export const POSTERS = path.join(ROOT, 'images', 'previews');

const CHROME_CANDIDATES = [
    path.join(process.env.LOCALAPPDATA || '', 'ms-playwright/chromium-1228/chrome-win64/chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'ms-playwright/chromium-1223/chrome-win64/chrome.exe'),
    process.env.CHROME_PATH || ''
];

export function findChrome() {
    for (const c of CHROME_CANDIDATES) {
        if (c && fs.existsSync(c)) return c;
    }
    throw new Error('Не найден Chrome. Задай CHROME_PATH.');
}

export async function launch() {
    return puppeteer.launch({
        executablePath: findChrome(),
        headless: 'shell',
        args: ['--allow-file-access-from-files', '--disable-gpu-sandbox', '--no-sandbox']
    });
}

export function readCatalog() {
    const file = path.join(ROOT, 'data', 'screensavers.json');
    return JSON.parse(fs.readFileSync(file, 'utf8')).screensavers;
}

export function listDirs() {
    return fs
        .readdirSync(path.join(ROOT, 'screensavers'), { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
        .map((d) => d.name)
        .sort();
}

export function urlFor(id, query = '') {
    const file = path.join(ROOT, 'screensavers', id, 'index.html');
    return pathToFileURL(file).href + query;
}

/** Ждёт, пока сцена отрисуется: 2.5 с виртуального времени + кадры. */
export async function settle(page, ms = 2500) {
    await page.evaluate(
        (wait) =>
            new Promise((resolve) => {
                const start = performance.now();
                function tick() {
                    if (performance.now() - start >= wait) resolve();
                    else requestAnimationFrame(tick);
                }
                requestAnimationFrame(tick);
            }),
        ms
    );
}

/** Средняя яркость, дисперсия и число цветов — для проверки «не пустой ли кадр».
 *  ВАЖНО: для GPU-сцен drawImage(canvas) в headless возвращает пустой кадр
 *  (composited canvas не читается через 2D). Читаем через toDataURL + Image:
 *  этот путь отдаёт реальные пиксели WebGPU-рендера. */
export async function frameStats(page) {
    return page.evaluate(() => {
        const canvas = document.querySelector('canvas');
        if (!canvas) return { error: 'нет canvas' };
        let url;
        try {
            url = canvas.toDataURL();
        } catch (e) {
            return { error: 'toDataURL: ' + e.message };
        }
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
                const d = g.getImageData(0, 0, w, h).data;
                let sum = 0;
                let sumSq = 0;
                const seen = new Set();
                const n = w * h;
                for (let i = 0; i < d.length; i += 4) {
                    const lum = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
                    sum += lum;
                    sumSq += lum * lum;
                    if (i % 64 === 0) seen.add((d[i] >> 3) << 10 | (d[i + 1] >> 3) << 5 | (d[i + 2] >> 3));
                }
                const mean = sum / n;
                resolve({
                    mean: +mean.toFixed(2),
                    variance: +(sumSq / n - mean * mean).toFixed(2),
                    colors: seen.size
                });
            };
            img.onerror = () => resolve({ error: 'img onerror' });
            img.src = url;
        });
    });
}

export function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}

/** Сохраняет canvas как PNG через toDataURL — работает для WebGPU-сцен,
 *  где page.screenshot в headless отдаёт чёрный кадр (composited canvas
 *  не читается через 2D). Возвращает true, если записали непустой файл. */
export async function captureCanvas(page, filePath) {
    const dataUrl = await page.evaluate(() => {
        const canvas = document.querySelector('canvas');
        if (!canvas) return null;
        try {
            return canvas.toDataURL('image/png');
        } catch (e) {
            return null;
        }
    });
    if (!dataUrl) return false;
    const b64 = dataUrl.split(',')[1];
    if (!b64) return false;
    fs.writeFileSync(filePath, Buffer.from(b64, 'base64'));
    return true;
}
