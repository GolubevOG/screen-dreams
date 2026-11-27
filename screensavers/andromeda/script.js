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
/* Andromeda — пролёт мимо спиральной галактики.
 *
 * Галактика наклонена и медленно вращается, камера облетает её по дуге.
 * Звёзды хранятся в 3D (x, y, z) и проецируются перспективой, поэтому
 * при облёте рукава естественно перекрывают друг друга и дают параллакс.
 *
 * Слои: далёкие фоновые галактики → звёздная пыль рукавов (offscreen,
 * blur) → розовые облака HII → ядро с балджем → отдельные яркие звёзды →
 * пылевые прожилки → виньетка.
 */
SS.start({
    title: 'Andromeda',

    init(s) {
        s.random = SS.rng(20240611);

        const arms = 3;
        const perArm = 7500;
        /* Межрукавный диск: звёзды, размазанные по всему диску между
         * рукавами. Без него галактика — это три светящихся жгута в
         * пустоте. Настоящий диск заполнен старыми звёздами, и именно
         * он держит форму и даёт краю мягкое затухание. */
        const disc = 9000;
        const total = arms * perArm + disc;
        const R = 1.0;

        s.px = new Float32Array(total);
        s.py = new Float32Array(total);
        s.pz = new Float32Array(total);
        s.dist = new Float32Array(total);
        s.size = new Float32Array(total);
        s.kind = new Uint8Array(total);   // 0 — рукав, 1 — диск
        s.total = total;

        for (let a = 0; a < arms; a++) {
            const armAngle = (a / arms) * SS.TAU;
            for (let i = 0; i < perArm; i++) {
                const idx = a * perArm + i;
                // Плотнее к центру: t^0.6 тянет точки внутрь
                const t = Math.pow(s.random(), 0.62);
                const d = t * R;
                // Логарифмическая спираль — классическая форма рукава
                const spiral = armAngle + Math.log(1 + d * 10) * 1.42;
                // Чем дальше от центра, тем шире разброс точек
                const spread = (s.random() - 0.5) * 0.46 * (0.35 + t * 1.0);
                const ang = spiral + spread;

                s.px[idx] = Math.cos(ang) * d;
                s.py[idx] = Math.sin(ang) * d;
                // Толщина диска: у центра балдж толще, на краях плоско
                s.pz[idx] = (s.random() - 0.5) * (0.045 + (1 - t) * 0.16);
                s.dist[idx] = d;
                s.size[idx] = 0.5 + Math.pow(s.random(), 3) * 1.7;
                s.kind[idx] = 0;
            }
        }

        /* Диск: экспоненциальный профиль по радиусу, изотропно по углу.
         *
         * Равномерная выборка по площади даёт резкую границу: точек у
         * края столько же, сколько внутри, и видно кольцо-обрыв.
         * Поэтому берём точку равномерно по площади и принимаем её с
         * вероятностью exp(-d/h): плотность плавно гаснет, у границы
         * почти нулевая, обрыва не видно. */
        const hold = 0.34;
        for (let i = 0; i < disc; i++) {
            const idx = arms * perArm + i;

            let dn = 0;
            for (let attempt = 0; attempt < 24; attempt++) {
                const d = Math.sqrt(s.random()) * 1.04;
                if (s.random() < Math.exp(-d / hold)) {
                    dn = d;
                    break;
                }
            }

            const ang = s.random() * SS.TAU;
            s.px[idx] = Math.cos(ang) * dn;
            s.py[idx] = Math.sin(ang) * dn;
            s.pz[idx] = (s.random() - 0.5) * (0.05 + (1 - Math.min(1, dn)) * 0.20);
            s.dist[idx] = dn;
            s.size[idx] = 0.4 + Math.pow(s.random(), 3) * 1.1;
            s.kind[idx] = 1;
        }

        /* Облака ионизированного водорода — розовые пятна вдоль рукавов */
        s.hii = [];
        for (let i = 0; i < 30; i++) {
            const arm = Math.floor(s.random() * arms);
            const armAngle = (arm / arms) * SS.TAU;
            const d = 0.2 + s.random() * 0.68;
            const spiral = armAngle + Math.log(1 + d * 10) * 1.42;
            const ang = spiral + (s.random() - 0.5) * 0.14;
            s.hii.push({
                x: Math.cos(ang) * d,
                y: Math.sin(ang) * d,
                z: (s.random() - 0.5) * 0.03,
                r: 0.022 + s.random() * 0.05,
                a: 0.3 + s.random() * 0.4
            });
        }

        /* Далёкие галактики фона */
        s.far = [];
        for (let i = 0; i < 130; i++) {
            s.far.push({
                x: s.random(),
                y: s.random(),
                r: 0.5 + s.random() * 1.6,
                a: 0.10 + s.random() * 0.26,
                rot: s.random() * SS.TAU,
                elong: 0.3 + s.random() * 0.6
            });
        }

        /* Пылевые прожилки — тёмные полосы вдоль рукавов */
        s.lanes = [];
        for (let i = 0; i < 46; i++) {
            const arm = i % arms;
            const armAngle = (arm / arms) * SS.TAU;
            const d = 0.13 + s.random() * 0.6;
            s.lanes.push({
                ang: armAngle + Math.log(1 + d * 10) * 1.42 + (s.random() - 0.5) * 0.07,
                dist: d,
                len: 0.1 + s.random() * 0.17,
                width: 0.006 + s.random() * 0.013,
                a: 0.3 + s.random() * 0.4
            });
        }

        /* Слой пыли половинного разрешения — для мягкого свечения */
        s.dust = document.createElement('canvas');
        s.dust.width = Math.max(2, Math.round(s.w / 2));
        s.dust.height = Math.max(2, Math.round(s.h / 2));
        s.dustCtx = s.dust.getContext('2d');

        s.sx = new Float32Array(total);
        s.sy = new Float32Array(total);
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        /* Фон: глубокий сине-чёрный с холодным свечением справа */
        const bg = ctx.createRadialGradient(w * 0.62, h * 0.44, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.9);
        bg.addColorStop(0, '#0a0e1e');
        bg.addColorStop(0.45, '#05070f');
        bg.addColorStop(1, '#010103');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        this.drawFar(s);

        /* Облёт камеры: угол растёт, наклон покачивается — сцена «дышит» */
        const orbit = t * 0.05 + 0.4;
        const tiltX = -0.52 + Math.sin(t * 0.11) * 0.14;
        const scale = Math.min(w, h) * 0.33;
        const cx = w * 0.5 + Math.sin(t * 0.07) * w * 0.03;
        const cy = h * 0.5 + Math.cos(t * 0.09) * h * 0.025;

        const cosO = Math.cos(orbit);
        const sinO = Math.sin(orbit);
        const cosT = Math.cos(tiltX);
        const sinT = Math.sin(tiltX);
        const focal = 2.4;

        /* Проекция всех звёзд — один проход */
        for (let i = 0; i < s.total; i++) {
            const x0 = s.px[i];
            const y0 = s.py[i];
            // Поворот галактики в её плоскости
            const x1 = x0 * cosO - y0 * sinO;
            const y1 = x0 * sinO + y0 * cosO;
            // Наклон камеры
            const y2 = y1 * cosT - s.pz[i] * sinT;
            const z2 = y1 * sinT + s.pz[i] * cosT;

            const depth = z2 + focal;
            if (depth <= 0.15) {
                s.sx[i] = -1e5;
                continue;
            }
            const k = (scale * focal) / depth;
            s.sx[i] = cx + x1 * k;
            s.sy[i] = cy + y2 * k;
        }

        this.drawDust(s);
        this.drawHII(s, cx, cy, scale, cosO, sinO, cosT, sinT, focal);
        this.drawLanes(s, cx, cy, scale, cosO, sinO, cosT, sinT, focal);
        this.drawCore(s, cx, cy, scale, t);
        this.drawBright(s, t);

        SS.vignette(ctx, w, h, 0.88);
    },

    /** Далёкие галактики: маленькие размытые эллипсы. */
    drawFar(s) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.far.length; i++) {
            const f = s.far[i];
            ctx.save();
            ctx.translate(f.x * w, f.y * h);
            ctx.rotate(f.rot);
            ctx.fillStyle = 'rgba(178,200,255,' + f.a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.ellipse(0, 0, f.r * 2.0, f.r * f.elong, 0, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }
        ctx.restore();
    },

    /** Звёздная пыль: рисуем в половинный слой и растягиваем с blur. */
    drawDust(s) {
        const dctx = s.dustCtx;
        const dw = s.dust.width;
        const dh = s.dust.height;
        const kx = dw / s.w;
        const ky = dh / s.h;

        dctx.clearRect(0, 0, dw, dh);
        dctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.total; i++) {
            if (s.sx[i] < -9999) continue;
            const px = s.sx[i] * kx;
            const py = s.sy[i] * ky;
            if (px < -8 || px > dw + 8 || py < -8 || py > dh + 8) continue;

            const d = s.dist[i];
            // Ядро тёплое, рукава холодные — так галактика читается объёмной
            let hue, sat;
            if (d < 0.16) {
                hue = 42;
                sat = 70;
            } else if (s.kind[i] === 1) {
                /* Межрукавный диск — старые звёзды: тёплый жёлтый,
                 * заметно тусклее рукавов */
                hue = 38;
                sat = 30;
            } else if (d < 0.45) {
                hue = 205;
                sat = 20;
            } else {
                hue = 224;
                sat = 60;
            }
            let a = 0.10 + (1 - Math.min(1, d) * 0.5) * 0.24;
            if (s.kind[i] === 1) a *= 0.34;
            dctx.fillStyle = SS.hsl(hue, sat, 80, a.toFixed(3));
            const r = Math.max(0.9, s.size[i] * 0.8);
            dctx.fillRect(px, py, r, r);
        }

        dctx.globalCompositeOperation = 'source-over';

        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Два прохода вместо одного. Первый — широкий и мягкий: он
         * заполняет разрывы между квадратиками пыли и делает рукав
         * сплошным. Второй — узкий: возвращает структуру, иначе
         * рукав превращается в ровное светящееся поле.
         *
         * Без широкого прохода половинный слой при растяжении даёт
         * блочные рваные края — видно отдельные квадраты. */
        const wide = Math.max(2, Math.round(7 * s.quality));
        ctx.filter = 'blur(' + wide + 'px)';
        ctx.globalAlpha = 0.40;
        ctx.drawImage(s.dust, 0, 0, w, h);

        ctx.filter = 'blur(' + Math.round(2 * s.quality) + 'px)';
        ctx.globalAlpha = 0.55;
        ctx.drawImage(s.dust, 0, 0, w, h);

        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Розовые облака водорода — там, где в галактике рождаются звёзды. */
    drawHII(s, cx, cy, scale, cosO, sinO, cosT, sinT, focal) {
        const { ctx, t } = s;
        const breath = 0.85 + 0.15 * Math.sin(t * 0.26);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.hii.length; i++) {
            const c = s.hii[i];
            const x0 = c.x * cosO - c.y * sinO;
            const y0 = c.x * sinO + c.y * cosO;
            const y1 = y0 * cosT - c.z * sinT;
            const z1 = y0 * sinT + c.z * cosT;
            const depth = z1 + focal;
            if (depth <= 0.15) continue;

            const k = (scale * focal) / depth;
            const px = cx + x0 * k;
            const py = cy + y1 * k;
            const r = c.r * k;
            // Работает и «изнутри» рукава, и снаружи — цвет один
            SS.glow(ctx, px, py, r * 1.7, 'rgba(255,120,175,0.9)', c.a * 0.4 * breath);
            SS.glow(ctx, px, py, r * 0.8, 'rgba(255,200,225,0.95)', c.a * 0.35 * breath);
        }
        ctx.restore();
    },

    /** Тёмные пылевые прожилки: гасят звёзды, создавая рельеф диска. */
    drawLanes(s, cx, cy, scale, cosO, sinO, cosT, sinT, focal) {
        const { ctx, t } = s;
        ctx.save();
        for (let i = 0; i < s.lanes.length; i++) {
            const L = s.lanes[i];
            for (let k = 0; k < 5; k++) {
                const p = k / 4;
                const d = L.dist + p * L.len;
                const spiral = L.ang + Math.log(1 + d * 10) * 0.42;
                const x0 = Math.cos(spiral) * d;
                const y0 = Math.sin(spiral) * d;
                const z0 = (p - 0.5) * 0.01;

                const x1 = x0 * cosO - y0 * sinO;
                const y1 = x0 * sinO + y0 * cosO;
                const y2 = y1 * cosT - z0 * sinT;
                const z2 = y1 * sinT + z0 * cosT;
                const depth = z2 + focal;
                if (depth <= 0.15) continue;

                const kk = (scale * focal) / depth;
                const px = cx + x1 * kk;
                const py = cy + y2 * kk;
                const r = L.width * kk * 2.2;
                const a = L.a * (0.6 + 0.4 * Math.sin(t * 0.4 + i));

                const grad = ctx.createRadialGradient(px, py, 0, px, py, r);
                grad.addColorStop(0, 'rgba(10,7,14,' + (a * 0.8).toFixed(3) + ')');
                grad.addColorStop(1, 'rgba(10,7,14,0)');
                ctx.fillStyle = grad;
                ctx.beginPath();
                ctx.arc(px, py, r, 0, SS.TAU);
                ctx.fill();
            }
        }
        ctx.restore();
    },

    /** Ядро: балдж тёплого света, поверх — точечный блик. */
    drawCore(s, cx, cy, scale, t) {
        const { ctx } = s;
        const breath = 0.9 + 0.1 * Math.sin(t * 0.32);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, cx, cy, scale * 0.5 * breath, 'rgba(255,212,150,0.9)', 0.28);
        SS.glow(ctx, cx, cy, scale * 0.14 * breath, 'rgba(255,248,228,1)', 0.72);
        SS.glow(ctx, cx, cy, scale * 0.035, 'rgba(255,255,255,1)', 0.95);
        ctx.restore();
    },

    /** Крупные яркие звёзды поверх пыли — резкость на полном разрешении. */
    drawBright(s, t) {
        const { ctx, w, h } = s;
        for (let i = 0; i < s.total; i++) {
            if (s.sx[i] < -9999) continue;
            if (s.size[i] < 1.85) continue;
            const px = s.sx[i];
            const py = s.sy[i];
            if (px < -4 || px > w + 4 || py < -4 || py > h + 4) continue;

            const warm = s.dist[i] < 0.22;
            const a = 0.34 + 0.4 * Math.sin(t * 1.2 + i * 0.7);
            ctx.fillStyle = warm
                ? 'rgba(255,242,212,' + a.toFixed(3) + ')'
                : 'rgba(216,234,255,' + a.toFixed(3) + ')';
            const r = s.size[i] * 0.36;
            ctx.fillRect(px, py, r, r);
        }
    }
});
