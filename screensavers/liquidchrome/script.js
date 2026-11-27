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
/* Liquid Chrome — жидкий металл, который свивается в тор и перетекает.
 *
 * Слои: тёмная студия с мягким верхним светом → отражение «пола» →
 * металлическая лента, закрученная в кольцо → блики по кромкам →
 * капли, стекающие с ленты → полосы отражений на металле → виньетка.
 *
 * Приём. Металл не заливается серым: каждая полоса ленты — это кусок
 * окружности с градиентом, где скачок яркости идёт по нормали. Отражение
 * студии моделируется светлыми полосами, разложенными по месту на ленте
 * (сверху — верхний софтбокс, по бокам — рим-лайты). От этих полос
 * металл и читается блестящим без единой текстуры.
 */
SS.start({
    title: 'Liquid Chrome',

    init(s) {
        s.random = SS.rng(1212);
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h) return;
        s._w = w;
        s._h = h;
        const rnd = s.random;

        s.cx = w * 0.5;
        s.cy = h * 0.50;
        s.R = Math.min(w, h) * 0.30;

        /* Капли, стекающие с ленты */
        s.drips = [];
        for (let i = 0; i < 22; i++) {
            s.drips.push({
                u: rnd() * SS.TAU,
                size: 0.010 + rnd() * 0.030,
                speed: 0.10 + rnd() * 0.25,
                phase: rnd() * SS.TAU
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        this.layout(s);
        const cx = s.cx;
        const cy = s.cy;
        const R = s.R;

        /* --- Студия: тёмный фон с верхним светом --- */
        const bg = ctx.createRadialGradient(cx, cy - R * 1.2, 0, cx, cy, Math.hypot(w, h) * 0.8);
        bg.addColorStop(0, '#3a3d44');
        bg.addColorStop(0.35, '#1b1d22');
        bg.addColorStop(0.75, '#0a0b0e');
        bg.addColorStop(1, '#030405');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* Верхний софтбокс — источник бликов */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, cx - R * 0.35, cy - R * 1.15, R * 1.5, 'rgba(200,215,235,0.18)', 1);
        ctx.restore();

        /* --- Отражение на «полу» --- */
        ctx.save();
        ctx.translate(0, h * 1.0);
        ctx.scale(1, -0.45);
        SS.glow(ctx, cx, cy, R * 1.2, 'rgba(120,135,160,0.12)', 1);
        ctx.restore();

        /* --- Тор из ленты --- */
        /* Лента плывёт: пульсация радиуса и закрутка ядра */
        const wobble = Math.sin(t * 0.5) * R * 0.03;
        const twist = Math.sin(t * 0.23) * 0.25;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(twist);

        /* Задняя половина: темнее, уходит за ядро */
        for (let band = 0; band < 1; band++) {
            /* Само тело тора: множество сегментов по окружности */
            const segs = 120;
            for (let i = 0; i < segs; i++) {
                const a0 = (i / segs) * SS.TAU;
                const a1 = ((i + 1) / segs) * SS.TAU;
                /* Толщина ленты меняется по окружности — тающая лента */
                const thick = R * (0.16 + 0.06 * Math.sin(a0 * 3 + t * 0.6));
                const rOut = R * 0.85 + wobble + Math.sin(a0 * 2 + t * 0.4) * R * 0.05;

                ctx.beginPath();
                ctx.arc(0, 0, rOut, a0, a1 + 0.01);
                ctx.arc(0, 0, rOut - thick, a1 + 0.01, a0, true);
                ctx.closePath();

                /* Положение на окружности задаёт освещённость куска:
                 * сверху-слева светлый, снизу-справа тёмный */
                const lx = Math.cos(a0);
                const ly = Math.sin(a0);
                /* Нормаль к ленте идёт вверх; блик = проекция на свет */
                const light = Math.max(0, -(lx * 0.35 + ly * 0.95));
                const rim = Math.max(0, (lx * 0.90 + ly * 0.45));
                const baseL = 10 + light * 80 + rim * 30;
                const g = ctx.createLinearGradient(
                    Math.cos(a0) * rOut, Math.sin(a0) * rOut,
                    Math.cos(a0) * (rOut - thick), Math.sin(a0) * (rOut - thick)
                );
                /* Металл: резкий переход от блика к тени — без плавных
                 * переходов блеск не читается */
                const hi = Math.min(98, baseL * 1.45);
                g.addColorStop(0, 'hsl(212,12%,' + hi.toFixed(0) + '%)');
                g.addColorStop(0.18, 'hsl(216,10%,' + Math.min(92, baseL * 1.05).toFixed(0) + '%)');
                g.addColorStop(0.42, 'hsl(220,9%,' + (baseL * 0.22).toFixed(0) + '%)');
                g.addColorStop(0.62, 'hsl(222,9%,' + (baseL * 0.85).toFixed(0) + '%)');
                g.addColorStop(0.80, 'hsl(222,8%,' + (baseL * 0.35).toFixed(0) + '%)');
                g.addColorStop(1, 'hsl(220,8%,' + (baseL * 0.12).toFixed(0) + '%)');
                ctx.fillStyle = g;
                ctx.fill();
            }

            /* Ядро: тёмный шар, уходящий в глубину */
            const core = ctx.createRadialGradient(-R * 0.2, -R * 0.25, R * 0.05, 0, 0, R * 0.62);
            core.addColorStop(0, '#5a606b');
            core.addColorStop(0.5, '#22252b');
            core.addColorStop(1, '#06070a');
            ctx.beginPath();
            ctx.arc(0, 0, R * 0.62, 0, SS.TAU);
            ctx.fillStyle = core;
            ctx.fill();
        }
        ctx.restore();

        /* --- Блики по нижней кромке ленты --- */
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(twist);
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 3; i++) {
            const a = t * 0.18 + i * 2.1;
            const rr = R * 0.85 + wobble;
            SS.glow(
                ctx,
                Math.cos(a) * rr, Math.sin(a) * rr,
                R * 0.14,
                'rgba(235,242,255,' + (0.28 + 0.10 * Math.sin(t + i)).toFixed(3) + ')',
                1
            );
        }
        ctx.restore();

        /* --- Капли, стекающие с ленты --- */
        for (let i = 0; i < s.drips.length; i++) {
            const dp = s.drips[i];
            const prog = ((t * dp.speed + dp.phase) % 1);
            const a = dp.u;
            const rr = R * 0.85;
            const x0 = cx + Math.cos(a + twist) * rr;
            const y0 = cy + Math.sin(a + twist) * rr;
            /* Капля стекает вниз с ускорением */
            const y = y0 + prog * prog * h * 0.30;
            const r = R * dp.size * (0.5 + prog * 0.5);
            const g = ctx.createRadialGradient(x0 - r * 0.3, y - r * 0.4, 0, x0, y, r);
            g.addColorStop(0, 'rgba(240,245,255,0.85)');
            g.addColorStop(0.5, 'rgba(130,140,155,0.65)');
            g.addColorStop(1, 'rgba(30,34,40,0.0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.ellipse(x0, y, r * 0.8, r * 1.4, 0, 0, SS.TAU);
            ctx.fill();
        }

        SS.vignette(ctx, w, h, 0.92);
    }
});
