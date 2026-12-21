/* Проверка: работают ли GPU-сцены НА САМОМ GPU (а не в fallback).
 * Метод: подменяем CanvasRenderingContext2D.fillRect до загрузки страницы.
 * Если сцена на GPU — fillRect не вызывается вообще; если fallback —
 * вызывается и мы это ловим. */
import { launch, urlFor } from './lib.mjs';

const ids = process.argv.slice(2);
const browser = await launch();

for (const id of ids) {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
    await page.evaluateOnNewDocument(`
        (() => {
            const proto = CanvasRenderingContext2D.prototype;
            window.__c2Calls = { fillRect: 0, fill: 0, stroke: 0, drawImage: 0, putImageData: 0 };
            for (const name of Object.keys(window.__c2Calls)) {
                const orig = proto[name];
                if (!orig) continue;
                proto[name] = function (...args) {
                    window.__c2Calls[name]++;
                    return orig.apply(this, args);
                };
            }
        })();
    `);
    await page.goto(urlFor(id), { waitUntil: 'load', timeout: 25000 });
    await new Promise((r) => setTimeout(r, 2500));
    const out = await page.evaluate(() => ({
        calls: window.__c2Calls,
        gpuErr: window.__sdShaderError || null
    }));
    const total = Object.values(out.calls).reduce((a, b) => a + b, 0);
    const verdict = total === 0 ? 'GPU' : 'FALLBACK';
    console.log(
        id.padEnd(14) + verdict.padEnd(10) +
        'c2-вызовы: ' + JSON.stringify(out.calls) +
        (out.gpuErr ? '  ОШИБКА SHADER: ' + out.gpuErr.slice(0, 100) : '')
    );
    await page.close();
}
await browser.close();