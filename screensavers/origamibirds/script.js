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
/* Origami Birds — стая бумажных журавликов летит над вечерней равниной.
 *
 * Слои: тёплое небо с солнцем → полосы облаков из бумаги → дальняя линия
 * равнины → три плана журавликов с разными размерами → травы на переднем
 * плане → виньетка.
 *
 * Приём. Журавлик рисуется одной фигурой из семи вершин: две треугольные
 * плоскости крыла, тело и хвост. У каждой плоскости свой оттенок — так
 * бумага читается как согнутый лист. Взмах крыла — изменение высоты
 * оснований крыльев по времени, а не поворот всей фигуры: поэтому
 * журавлики машут как бумажные, без мягких изгибов.
 */
SS.start({
    title: 'Origami Birds',

    init(s) {
        s.random = SS.rng(3535);
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h) return;
        s._w = w;
        s._h = h;
        const rnd = s.random;

        s.horizon = h * 0.66;

        /* Стая: три плана, у каждого свои позиции по высоте */
        s.flocks = [];
        for (let p = 0; p < 3; p++) {
            const birds = [];
            const count = 5 + p * 2;
            for (let i = 0; i < count; i++) {
                birds.push({
                    baseX: rnd() * w * 1.3,
                    baseY: h * (0.10 + p * 0.13) + rnd() * h * 0.09,
                    size: Math.min(w, h) * (0.016 + p * 0.010) * (0.8 + rnd() * 0.5),
                    speed: 18 + p * 14 + rnd() * 10,
                    flap: 0.7 + rnd() * 0.7,
                    phase: rnd() * SS.TAU,
                    tilt: (rnd() - 0.5) * 0.3
                });
            }
            s.flocks.push({ birds, depth: p });
        }

        /* Травы на переднем плане */
        s.grass = [];
        for (let i = 0; i < 90; i++) {
            s.grass.push({
                x: rnd() * w,
                h: h * (0.03 + rnd() * 0.09),
                bend: (rnd() - 0.3) * 0.5,
                phase: rnd() * SS.TAU
            });
        }
    },

    /** Один бумажный журавлик: центр, масштаб, взмах. */
    bird(ctx, x, y, size, flap, tilt, shade) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(tilt);

        /* Крыло поднимается/опускается — высота основания крыльев */
        const wingUp = flap * size * 0.55;

        const body = 'hsl(24,40%,' + (26 + shade * 10).toFixed(0) + '%)';
        const wingL = 'hsl(32,55%,' + (78 - shade * 10).toFixed(0) + '%)';
        const wingR = 'hsl(28,50%,' + (58 - shade * 8).toFixed(0) + '%)';
        const head = 'hsl(20,45%,' + (34 + shade * 6).toFixed(0) + '%)';

        /* Левое крыло: треугольник от тела вверх */
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(-size * 1.5, -wingUp);
        ctx.lineTo(-size * 0.25, size * 0.25);
        ctx.closePath();
        ctx.fillStyle = wingL;
        ctx.fill();

        /* Правое крыло: чуть темнее, чтобы читался сгиб */
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(size * 1.5, -wingUp);
        ctx.lineTo(size * 0.25, size * 0.25);
        ctx.closePath();
        ctx.fillStyle = wingR;
        ctx.fill();

        /* Тело и хвост */
        ctx.beginPath();
        ctx.moveTo(size * 0.25, size * 0.25);
        ctx.lineTo(0, size * 0.15);
        ctx.lineTo(-size * 0.25, size * 0.25);
        ctx.lineTo(-size * 0.05, size * 0.95);
        ctx.lineTo(size * 0.05, size * 0.95);
        ctx.closePath();
        ctx.fillStyle = body;
        ctx.fill();

        /* Голова и клюв */
        ctx.beginPath();
        ctx.moveTo(0, -size * 0.12);
        ctx.lineTo(size * 0.20, size * 0.10);
        ctx.lineTo(-size * 0.20, size * 0.10);
        ctx.closePath();
        ctx.fillStyle = head;
        ctx.fill();

        /* Сгиб по центру — линия излома бумаги */
        ctx.beginPath();
        ctx.moveTo(0, -size * 0.10);
        ctx.lineTo(0, size * 0.95);
        ctx.strokeStyle = 'rgba(90,55,25,0.35)';
        ctx.lineWidth = Math.max(0.6, size * 0.05);
        ctx.stroke();
        ctx.restore();
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        /* --- Небо с солнцем --- */
        const sky = ctx.createLinearGradient(0, 0, 0, s.horizon);
        sky.addColorStop(0, '#2a1a3a');
        sky.addColorStop(0.35, '#6a2f45');
        sky.addColorStop(0.7, '#c96a3e');
        sky.addColorStop(1, '#f0b06a');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, s.horizon);

        const sunX = w * 0.68;
        const sunY = s.horizon * 0.80;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, sunX, sunY, h * 0.35, 'rgba(255,190,120,0.35)', 1);
        ctx.restore();
        ctx.beginPath();
        ctx.arc(sunX, sunY, h * 0.045, 0, SS.TAU);
        ctx.fillStyle = '#ffe0a8';
        ctx.fill();

        /* --- Бумажные облака: тонкие горизонтальные полосы с изломом --- */
        for (let i = 0; i < 6; i++) {
            const cy = s.horizon * (0.25 + i * 0.11) + Math.sin(t * 0.1 + i) * 3;
            const cw = w * (0.25 + ((i * 37) % 10) / 25);
            const cx0 = ((i * 191.3 + t * (6 + i)) % (w + cw * 2)) - cw;
            ctx.beginPath();
            ctx.moveTo(cx0, cy);
            ctx.lineTo(cx0 + cw * 0.45, cy - h * 0.018);
            ctx.lineTo(cx0 + cw * 0.85, cy - h * 0.006);
            ctx.lineTo(cx0 + cw, cy);
            ctx.lineTo(cx0 + cw * 0.85, cy + h * 0.006);
            ctx.lineTo(cx0 + cw * 0.45, cy + h * 0.012);
            ctx.closePath();
            ctx.fillStyle = 'rgba(255,205,160,' + (0.10 + i * 0.015).toFixed(3) + ')';
            ctx.fill();
        }

        /* --- Равнина --- */
        const plain = ctx.createLinearGradient(0, s.horizon, 0, h);
        plain.addColorStop(0, '#3a2a24');
        plain.addColorStop(0.5, '#241814');
        plain.addColorStop(1, '#0f0a08');
        ctx.fillStyle = plain;
        ctx.fillRect(0, s.horizon, w, h - s.horizon);

        /* --- Журавлики: от дальних к ближним --- */
        for (let p = 0; p < s.flocks.length; p++) {
            const fl = s.flocks[p];
            for (let i = 0; i < fl.birds.length; i++) {
                const b = fl.birds[i];
                b.baseX += b.speed * dt;
                if (b.baseX > w * 1.4) b.baseX = -w * 0.4;

                const x = b.baseX;
                const y = b.baseY + Math.sin(t * 0.5 + b.phase) * h * 0.02;
                /* Взмах: синус по времени, у каждого своя частота */
                const flap = Math.sin(t * 3.2 + b.phase) * b.flap;
                /* Дальние птицы бледнее — воздушная перспектива */
                const shade = 0.4 + p * 0.3;
                this.bird(ctx, x, y, b.size, flap, b.tilt, shade);
            }
        }

        /* --- Травы переднего плана --- */
        for (let i = 0; i < s.grass.length; i++) {
            const g = s.grass[i];
            const sway = Math.sin(t * 0.8 + g.phase) * 0.08;
            ctx.beginPath();
            ctx.moveTo(g.x, h + 4);
            ctx.quadraticCurveTo(
                g.x + g.bend * g.h * 0.4 + sway * g.h,
                h - g.h * 0.5,
                g.x + g.bend * g.h + sway * g.h * 2,
                h - g.h
            );
            ctx.strokeStyle = 'rgba(12,8,6,0.9)';
            ctx.lineWidth = 2.2;
            ctx.lineCap = 'round';
            ctx.stroke();
        }

        SS.vignette(ctx, w, h, 0.86);
    }
});
