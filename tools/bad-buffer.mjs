/* Ловит ВСЕ createBuffer со стеком — чтобы найти источник 0x8C. */
import { launch, urlFor } from './lib.mjs';

const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });

await page.evaluateOnNewDocument(`
    (() => {
        const orig = GPUDevice.prototype.createBuffer;
        GPUDevice.prototype.createBuffer = function (desc) {
            const u = desc.usage;
            if (u & 0x0C) {
                console.log('BAD_BUFFER 0x' + u.toString(16) + ' sz=' + desc.size);
                console.log(new Error().stack);
            }
            return orig.call(this, desc);
        };
    })();
`);

page.on('console', (m) => {
    const t = m.text();
    if (t.startsWith('BAD_BUFFER') || t.includes('at ')) console.log('[c]', t.slice(0, 400));
});

await page.goto(urlFor('voronoi'), { waitUntil: 'load', timeout: 25000 });
await new Promise((r) => setTimeout(r, 3000));
await browser.close();