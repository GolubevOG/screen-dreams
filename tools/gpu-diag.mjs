/* Диагностика: что именно ломает initGPU в конкретной сцене.
 * Ловит все ошибки страницы и печатает их. */
import { launch, urlFor } from './lib.mjs';

const id = process.argv[2];
const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });

const logs = [];
page.on('console', (m) => logs.push('[console.' + m.type() + '] ' + m.text().slice(0, 300)));
page.on('pageerror', (e) => logs.push('[pageerror] ' + (e.message || String(e)).slice(0, 300)));

await page.goto(urlFor(id), { waitUntil: 'load', timeout: 25000 });
await new Promise((r) => setTimeout(r, 3000));

const diag = await page.evaluate(() => ({
    hasSS: !!window.SS,
    hasSSgpu: !!(window.SS && window.SS.gpu),
    supported: window.SS && window.SS.gpu ? window.SS.gpu.supported() : null,
    shaderErr: window.__sdShaderError || null,
    hasGPU: !!window.SSGPU
}));

console.log('Диагностика ' + id + ':');
console.log(JSON.stringify(diag, null, 2));
console.log('Логи страницы:');
for (const l of logs.slice(0, 20)) console.log('  ' + l);
await browser.close();