/* Замер fps в разных режимах запуска Chrome: старая headless-shell (software)
 * против новой headless (может поднять GPU).
 *
 *   node tools/gputest.mjs jellyfish neon waterfall
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer-core';
import { findChrome, ROOT } from './lib.mjs';

const ids = process.argv.slice(2).length ? process.argv.slice(2) : ['jellyfish'];
const urlFor = (id) => pathToFileURL(path.join(ROOT, 'screensavers', id, 'index.html')).href;

const MODES = [
    { name: 'shell-swiftshader', headless: 'shell', args: [] },
    { name: 'new-headless-gpu', headless: true, args: ['--enable-gpu', '--use-gl=angle', '--enable-unsafe-swiftshader'] },
    { name: 'new-headless-plain', headless: true, args: [] }
];

for (const mode of MODES) {
    let browser;
    try {
        browser = await puppeteer.launch({
            executablePath: findChrome(),
            headless: mode.headless,
            args: ['--no-sandbox', '--disable-gpu-sandbox', '--allow-file-access-from-files', ...mode.args]
        });
    } catch (e) {
        console.log(mode.name + ': не запустился — ' + e.message.slice(0, 60));
        continue;
    }
    const out = [];
    for (const id of ids) {
        const page = await browser.newPage();
        await page.setViewport({ width: 1280, height: 720, deviceScaleFactor: 1 });
        await page.goto(urlFor(id), { waitUntil: 'load', timeout: 25000 });
        await new Promise((r) => setTimeout(r, 800));
        const fps = await page.evaluate(
            () =>
                new Promise((res) => {
                    let n = 0;
                    const t0 = performance.now();
                    function tick() {
                        n++;
                        if (performance.now() - t0 < 2000) requestAnimationFrame(tick);
                        else res(Math.round((n * 1000) / (performance.now() - t0)));
                    }
                    requestAnimationFrame(tick);
                })
        );
        const gpu = await page.evaluate(() => {
            try {
                const c = document.createElement('canvas');
                const gl = c.getContext('webgl');
                if (!gl) return 'нет webgl';
                const d = gl.getExtension('WEBGL_debug_renderer_info');
                return d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'webgl ok';
            } catch (e) {
                return 'ошибка';
            }
        });
        out.push(id + ' ' + fps + ' fps [' + gpu.slice(0, 46) + ']');
        await page.close();
    }
    console.log(mode.name + ':\n  ' + out.join('\n  '));
    await browser.close();
}
