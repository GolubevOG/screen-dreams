/* kit.js */
/* Screen Dreams — общий рантайм заставок.
 *
 * Любая заставка подключается так:
 *   <canvas id="canvas"></canvas>
 *   <script src="../_shared/kit.js"></script>
 *   <script src="script.js"></script>
 *
 * В script.js:
 *   SS.start({
 *     init(s) { ... },   // вызывается при старте и при каждом resize
 *     frame(s) { ... }   // вызывается каждый кадр, s.t — секунды, s.dt — шаг
 *   });
 *
 * Что даёт kit:
 *  - canvas с учётом devicePixelRatio (не мыло на retina/4K)
 *  - время в секундах вместо счётчика кадров (одинаковая скорость на любом FPS)
 *  - авто-пауза, когда вкладка скрыта
 *  - режим ?preview=1 → без контролов, ограничение кадров
 *  - адаптивное понижение качества, если не тянет
 *  - общие утилиты: случайные числа с сидом, шум, палитры, свечение, виньетка
 *  - контролы «Назад» / «Полный экран», Escape, watermark — вставляются сами
 */
(function () {
    'use strict';

    const DPR_CAP = 2;
    const PREVIEW_FPS = 30;

    /* ------------------------------------------------------------------ */
    /* Утилиты                                                             */
    /* ------------------------------------------------------------------ */

    const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
    const lerp = (a, b, t) => a + (b - a) * t;
    const smoothstep = (t) => {
        const x = clamp(t, 0, 1);
        return x * x * (3 - 2 * x);
    };
    const TAU = Math.PI * 2;

    /** Генератор псевдослучайных чисел с сидом (mulberry32). */
    function rng(seed) {
        let a = seed >>> 0;
        return function () {
            a = (a + 0x6d2b79f5) >>> 0;
            let t = a;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    /** Двумерный value-noise с плавной интерполяцией. Возвращает 0..1. */
    function makeNoise(seed) {
        const random = rng(seed);
        const size = 256;
        const table = new Float32Array(size * size);
        for (let i = 0; i < table.length; i++) table[i] = random();

        const at = (x, y) => table[((y & 255) << 8) + (x & 255)];

        function noise2(x, y) {
            const xi = Math.floor(x);
            const yi = Math.floor(y);
            const xf = smoothstep(x - xi);
            const yf = smoothstep(y - yi);
            const a = at(xi, yi);
            const b = at(xi + 1, yi);
            const c = at(xi, yi + 1);
            const d = at(xi + 1, yi + 1);
            return lerp(lerp(a, b, xf), lerp(c, d, xf), yf);
        }

        /** Фрактальный шум из нескольких октав. */
        noise2.fbm = function (x, y, octaves, lacunarity, gain) {
            let amp = 1;
            let freq = 1;
            let sum = 0;
            let norm = 0;
            const oct = octaves || 4;
            for (let i = 0; i < oct; i++) {
                sum += noise2(x * freq, y * freq) * amp;
                norm += amp;
                amp *= gain === undefined ? 0.5 : gain;
                freq *= lacunarity === undefined ? 2 : lacunarity;
            }
            return sum / norm;
        };

        return noise2;
    }

    const hsl = (h, s, l, a) =>
        a === undefined
            ? 'hsl(' + h + ',' + s + '%,' + l + '%)'
            : 'hsla(' + h + ',' + s + '%,' + l + '%,' + a + ')';

    /** Мягкое радиальное свечение. Аддитивное — само переключает режим. */
    function glow(ctx, x, y, radius, color, alpha) {
        if (radius <= 0) return;
        const prev = ctx.globalCompositeOperation;
        ctx.globalCompositeOperation = 'lighter';
        const grad = ctx.createRadialGradient(x, y, 0, x, y, radius);
        grad.addColorStop(0, color);
        grad.addColorStop(1, 'transparent');
        ctx.globalAlpha = alpha === undefined ? 1 : alpha;
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, TAU);
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = prev;
    }

    /** Затемнение по краям экрана — добавляет глубину плоским сценам. */
    function vignette(ctx, w, h, strength, color) {
        const s = strength === undefined ? 0.75 : strength;
        const grad = ctx.createRadialGradient(
            w * 0.5, h * 0.5, Math.min(w, h) * 0.25,
            w * 0.5, h * 0.5, Math.hypot(w, h) * 0.75
        );
        grad.addColorStop(0, 'transparent');
        grad.addColorStop(1, color || 'rgba(0,0,0,' + s + ')');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
    }

    /** Готовые гармоничные палитры: массив [h, s, l]. */
    const PALETTES = {
        aurora: [[160, 90, 60], [190, 95, 62], [285, 70, 66], [140, 85, 55]],
        fire: [[8, 95, 60], [28, 100, 60], [45, 100, 65], [350, 90, 55]],
        ocean: [[200, 85, 55], [215, 80, 45], [185, 90, 62], [240, 60, 60]],
        neon: [[300, 100, 65], [195, 100, 60], [120, 100, 60], [55, 100, 62]],
        gold: [[42, 95, 62], [30, 90, 55], [52, 100, 70], [20, 80, 50]],
        mono: [[210, 25, 70], [210, 20, 55], [210, 15, 40], [210, 30, 80]],
        candy: [[330, 95, 68], [280, 85, 70], [200, 95, 68], [45, 100, 70]]
    };

    /** Палитра → массив CSS-цветов с сидом для выбора. */
    function paletteToColors(name, alpha) {
        const p = PALETTES[name] || PALETTES.aurora;
        return p.map((c) => hsl(c[0], c[1], c[2], alpha));
    }

    /* ------------------------------------------------------------------ */
    /* Разметка контролов                                                  */
    /* ------------------------------------------------------------------ */

    function injectChrome(isPreview, title) {
        if (isPreview) {
            document.body.classList.add('ss-preview');
            return;
        }
        const style = document.createElement('style');
        style.textContent =
            '.sd-controls{position:fixed;top:18px;left:18px;right:18px;display:flex;' +
            'justify-content:space-between;align-items:center;z-index:100;opacity:0;' +
            'transition:opacity .35s ease;pointer-events:none;font-family:system-ui,sans-serif}' +
            'body:hover .sd-controls{opacity:1;pointer-events:auto}' +
            '.sd-btn{background:rgba(255,255,255,.08);color:#fff;padding:10px 18px;border:1px solid rgba(255,255,255,.14);' +
            'border-radius:9px;cursor:pointer;font-size:13px;letter-spacing:.02em;text-decoration:none;' +
            'backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);transition:background .2s,border-color .2s}' +
            '.sd-btn:hover{background:rgba(255,255,255,.18);border-color:rgba(255,255,255,.35)}' +
            '.sd-title{color:rgba(255,255,255,.35);font-size:12px;letter-spacing:.18em;text-transform:uppercase}' +
            '.sd-mark{position:fixed;bottom:16px;right:20px;color:rgba(255,255,255,.18);font-size:12px;' +
            'font-family:ui-monospace,monospace;z-index:100;pointer-events:none;letter-spacing:.08em}';
        document.head.appendChild(style);

        const box = document.createElement('div');
        box.className = 'sd-controls';
        box.innerHTML =
            '<a class="sd-btn" href="../../index.html">&#8592; К галерее</a>' +
            '<span class="sd-title">' + (title || '') + '</span>' +
            '<button class="sd-btn" id="sdFullscreen">&#9974; Полный экран</button>';
        document.body.appendChild(box);

        const mark = document.createElement('div');
        mark.className = 'sd-mark';
        mark.textContent = 'GolubevOG';
        document.body.appendChild(mark);

        const btn = box.querySelector('#sdFullscreen');
        btn.addEventListener('click', () => SS.toggleFullscreen());
    }

    function toggleFullscreen() {
        if (!document.fullscreenElement) {
            const el = document.documentElement;
            const req = el.requestFullscreen || el.webkitRequestFullscreen;
            if (req) req.call(el);
        } else {
            const exit = document.exitFullscreen || document.webkitExitFullscreen;
            if (exit) exit.call(document);
        }
    }

    /* ------------------------------------------------------------------ */
    /* Рантайм                                                             */
    /* ------------------------------------------------------------------ */

    function start(config) {
        const params = new URLSearchParams(location.search);
        const isPreview = params.get('preview') === '1';

        const canvas = document.getElementById('canvas') || document.querySelector('canvas');
        if (!canvas) throw new Error('kit.js: не найден <canvas id="canvas">');
        const ctx = canvas.getContext('2d', { alpha: false });

        const s = {
            canvas: canvas,
            ctx: ctx,
            w: 0,
            h: 0,
            dpr: 1,
            t: 0,
            dt: 0,
            frameCount: 0,
            isPreview: isPreview,
            quality: 1,
            random: rng(Date.now() & 0xffffffff)
        };

        /* Размеры и DPR */
        let firstResize = true;
        function resize() {
            const cssW = window.innerWidth;
            const cssH = window.innerHeight;
            const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP) * s.quality;
            canvas.width = Math.round(cssW * dpr);
            canvas.height = Math.round(cssH * dpr);
            canvas.style.width = cssW + 'px';
            canvas.style.height = cssH + 'px';
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            s.w = cssW;
            s.h = cssH;
            s.dpr = dpr;
            if (config.init) config.init.call(config, s, firstResize);
            firstResize = false;
        }

        let resizeTimer = 0;
        window.addEventListener('resize', () => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(resize, 120);
        });

        /* Цикл */
        const minDt = 1 / 240;
        const maxDt = 1 / 20;
        const frameGate = isPreview ? 1000 / PREVIEW_FPS : 0;
        let lastTime = 0;
        let gateAcc = 0;
        let rafId = 0;
        let running = false;
        let slowFrames = 0;

        function loop(now) {
            if (!running) return;
            const raw = lastTime ? (now - lastTime) / 1000 : 1 / 60;
            lastTime = now;

            if (frameGate) {
                gateAcc += raw * 1000;
                if (gateAcc < frameGate) {
                    rafId = requestAnimationFrame(loop);
                    return;
                }
                gateAcc = 0;
            }

            const dt = clamp(raw, minDt, maxDt);
            s.dt = dt;
            s.t += isPreview ? dt * 0.6 : dt;
            s.frameCount++;

            if (config.frame) config.frame.call(config, s);

            // Адаптивное качество: если стабильно тормозит — снижаем DPR
            if (raw > 1 / 28) {
                slowFrames++;
                if (slowFrames > 90 && s.quality > 0.55) {
                    s.quality = Math.max(0.55, s.quality - 0.25);
                    slowFrames = 0;
                    resize();
                }
            } else if (slowFrames > 0) {
                slowFrames--;
            }

            rafId = requestAnimationFrame(loop);
        }

        function play() {
            if (running) return;
            running = true;
            lastTime = 0;
            rafId = requestAnimationFrame(loop);
        }

        function pause() {
            running = false;
            cancelAnimationFrame(rafId);
        }

        document.addEventListener('visibilitychange', () => {
            if (document.hidden) pause();
            else play();
        });

        /* Escape: сначала выход из фуллскрина, потом назад в галерею */
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                if (document.fullscreenElement) {
                    const exit = document.exitFullscreen || document.webkitExitFullscreen;
                    if (exit) exit.call(document);
                } else {
                    window.location.href = '../../index.html';
                }
            }
            if (config.onKey) config.onKey(e, s);
        });

        if (config.onPointer !== false) {
            const send = (type) => (e) => {
                if (!config[type]) return;
                const rect = canvas.getBoundingClientRect();
                config[type].call(config, {
                    x: e.clientX - rect.left,
                    y: e.clientY - rect.top,
                    nx: (e.clientX - rect.left) / s.w,
                    ny: (e.clientY - rect.top) / s.h
                }, s);
            };
            canvas.addEventListener('pointermove', send('onPointerMove'));
            canvas.addEventListener('pointerdown', send('onPointerDown'));
            canvas.addEventListener('pointerup', send('onPointerUp'));
        }

        injectChrome(isPreview, config.title || document.title);
        document.title = config.title || document.title;

        resize();
        play();
        return s;
    }

    window.SS = {
        start: start,
        toggleFullscreen: toggleFullscreen,
        clamp: clamp,
        lerp: lerp,
        smoothstep: smoothstep,
        TAU: TAU,
        rng: rng,
        makeNoise: makeNoise,
        hsl: hsl,
        glow: glow,
        vignette: vignette,
        PALETTES: PALETTES,
        paletteToColors: paletteToColors
    };
})();

