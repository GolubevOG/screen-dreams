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
/* Toucan — тропический клюв тукана крупным планом в джунглях.
 *
 * Слои: сумрачная зелень джунглей с пятнами света → голова и оперенье →
 * клюв с градиентом от оранжевого к жёлтому и чёрным кончиком → глаз с
 * бликом → листья на переднем плане → виньетка.
 *
 * Приём. Клюв рисуется одной кривой Безье и заливается линейным градиентом
 * по оси клюва; тёмная полоса у основания и чёрный кончик — отдельные
 * заливки по той же форме с обрезкой. Так клюв получает цветные слои, как
 * у настоящего, без единой картинки.
 */
SS.start({
    title: 'Toucan',

    init(s) {
        s.random = SS.rng(8080);
        s.leaves = [];
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        s.cx = w * 0.5;
        s.cy = h * 0.52;
        s.S = Math.min(w, h) * 0.42; /* масштаб головы */
        if (s.leaves.length) return;
        const rnd = s.random;
        for (let i = 0; i < 9; i++) {
            s.leaves.push({
                a: (i / 9) * SS.TAU + rnd() * 0.4,
                r: 0.62 + rnd() * 0.35,
                len: 0.28 + rnd() * 0.22,
                sway: rnd() * SS.TAU
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        this.layout(s);
        const S = s.S;

        /* --- Джунгли: тёмная зелень с пятнами света --- */
        const bg = ctx.createRadialGradient(s.cx - S * 0.4, s.cy - S * 0.6, 0, s.cx, s.cy, Math.max(w, h) * 0.9);
        bg.addColorStop(0, '#1f3a24');
        bg.addColorStop(0.45, '#0f1f14');
        bg.addColorStop(1, '#040806');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        for (let i = 0; i < 26; i++) {
            const x = ((i * 73.1) % 1) * w;
            const y = ((i * 41.9) % 1) * h;
            const r = S * (0.08 + ((i * 17) % 100) / 420);
            SS.glow(ctx, x, y, r, 'rgba(150,220,140,0.10)', 0.7);
        }

        /* --- Голова и тело --- */
        ctx.save();
        ctx.translate(s.cx, s.cy);

        /* Тело: чёрное оперение, уходящее вниз */
        const body = ctx.createLinearGradient(-S * 0.3, S * 0.3, S * 0.3, S * 1.2);
        body.addColorStop(0, '#1b1d20');
        body.addColorStop(1, '#070809');
        ctx.fillStyle = body;
        ctx.beginPath();
        ctx.ellipse(0, S * 0.75, S * 0.52, S * 0.62, 0.05, 0, SS.TAU);
        ctx.fill();

        /* Голова */
        const head = ctx.createRadialGradient(-S * 0.12, -S * 0.2, S * 0.02, 0, 0, S * 0.5);
        head.addColorStop(0, '#2a2d31');
        head.addColorStop(0.7, '#141619');
        head.addColorStop(1, '#070809');
        ctx.fillStyle = head;
        ctx.beginPath();
        ctx.ellipse(0, 0, S * 0.34, S * 0.36, 0, 0, SS.TAU);
        ctx.fill();

        /* --- Клюв: от основания у глаза к кончику вправо --- */
        const beakLen = S * 1.15;
        const beakTop = -S * 0.20;
        const beakBottom = S * 0.16;
        ctx.beginPath();
        ctx.moveTo(S * 0.16, beakTop);
        /* Верхняя кромка: плавно вниз к кончику */
        ctx.bezierCurveTo(S * 0.55, beakTop - S * 0.10, beakLen * 0.85, beakTop + S * 0.05, beakLen, beakTop + S * 0.20);
        /* Кончик: короткая дуга вниз */
        ctx.bezierCurveTo(beakLen * 1.02, beakTop + S * 0.26, beakLen * 0.96, beakTop + S * 0.30, beakLen * 0.92, beakTop + S * 0.32);
        /* Нижняя кромка: назад к основанию */
        ctx.bezierCurveTo(beakLen * 0.6, beakBottom + S * 0.04, S * 0.35, beakBottom, S * 0.16, beakBottom);
        ctx.closePath();

        /* Градиент по длине клюва: жёлтый у головы, оранжевый к середине */
        const beakGrad = ctx.createLinearGradient(S * 0.2, 0, beakLen, 0);
        beakGrad.addColorStop(0, '#f2c23a');
        beakGrad.addColorStop(0.35, '#f08a1c');
        beakGrad.addColorStop(0.75, '#c8402a');
        beakGrad.addColorStop(1, '#3a1410');
        ctx.fillStyle = beakGrad;
        ctx.fill();

        /* Обрезка по клюву: полосы и чёрный кончик */
        ctx.save();
        ctx.clip();

        /* Тёмная полоса у основания клюва */
        ctx.fillStyle = 'rgba(30,12,8,0.75)';
        ctx.beginPath();
        ctx.ellipse(S * 0.2, 0, S * 0.12, S * 0.34, 0, 0, SS.TAU);
        ctx.fill();

        /* Чёрный кончик */
        ctx.fillStyle = '#1a0d0a';
        ctx.beginPath();
        ctx.ellipse(beakLen * 1.05, beakTop + S * 0.24, S * 0.24, S * 0.14, 0.25, 0, SS.TAU);
        ctx.fill();

        /* Продольная жилка и подсветка верхней кромки */
        const shine = ctx.createLinearGradient(0, beakTop, 0, beakBottom);
        shine.addColorStop(0, 'rgba(255,235,190,0.35)');
        shine.addColorStop(0.35, 'rgba(255,235,190,0)');
        shine.addColorStop(1, 'rgba(60,20,10,0.35)');
        ctx.fillStyle = shine;
        ctx.fillRect(0, beakTop - S * 0.2, beakLen * 1.2, S * 0.9);
        ctx.restore();

        /* --- Глаз --- */
        const ex = S * 0.07;
        const ey = -S * 0.09;
        /* Светлое кольцо вокруг глаза */
        ctx.fillStyle = '#e8e2d2';
        ctx.beginPath();
        ctx.ellipse(ex, ey, S * 0.085, S * 0.095, 0.1, 0, SS.TAU);
        ctx.fill();
        ctx.fillStyle = '#120e0c';
        ctx.beginPath();
        ctx.arc(ex, ey, S * 0.045, 0, SS.TAU);
        ctx.fill();
        /* Блик: глаз смотрит в камеру */
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.beginPath();
        ctx.arc(ex - S * 0.013, ey - S * 0.016, S * 0.014, 0, SS.TAU);
        ctx.fill();

        /* Белая полоса оперенья под клювом */
        ctx.fillStyle = 'rgba(240,238,225,0.9)';
        ctx.beginPath();
        ctx.ellipse(S * 0.05, S * 0.28, S * 0.16, S * 0.07, 0.15, 0, SS.TAU);
        ctx.fill();

        ctx.restore();

        /* --- Листья на переднем плане --- */
        ctx.save();
        ctx.translate(s.cx, s.cy);
        for (let i = 0; i < s.leaves.length; i++) {
            const leaf = s.leaves[i];
            const a = leaf.a;
            const sway = Math.sin(t * 0.6 + leaf.sway) * 0.05;
            const x = Math.cos(a) * S * leaf.r;
            const y = Math.sin(a) * S * leaf.r;
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(a + Math.PI / 2 + sway);
            const g = ctx.createLinearGradient(0, 0, leaf.len * S, 0);
            g.addColorStop(0, 'rgba(30,70,38,0.85)');
            g.addColorStop(1, 'rgba(12,32,18,0.2)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.quadraticCurveTo(leaf.len * S * 0.5, -leaf.len * S * 0.22, leaf.len * S, 0);
            ctx.quadraticCurveTo(leaf.len * S * 0.5, leaf.len * S * 0.22, 0, 0);
            ctx.fill();
            /* Центральная жилка */
            ctx.strokeStyle = 'rgba(120,180,120,0.18)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(leaf.len * S, 0);
            ctx.stroke();
            ctx.restore();
        }
        ctx.restore();

        SS.vignette(ctx, w, h, 0.88);
    }
});
