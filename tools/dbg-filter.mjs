/* Диагностика подмены filter: печатает состояние после установки blur. */
import { launch, urlFor } from './lib.mjs';

const id = process.argv[2] || 'jellyfish';
const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
page.on('pageerror', (e) => console.log('pageerror: ' + e.message));
await page.goto(urlFor(id), { waitUntil: 'load' });
await new Promise((r) => setTimeout(r, 600));
const info = await page.evaluate(() => {
    const c = document.querySelector('canvas');
    const ctx = c.getContext('2d');
    const before = ctx.filter;
    ctx.filter = 'blur(20px)';
    const after = ctx.filter;
    ctx.filter = 'none';
    return {
        hasSS: typeof window.SS,
        before,
        after,
        drawImagePatched: CanvasRenderingContext2D.prototype.drawImage.toString().slice(0, 60),
        filterDescFromProto: Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, 'filter') ? 'own' : 'inherited'
    };
});
console.log(JSON.stringify(info, null, 2));
await browser.close();
