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
/* Bamboo Clock — часы из бамбука, где время идёт, как на водяных часах.
 *
 * Это часы: время берётся из системы, а не из времени работы сцены.
 *
 * Слои: стена из бабмуковых планок с прожилками → циферблат из среза
 * бамбука с годовыми кольцами → бамбуковые метки и цифры → стрелки,
 * вырезанные из бамбука → бамбуковый маятник, качающийся в такт секундам →
 * лист бамбука в углу.
 *
 * Приём. Бамбук узнаётся по двум вещам: продольным волокнам и поперечным
 * узлам. Волокна — тонкие линии вдоль заготовки, узлы — короткие выпуклые
 * полосы поперёк. Циферблат сделан из среза: это концентрические круги
 * годовых колец, а не однотонная заливка.
 */
SS.start({
    title: 'Bamboo Clock',

    init(s) {
        s.random = SS.rng(4040);
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        s.cx = w * 0.5;
        s.cy = h * 0.48;
        s.R = Math.min(w, h) * 0.34;
        if (s._w === w && s._h === h) return;
        s._w = w;
        s._h = h;

        const rnd = s.random;
        /* Планки стены */
        s.planks = [];
        for (let i = 0; i < 9; i++) {
            s.planks.push({ x: (i / 9) * w, w: w / 9, tone: 0.35 + rnd() * 0.4, knots: rnd() });
        }
        /* Кольца среза */
        s.rings = [];
        for (let i = 0; i < 22; i++) {
            s.rings.push({ r: 0.12 + i * 0.042 + rnd() * 0.008, a: 0.06 + rnd() * 0.10 });
        }
    },

    hours(s) {
        const d = new Date();
        return {
            h: d.getHours() % 12,
            m: d.getMinutes(),
            sec: d.getSeconds() + d.getMilliseconds() / 1000
        };
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        this.layout(s);
        const R = s.R;
        const cx = s.cx;
        const cy = s.cy;

        /* --- Стена из бамбука --- */
        const bg = ctx.createLinearGradient(0, 0, w * 0.4, h);
        bg.addColorStop(0, '#5a4425');
        bg.addColorStop(0.5, '#3e2e18');
        bg.addColorStop(1, '#22190d');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        for (let i = 0; i < s.planks.length; i++) {
            const p = s.planks[i];
            const g = ctx.createLinearGradient(p.x, 0, p.x + p.w, 0);
            g.addColorStop(0, 'hsl(40,35%,' + (18 + p.tone * 10).toFixed(0) + '%)');
            g.addColorStop(0.5, 'hsl(38,40%,' + (26 + p.tone * 14).toFixed(0) + '%)');
            g.addColorStop(1, 'hsl(36,35%,' + (14 + p.tone * 8).toFixed(0) + '%)');
            ctx.fillStyle = g;
            ctx.fillRect(p.x, 0, p.w - 2, h);

            /* Волокна вдоль планки */
            ctx.beginPath();
            for (let k = 0; k < 6; k++) {
                const fx = p.x + ((k + 0.5) / 6) * p.w;
                ctx.moveTo(fx, 0);
                ctx.lineTo(fx + Math.sin(k * 2.1 + p.knots) * 3, h);
            }
            ctx.strokeStyle = 'rgba(20,12,4,0.25)';
            ctx.lineWidth = 1;
            ctx.stroke();
        }

        /* --- Циферблат --- */
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, SS.TAU);
        const disc = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.3, R * 0.05, cx, cy, R);
        disc.addColorStop(0, '#e8cf94');
        disc.addColorStop(0.55, '#d4b16c');
        disc.addColorStop(1, '#9a7a40');
        ctx.fillStyle = disc;
        ctx.fill();

        /* Годовые кольца среза */
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, R, 0, SS.TAU);
        ctx.clip();
        for (let i = 0; i < s.rings.length; i++) {
            const rg = s.rings[i];
            ctx.beginPath();
            ctx.arc(cx + R * 0.04, cy + R * 0.03, R * rg.r, 0, SS.TAU);
            ctx.strokeStyle = 'rgba(120,85,40,' + rg.a.toFixed(3) + ')';
            ctx.lineWidth = 1 + i * 0.06;
            ctx.stroke();
        }
        /* Сердцевина */
        const heart = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * 0.15);
        heart.addColorStop(0, 'rgba(120,85,40,0.30)');
        heart.addColorStop(1, 'rgba(120,85,40,0)');
        ctx.fillStyle = heart;
        ctx.fillRect(cx - R * 0.2, cy - R * 0.2, R * 0.4, R * 0.4);
        ctx.restore();

        /* --- Метки и цифры --- */
        const roman = ['XII', 'I', 'II', 'III', 'IIII', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI'];
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = Math.round(R * 0.10) + 'px Georgia, serif';
        for (let i = 0; i < 12; i++) {
            const a = (i / 12) * SS.TAU - Math.PI / 2;
            /* Бамбуковые колышки вместо делений */
            ctx.save();
            ctx.translate(cx + Math.cos(a) * R * 0.84, cy + Math.sin(a) * R * 0.84);
            ctx.rotate(a + Math.PI / 2);
            ctx.fillStyle = 'rgba(70,48,20,0.75)';
            ctx.fillRect(-R * 0.018, -R * 0.075, R * 0.036, R * 0.15);
            ctx.fillStyle = 'rgba(220,195,140,0.45)';
            ctx.fillRect(-R * 0.018, -R * 0.075, R * 0.012, R * 0.15);
            ctx.restore();

            ctx.fillStyle = 'rgba(52,34,14,0.80)';
            ctx.fillText(roman[i], cx + Math.cos(a) * R * 0.66, cy + Math.sin(a) * R * 0.66);
        }

        /* --- Маятник: качается по секундам --- */
        const now = this.hours(s);
        const swing = Math.sin(now.sec * Math.PI) * 0.30;
        const pivotY = cy + R * 0.10;
        ctx.save();
        ctx.translate(cx, pivotY);
        ctx.rotate(swing);
        /* Штанга */
        ctx.fillStyle = 'rgba(60,42,18,0.9)';
        ctx.fillRect(-R * 0.012, 0, R * 0.024, R * 0.85);
        /* Диск маятника из среза */
        const pend = ctx.createRadialGradient(-R * 0.02, R * 0.90, R * 0.01, 0, R * 0.94, R * 0.13);
        pend.addColorStop(0, '#f0dcaa');
        pend.addColorStop(0.7, '#c9a868');
        pend.addColorStop(1, '#7a5a28');
        ctx.beginPath();
        ctx.arc(0, R * 0.94, R * 0.13, 0, SS.TAU);
        ctx.fillStyle = pend;
        ctx.fill();
        ctx.restore();

        /* --- Стрелки из бамбука --- */
        const hourA = ((now.h + now.m / 60) / 12) * SS.TAU - Math.PI / 2;
        const minA = (now.m / 60) * SS.TAU - Math.PI / 2;
        const secA = (now.sec / 60) * SS.TAU - Math.PI / 2;

        const hand = (a, len, wid, hue) => {
            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(a);
            ctx.beginPath();
            ctx.moveTo(-wid, 0);
            ctx.lineTo(-wid * 0.4, -len);
            ctx.lineTo(0, -len - wid * 1.3);
            ctx.lineTo(wid * 0.4, -len);
            ctx.lineTo(wid, 0);
            ctx.closePath();
            const g = ctx.createLinearGradient(-wid, 0, wid, 0);
            g.addColorStop(0, 'hsl(' + hue + ',55%,45%)');
            g.addColorStop(0.4, 'hsl(' + hue + ',60%,72%)');
            g.addColorStop(1, 'hsl(' + hue + ',50%,38%)');
            ctx.fillStyle = g;
            ctx.fill();
            /* Линия излома по центру стрелки */
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(0, -len - wid * 1.2);
            ctx.strokeStyle = 'rgba(60,40,16,0.35)';
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.restore();
        };
        hand(hourA, R * 0.44, R * 0.040, 34);
        hand(minA, R * 0.62, R * 0.028, 36);
        hand(secA, R * 0.70, R * 0.012, 12);

        /* Ось */
        ctx.beginPath();
        ctx.arc(cx, cy, R * 0.045, 0, SS.TAU);
        ctx.fillStyle = '#3a2610';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx - R * 0.012, cy - R * 0.014, R * 0.015, 0, SS.TAU);
        ctx.fillStyle = 'rgba(240,220,170,0.7)';
        ctx.fill();

        /* --- Лист бамбука в углу --- */
        const lx = w * 0.92;
        const ly = h * 0.09;
        ctx.save();
        ctx.translate(lx, ly);
        ctx.rotate(0.5 + Math.sin(t * 0.5) * 0.05);
        const lg = ctx.createLinearGradient(0, 0, -h * 0.22, h * 0.06);
        lg.addColorStop(0, 'rgba(70,92,40,0.85)');
        lg.addColorStop(1, 'rgba(40,58,24,0.85)');
        ctx.fillStyle = lg;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(-h * 0.10, -h * 0.06, -h * 0.22, h * 0.02);
        ctx.quadraticCurveTo(-h * 0.10, h * 0.04, 0, 0);
        ctx.fill();
        ctx.restore();

        SS.vignette(ctx, w, h, 0.86);
    }
});