/* script.js */
/* Шаблон заставки.
 *
 * Скопируй папку _template в screensavers/<id>/, поменяй заголовок в
 * index.html и напиши свою сцену. Рантайм (DPR, цикл кадров, авто-пауза,
 * ?preview=1, контролы, Escape) уже вшит в начало этого файла: его
 * отбивает метка kit.js, ниже идёт только код сцены.
 */
/* Origami Crane Clock — часы из бумаги: циферблат сложен из треугольников,
 * стрелки — две складки, маятник — бумажная гирлянда.
 *
 * Это часы: стрелки и маятник идут по системному времени.
 *
 * Слои: тёплая бумага фона с волокнами → круглый циферблат из веерных
 * складок → дырочки-цифры → бумажные стрелки → хвост-гирлянда, качающийся
 * по секундам → тень от всего механизма на стене.
 *
 * Приём. Бумага читается изломом, а не цветом: каждый сектор циферблата
 * залит градиентом от светлого к тёмному краю, и то же самое повторяется у
 * стрелок. Тень и подсветка по сгибам делают круг бумажным.
 */
SS.start({
    title: 'Origami Crane Clock',

    init(s) {
        s.random = SS.rng(9091);
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        s.cx = w * 0.5;
        s.cy = h * 0.47;
        s.R = Math.min(w, h) * 0.33;
        if (s._w === w && s._h === h) return;
        s._w = w;
        s._h = h;
        const rnd = s.random;

        /* Складки циферблата: 36 секторов, у каждого свой оттенок */
        s.folds = [];
        for (let i = 0; i < 36; i++) {
            s.folds.push({ a: (i / 36) * SS.TAU, tone: 0.4 + rnd() * 0.6 });
        }

        /* Волокна бумаги на фоне */
        s.fibres = [];
        for (let i = 0; i < 120; i++) {
            s.fibres.push({
                x: rnd() * w,
                y: rnd() * h,
                len: 8 + rnd() * 46,
                ang: (rnd() - 0.5) * 0.5,
                a: 0.03 + rnd() * 0.05
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        this.layout(s);
        const cx = s.cx;
        const cy = s.cy;
        const R = s.R;

        /* --- Бумага фона --- */
        const bg = ctx.createLinearGradient(0, 0, w * 0.3, h);
        bg.addColorStop(0, '#f0e4cc');
        bg.addColorStop(0.55, '#e2d2b4');
        bg.addColorStop(1, '#c9b494');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        for (let i = 0; i < s.fibres.length; i++) {
            const fb = s.fibres[i];
            ctx.beginPath();
            ctx.moveTo(fb.x, fb.y);
            ctx.lineTo(fb.x + Math.cos(fb.ang) * fb.len, fb.y + Math.sin(fb.ang) * fb.len);
            ctx.strokeStyle = 'rgba(140,115,85,' + fb.a.toFixed(3) + ')';
            ctx.lineWidth = 0.8;
            ctx.stroke();
        }

        /* --- Тень механизма --- */
        ctx.save();
        ctx.translate(cx + R * 0.06, cy + R * 0.09);
        ctx.fillStyle = 'rgba(120,95,65,0.18)';
        ctx.beginPath();
        ctx.arc(0, 0, R, 0, SS.TAU);
        ctx.fill();
        ctx.restore();

        /* --- Циферблат из складок --- */
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, SS.TAU);
        ctx.clip();
        for (let i = 0; i < s.folds.length; i++) {
            const fd = s.folds[i];
            const a0 = fd.a;
            const a1 = fd.a + SS.TAU / s.folds.length;
            const mid = (a0 + a1) / 2;
            /* Градиент вдоль радиуса: у сгиба светлее */
            const g = ctx.createLinearGradient(
                cx + Math.cos(mid) * R * 0.1, cy + Math.sin(mid) * R * 0.1,
                cx + Math.cos(mid) * R, cy + Math.sin(mid) * R
            );
            const l = 78 - fd.tone * 12;
            g.addColorStop(0, 'hsl(36,52%,' + (l + 6).toFixed(0) + '%)');
            g.addColorStop(0.55, 'hsl(34,48%,' + l.toFixed(0) + '%)');
            g.addColorStop(1, 'hsl(32,42%,' + (l - 10).toFixed(0) + '%)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx + Math.cos(a0) * R, cy + Math.sin(a0) * R);
            ctx.arc(cx, cy, R, a0, a1);
            ctx.closePath();
            ctx.fill();
            /* Тень по сгибу */
            ctx.beginPath();
            ctx.moveTo(cx, cy);
            ctx.lineTo(cx + Math.cos(a0) * R, cy + Math.sin(a0) * R);
            ctx.strokeStyle = 'rgba(150,115,75,0.20)';
            ctx.lineWidth = 1;
            ctx.stroke();
        }
        ctx.restore();

        /* Ободок */
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, SS.TAU);
        ctx.strokeStyle = 'rgba(150,110,70,0.45)';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, R * 0.985, 0, SS.TAU);
        ctx.strokeStyle = 'rgba(255,246,225,0.55)';
        ctx.lineWidth = 1;
        ctx.stroke();

        /* --- Дырочки-метки --- */
        for (let i = 0; i < 12; i++) {
            const a = (i / 12) * SS.TAU - Math.PI / 2;
            const rx = cx + Math.cos(a) * R * 0.82;
            const ry = cy + Math.sin(a) * R * 0.82;
            const rr = i % 3 === 0 ? R * 0.032 : R * 0.018;
            const hole = ctx.createRadialGradient(rx - rr * 0.3, ry - rr * 0.3, 0, rx, ry, rr);
            hole.addColorStop(0, '#8a6a44');
            hole.addColorStop(1, 'rgba(190,160,120,0.6)');
            ctx.fillStyle = hole;
            ctx.beginPath();
            ctx.arc(rx, ry, rr, 0, SS.TAU);
            ctx.fill();
        }

        /* --- Стрелки и маятник --- */
        const now = new Date();
        const secA = (now.getSeconds() / 60) * SS.TAU - Math.PI / 2;
        const minA = (now.getMinutes() / 60) * SS.TAU - Math.PI / 2;
        const hourA = ((now.getHours() % 12 + now.getMinutes() / 60) / 12) * SS.TAU - Math.PI / 2;

        /* Бумажная стрелка: два треугольника, светлый и тёмный */
        const hand = (a, len, wid) => {
            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(a + Math.PI / 2);
            /* Тень под стрелкой — она лежит на циферблате */
            ctx.fillStyle = 'rgba(120,90,60,0.20)';
            ctx.beginPath();
            ctx.moveTo(-wid + 3, 3);
            ctx.lineTo(3, -len + 3);
            ctx.lineTo(wid + 3, 3);
            ctx.closePath();
            ctx.fill();
            ctx.beginPath();
            ctx.moveTo(-wid, 0);
            ctx.lineTo(0, -len);
            ctx.lineTo(0, 0);
            ctx.closePath();
            ctx.fillStyle = '#6f5232';
            ctx.fill();
            ctx.beginPath();
            ctx.moveTo(wid, 0);
            ctx.lineTo(0, -len);
            ctx.lineTo(0, 0);
            ctx.closePath();
            ctx.fillStyle = '#3f2c18';
            ctx.fill();
            ctx.restore();
        };
        /* Хвост-гирлянда: бумажная полоска, качается по секундам */
        ctx.save();
        ctx.translate(cx, cy);
        const tail = Math.sin((now.getSeconds() / 60) * SS.TAU) * 0.12;
        ctx.rotate(tail);
        ctx.beginPath();
        ctx.moveTo(-R * 0.06, R * 0.10);
        ctx.lineTo(R * 0.06, R * 0.10);
        ctx.lineTo(R * 0.10, R * 0.95);
        ctx.lineTo(-R * 0.10, R * 0.95);
        ctx.closePath();
        const tg = ctx.createLinearGradient(-R * 0.1, 0, R * 0.1, 0);
        tg.addColorStop(0, '#c9ae85');
        tg.addColorStop(0.5, '#9c7c50');
        tg.addColorStop(1, '#6a5133');
        ctx.fillStyle = tg;
        ctx.fill();
        /* Конец гирлянды тонкой складкой */
        ctx.beginPath();
        ctx.moveTo(-R * 0.10, R * 0.95);
        ctx.lineTo(R * 0.10, R * 0.95);
        ctx.lineTo(0, R * 1.08);
        ctx.closePath();
        ctx.fillStyle = '#57401f';
        ctx.fill();
        /* Гирлянда уходит за нижний край циферблата: конец замаскирован тенью */
        const mask = ctx.createLinearGradient(0, cy + R * 0.72, 0, cy + R * 1.05);
        mask.addColorStop(0, 'rgba(60,42,24,0)');
        mask.addColorStop(1, 'rgba(60,42,24,0.85)');
        ctx.fillStyle = mask;
        ctx.fillRect(cx - R * 0.16, cy + R * 0.72, R * 0.32, R * 0.40);
        ctx.restore();

        hand(hourA, R * 0.44, R * 0.040);
        hand(minA, R * 0.64, R * 0.028);
        hand(secA, R * 0.70, R * 0.012);

        /* Ось из скрученной бумаги */
        ctx.beginPath();
        ctx.arc(cx, cy, R * 0.042, 0, SS.TAU);
        ctx.fillStyle = '#a8875f';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx - R * 0.012, cy - R * 0.014, R * 0.014, 0, SS.TAU);
        ctx.fillStyle = 'rgba(255,245,225,0.75)';
        ctx.fill();

        SS.vignette(ctx, w, h, 0.42);
    }
});
