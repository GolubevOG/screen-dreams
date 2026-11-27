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
/* Clockwork Heart — шестерёнки, собранные в форму сердца, ходят в такт.
 *
 * Слои: глубокий фон с теплым пятном → большие шестерёнки контура сердца →
 * малые шестерёнки внутри → стрелки-маятник в центре → искры в местах
 * зацепления зубьев → тёплый пульс, как удары сердца → виньетка.
 *
 * Приём. Шестерёнка рисуется одним путём из зубьев: чередование внешнего и
 * внутреннего радиуса по шагу 2π/z. Нечётные шестерёнки крутятся в обратную
 * сторону — так они выглядят зацепленными. Зубья зацепления подсвечиваются
 * в момент совпадения шагов, поэтому весь механизм будто работает в такт.
 */
SS.start({
    title: 'Clockwork Heart',

    init(s) {
        s.random = SS.rng(2727);
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h) return;
        s._w = w;
        s._h = h;
        const rnd = s.random;

        s.cx = w * 0.5;
        s.cy = h * 0.52;
        s.R = Math.min(w, h) * 0.34;

        /* Контур сердца в полярных координатах: точки, где стоят шестерни */
        s.gears = [];
        const n = 11;
        for (let i = 0; i < n; i++) {
            const a = (i / n) * SS.TAU - Math.PI / 2;
            /* param-уравнение сердца, нормированное в диапазон -1..1 */
            const px = 16 * Math.pow(Math.sin(a), 3) / 16;
            const py = -(13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a)) / 16;
            const size = i % 3 === 0 ? 1.0 : 0.62;
            s.gears.push({
                x: s.cx + px * s.R * 1.75,
                y: s.cy + py * s.R * 1.65,
                r: s.R * 0.36 * size,
                teeth: i % 3 === 0 ? 14 : 10,
                dir: i % 2 === 0 ? 1 : -1,
                speed: (i % 3 === 0 ? 0.35 : 0.62) * (0.8 + rnd() * 0.4),
                phase: rnd() * SS.TAU
            });
        }

        /* Шестерни внутри сердца */
        for (let i = 0; i < 5; i++) {
            const a = (i / 5) * SS.TAU + 0.4;
            s.gears.push({
                x: s.cx + Math.cos(a) * s.R * 0.55,
                y: s.cy + Math.sin(a) * s.R * 0.55,
                r: s.R * 0.20,
                teeth: 9,
                dir: i % 2 === 0 ? -1 : 1,
                speed: 0.9 + rnd() * 0.5,
                phase: rnd() * SS.TAU
            });
        }

        /* Искры в точках зацепления */
        s.sparks = [];
        for (let i = 0; i < 18; i++) {
            s.sparks.push({ a: rnd() * SS.TAU, d: rnd(), phase: rnd() * SS.TAU, speed: 0.5 + rnd() });
        }
    },

    /** Шестерёнка: зубчатый контур с отверстием и спицами. */
    drawGear(ctx, g, t) {
        const angle = g.phase + t * g.speed * g.dir;
        ctx.save();
        ctx.translate(g.x, g.y);
        ctx.rotate(angle);

        const toothOuter = g.r;
        const toothInner = g.r * 0.82;
        const step = SS.TAU / g.teeth;

        ctx.beginPath();
        for (let k = 0; k < g.teeth; k++) {
            const a0 = k * step;
            const a1 = a0 + step * 0.30;
            const a2 = a0 + step * 0.50;
            const a3 = a0 + step * 0.80;
            ctx.lineTo(Math.cos(a0) * toothInner, Math.sin(a0) * toothInner);
            ctx.lineTo(Math.cos(a1) * toothOuter, Math.sin(a1) * toothOuter);
            ctx.lineTo(Math.cos(a2) * toothOuter, Math.sin(a2) * toothOuter);
            ctx.lineTo(Math.cos(a3) * toothInner, Math.sin(a3) * toothInner);
        }
        ctx.closePath();

        const metal = ctx.createLinearGradient(-g.r, -g.r, g.r, g.r);
        metal.addColorStop(0, '#8a6a34');
        metal.addColorStop(0.4, '#d8b46a');
        metal.addColorStop(0.7, '#7d5a28');
        metal.addColorStop(1, '#3d2b12');
        ctx.fillStyle = metal;
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,225,160,0.35)';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        /* Спицы и ось */
        ctx.beginPath();
        ctx.arc(0, 0, g.r * 0.62, 0, SS.TAU);
        ctx.strokeStyle = 'rgba(60,40,16,0.55)';
        ctx.lineWidth = g.r * 0.10;
        ctx.stroke();

        for (let s = 0; s < 4; s++) {
            const sa = (s / 4) * SS.TAU;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(Math.cos(sa) * g.r * 0.60, Math.sin(sa) * g.r * 0.60);
            ctx.strokeStyle = 'rgba(60,40,16,0.45)';
            ctx.lineWidth = g.r * 0.09;
            ctx.stroke();
        }

        ctx.beginPath();
        ctx.arc(0, 0, g.r * 0.17, 0, SS.TAU);
        ctx.fillStyle = '#2a1d0c';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,225,165,0.55)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        ctx.restore();
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        this.layout(s);

        /* --- Фон --- */
        const bg = ctx.createRadialGradient(s.cx, s.cy, 0, s.cx, s.cy, Math.hypot(w, h) * 0.7);
        bg.addColorStop(0, '#2a1a10');
        bg.addColorStop(0.45, '#140c08');
        bg.addColorStop(1, '#050302');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* Пульс: два удара в секунду с паузой, как у сердца */
        const beat = Math.pow(Math.max(0, Math.sin(t * 2.2)), 6) * 0.5
            + Math.pow(Math.max(0, Math.sin(t * 2.2 - 0.5)), 8) * 0.3;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, s.cx, s.cy, s.R * (2.6 + beat * 0.35), 'rgba(200,90,40,' + (0.10 + beat * 0.12).toFixed(3) + ')', 1);
        ctx.restore();

        /* --- Шестерёнки --- */
        for (let i = 0; i < s.gears.length; i++) {
            this.drawGear(ctx, s.gears[i], t);
        }

        /* --- Искры в зацеплениях --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.gears.length - 1; i++) {
            const g0 = s.gears[i];
            const g1 = s.gears[i + 1];
            const mx = (g0.x + g1.x) / 2;
            const my = (g0.y + g1.y) / 2;
            /* Искра вспыхивает, когда зубья проходят друг мимо друга */
            const sync = Math.sin(t * 3.1 + i * 1.7) * 0.5 + 0.5;
            const a = Math.pow(sync, 4) * 0.55;
            if (a < 0.02) continue;
            SS.glow(ctx, mx, my, Math.min(g0.r, g1.r) * 1.1, 'rgba(255,220,150,' + a.toFixed(3) + ')', 1);
        }
        ctx.restore();

        /* --- Стрелки в центре: минуты и часы --- */
        const now = new Date();
        const minA = (now.getMinutes() / 60) * SS.TAU - Math.PI / 2;
        const hourA = ((now.getHours() % 12 + now.getMinutes() / 60) / 12) * SS.TAU - Math.PI / 2;
        const hand = (a, len, wid) => {
            ctx.save();
            ctx.translate(s.cx, s.cy);
            ctx.rotate(a);
            ctx.beginPath();
            ctx.moveTo(-wid, 0);
            ctx.lineTo(-wid * 0.2, -len);
            ctx.lineTo(wid * 0.2, -len);
            ctx.lineTo(wid, 0);
            ctx.closePath();
            ctx.fillStyle = '#e8c47a';
            ctx.fill();
            ctx.restore();
        };
        hand(hourA, s.R * 0.55, s.R * 0.045);
        hand(minA, s.R * 0.85, s.R * 0.030);

        ctx.beginPath();
        ctx.arc(s.cx, s.cy, s.R * 0.07, 0, SS.TAU);
        ctx.fillStyle = '#f0d090';
        ctx.fill();

        /* --- Частицы вокруг сердца --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.sparks.length; i++) {
            const sp = s.sparks[i];
            const a = sp.a + t * 0.05 * sp.speed;
            const d = s.R * (1.25 + sp.d * 0.6);
            const x = s.cx + Math.cos(a) * d;
            const y = s.cy + Math.sin(a) * d * 0.9;
            const alpha = (0.10 + 0.25 * (Math.sin(t * 1.5 + sp.phase) * 0.5 + 0.5)) * (0.6 + beat);
            ctx.fillStyle = 'rgba(255,205,140,' + alpha.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x, y, 1.8, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        SS.vignette(ctx, w, h, 0.9);
    }
});
