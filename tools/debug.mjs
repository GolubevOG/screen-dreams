import { launch, urlFor, settle, frameStats } from './lib.mjs';

const id = process.argv[2] || 'aurora';
const browser = await launch();
const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
page.on('console', (m) => console.log('[' + m.type() + ']', m.text()));
page.on('pageerror', (e) => console.log('[pageerror]', e.message, '\n', e.stack));
await page.goto(urlFor(id), { waitUntil: 'load' });
await settle(page, 2000);
console.log(await frameStats(page));
console.log('t =', await page.evaluate(() => (window.SS && document.title) || 'нет SS'));
await browser.close();
