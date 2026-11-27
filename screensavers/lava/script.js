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

    /* ------------------------------------------------------------------ */
    /* Дешёвый блюр вместо ctx.filter                                      */
    /* ------------------------------------------------------------------ */

    /* ctx.filter = 'blur(Npx)' заставляет движок каждый кадр прогонять фильтр
     * по всему полотну. На полноэкранном слое это стоит десятки миллисекунд:
     * замеры давали 1-7 fps там, где без фильтра 50-60.
     *
     * Тот же результат дешевле: уменьшить картинку в несколько раз и
     * растянуть обратно с билинейной интерполяцией. Мягкость та же, цена —
     * копирование маленького буфера. Мелкие объекты (туманность-спрайт,
     * щупальце) по-прежнему идут через настоящий filter: там он дёшев.
     */
    const SOFT = new WeakMap();

    function installSoftBlur() {
        if (typeof CanvasRenderingContext2D === 'undefined') return;
        const proto = CanvasRenderingContext2D.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, 'filter');
        if (!desc || !desc.set) return;

        /* Режим: по умолчанию дешёвая подмена; ?blur=raw — честный filter,
         * ?blur=off — без размытия совсем (для замеров). */
        const Q = new URLSearchParams(location.search);
        const MODE = Q.get('blur') || 'soft';

        const BLUR_RE = /^blur\(\s*([\d.]+)px\s*\)$/;
        /* Перехватываем любой радиус. Мелкий blur(1px) на крупной фигуре тоже
         * дорог: замер aquarium давал 3 fps против 60 без фильтров. */
        const MIN_RADIUS = 0;
        Object.defineProperty(proto, 'filter', {
            configurable: true,
            get() {
                return desc.get.call(this);
            },
            set(value) {
                const m = typeof value === 'string' ? BLUR_RE.exec(value.trim()) : null;
                const radius = m ? parseFloat(m[1]) : 0;
                const st = SOFT.get(this) || { radius: 0, tmp: null, proj: null };
                if (MODE === 'raw') {
                    st.radius = 0;
                    SOFT.set(this, st);
                    desc.set.call(this, value);
                    return;
                }
                if (MODE === 'off') {
                    st.radius = 0;
                    SOFT.set(this, st);
                    desc.set.call(this, 'none');
                    return;
                }
                if (MODE === 'skip') {
                    /* Совсем без размытия: крупное пятно рисуется резко */
                    st.radius = 0;
                    SOFT.set(this, st);
                    desc.set.call(this, 'none');
                    return;
                }
                if (radius >= MIN_RADIUS) {
                    st.radius = radius;
                    SOFT.set(this, st);
                    desc.set.call(this, 'none');
                    return;
                }
                st.radius = 0;
                SOFT.set(this, st);
                desc.set.call(this, value);
            }
        });

        /* save/restore восстанавливают настоящий filter, но не наш архив
         * радиуса. Без этого сохранённый blur «протекал» на следующие
         * drawImage даже после restore — и полноэкранный слой попадал в
         * дорогую ветку. Держим стек сами. */
        const origSave = proto.save;
        const origRestore = proto.restore;
        const STACK = new WeakMap();
        proto.save = function softSave(...args) {
            const st = SOFT.get(this);
            const stack = STACK.get(this) || [];
            stack.push(st ? st.radius : 0);
            STACK.set(this, stack);
            return origSave.apply(this, args);
        };
        proto.restore = function softRestore(...args) {
            const r = origRestore.apply(this, args);
            const stack = STACK.get(this);
            const st = SOFT.get(this);
            if (stack && st) st.radius = stack.length ? stack.pop() : 0;
            return r;
        };

        const draw = proto.drawImage;

        /* Заливка и обводка с blur: настоящий фильтр на крупной фигуре стоит
         * как полноэкранный блюр (замер: 6 fps вместо 60). Рисуем резко —
         * полупрозрачные слои всё равно дают мягкий край. */
        for (const name of ['fill', 'stroke']) {
            const orig = proto[name];
            if (!orig) continue;
            proto[name] = function softPaint(...args) {
                const st = SOFT.get(this);
                if (!st || !st.radius) return orig.apply(this, args);
                return orig.apply(this, args);
            };
        }
        proto.drawImage = function softDrawImage(img, ...rest) {
            const st = SOFT.get(this);
            if (!st || !st.radius) return draw.apply(this, [img, ...rest]);

            /* Разбираем аргументы: 3, 5 или 9 штук */
            let sx = 0;
            let sy = 0;
            let sw = img.width;
            let sh = img.height;
            let dx;
            let dy;
            let dw;
            let dh;
            if (rest.length === 2) {
                dx = rest[0];
                dy = rest[1];
                dw = sw;
                dh = sh;
            } else if (rest.length === 4) {
                dx = rest[0];
                dy = rest[1];
                dw = rest[2];
                dh = rest[3];
            } else if (rest.length === 8) {
                sx = rest[0];
                sy = rest[1];
                sw = rest[2];
                sh = rest[3];
                dx = rest[4];
                dy = rest[5];
                dw = rest[6];
                dh = rest[7];
            } else {
                return draw.apply(this, [img, ...rest]);
            }
            if (!(dw > 0 && dh > 0) || !(sw > 0 && sh > 0)) return draw.apply(this, [img, ...rest]);

            /* Заметно ли это на кадре: пятно должно быть крупным */
            const cw = this.canvas.width;
            const ch = this.canvas.height;
            const big = Math.abs(dw) >= cw * 0.30 || Math.abs(dh) >= ch * 0.25;
            if (!big) {
                desc.set.call(this, 'blur(' + st.radius + 'px)');
                try {
                    return draw.apply(this, [img, ...rest]);
                } finally {
                    desc.set.call(this, 'none');
                }
            }

            /* Крупное пятно размывать незачем, если источник уже мелкий
             * (низкодетальный слой, растянутый на экран): интерполяция при
             * растяжении даёт ту же мягкость бесплатно. Настоящий блюр нужен
             * только когда источник детальный. */
            const srcDetail = Math.max(sw, sh) / Math.max(64, Math.abs(dw));
            if (srcDetail <= 0.5) {
                return draw.apply(this, [img, ...rest]);
            }

            /* Уменьшенная копия: во столько раз мельче, насколько крупный блюр */
            const factor = Math.min(8, Math.max(2, Math.round(st.radius / 2.5)));
            const tw = Math.max(1, Math.round(sw / factor));
            const th = Math.max(1, Math.round(sh / factor));
            let tmp = st.tmp;
            if (!tmp) {
                tmp = document.createElement('canvas');
                st.tmp = tmp;
            }
            if (tmp.width !== tw || tmp.height !== th) {
                tmp.width = tw;
                tmp.height = th;
            }
            const tctx = tmp.getContext('2d');
            tctx.globalCompositeOperation = 'copy';
            tctx.imageSmoothingEnabled = true;
            tctx.imageSmoothingQuality = 'low';
            tctx.drawImage(img, sx, sy, sw, sh, 0, 0, tw, th);
            tctx.globalCompositeOperation = 'source-over';

            const prevSmooth = this.imageSmoothingEnabled;
            this.imageSmoothingEnabled = true;
            /* 'high' в software-растре стоит как настоящий блюр: на полный
             * экран разница в разы, а на глаз её не видно */
            this.imageSmoothingQuality = 'low';
            draw.call(this, tmp, 0, 0, tw, th, dx, dy, dw, dh);
            this.imageSmoothingEnabled = prevSmooth;
        };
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

    installSoftBlur();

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
/* Lava — лавовая лампа.
 *
 * Поле метаболов считается на сетке 1/6 разрешения в «квадратных» координатах
 * (ось X нормирована по высоте, чтобы капли остались круглыми), затем
 * раскрашивается палитрой «бордовая корка → оранжевый → жёлтое ядро»,
 * обрезается силуэтом колбы и растягивается на экран.
 *
 * Слои: комната → ореол → жидкость → блик стекла → пузырьки → отсвет на полу.
 */
SS.start({
    title: 'Lava',

    init(s) {
        s.noise = SS.makeNoise(777);
        s.random = SS.rng(555);

        // Поле: разрешение по высоте фиксировано, по ширине — по аспекту
        s.gh = 300;
        s.gw = Math.max(160, Math.round((300 * s.w) / s.h));
        s.canvasLow = document.createElement('canvas');
        s.canvasLow.width = s.gw;
        s.canvasLow.height = s.gh;
        s.lowCtx = s.canvasLow.getContext('2d');
        s.image = s.lowCtx.createImageData(s.gw, s.gh);

        // Капли. Позиции в долях колбы: x 0..1, y 0..1
        s.blobs = [];
        const defs = [
            { x: 0.50, amp: 0.42, period: 22, phase: 0.00, r: 0.105 },
            { x: 0.34, amp: 0.30, period: 29, phase: 0.31, r: 0.078 },
            { x: 0.66, amp: 0.33, period: 34, phase: 0.62, r: 0.086 },
            { x: 0.44, amp: 0.20, period: 17, phase: 0.83, r: 0.058 },
            { x: 0.58, amp: 0.26, period: 25, phase: 0.44, r: 0.068 },
            { x: 0.50, amp: 0.14, period: 13, phase: 0.70, r: 0.048 },
            { x: 0.28, amp: 0.36, period: 31, phase: 0.15, r: 0.062 },
            { x: 0.72, amp: 0.22, period: 19, phase: 0.55, r: 0.055 }
        ];
        for (let i = 0; i < defs.length; i++) {
            const d = defs[i];
            s.blobs.push({
                x0: d.x,
                amp: d.amp,
                period: d.period,
                phase: d.phase,
                r: d.r,
                wobble: 0.05 + s.random() * 0.07,
                wobbleSpeed: 0.2 + s.random() * 0.45
            });
        }

        // Пузырьки
        s.bubbles = [];
        for (let i = 0; i < 55; i++) {
            s.bubbles.push({
                x: 0.12 + s.random() * 0.76,
                r: 0.6 + s.random() * 2.4,
                speed: 0.018 + s.random() * 0.05,
                phase: s.random()
            });
        }
    },

    frame(s) {
        const flask = this.geometry(s);
        this.drawRoom(s, flask);
        this.renderFluid(s, flask);
        this.drawGlass(s, flask);
        this.drawBubbles(s, flask);
        this.drawFloorLight(s, flask);
        SS.vignette(s.ctx, s.w, s.h, 0.92);
    },

    /** Узкая колба-«капля» по центру экрана. */
    geometry(s) {
        const { w, h } = s;
        const bodyW = Math.min(w * 0.20, h * 0.26);
        const topY = h * 0.13;
        const baseY = h * 0.86;
        return {
            cx: w * 0.5,
            topY: topY,
            baseY: baseY,
            bodyW: bodyW,
            neckW: bodyW * 0.42,
            height: baseY - topY
        };
    },

    drawRoom(s, flask) {
        const { ctx, w, h } = s;

        const bg = ctx.createRadialGradient(flask.cx, flask.baseY, 0, flask.cx, flask.baseY, Math.max(w, h) * 0.9);
        bg.addColorStop(0, '#170a05');
        bg.addColorStop(0.30, '#0c0604');
        bg.addColorStop(1, '#030202');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Ореол вокруг колбы
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, flask.cx, flask.baseY - flask.height * 0.5, flask.bodyW * 3.0, 'rgba(255,110,30,0.55)', 0.24);
        SS.glow(ctx, flask.cx, flask.baseY - flask.height * 0.22, flask.bodyW * 1.7, 'rgba(255,155,55,0.55)', 0.22);
        ctx.restore();
    },

    renderFluid(s, flask) {
        const { gw, gh, image, noise, ctx } = s;
        const data = image.data;
        const W = s.w;
        const H = s.h;

        // Работаем в пикселях экрана: капли остаются круглыми при любом аспекте
        const blobs = [];
        for (let i = 0; i < s.blobs.length; i++) {
            const b = s.blobs[i];
            const cycle = (s.t / b.period + b.phase) % 1;
            const tri = Math.abs(cycle * 2 - 1);
            const eased = SS.smoothstep(tri);
            const speed = Math.abs(1 - tri * 2);
            const cx = flask.cx + (b.x0 - 0.5) * flask.bodyW * 1.5 + Math.sin(s.t * b.wobbleSpeed + i * 2.1) * b.wobble * flask.bodyW * 1.2;
            // Жидкость ходит от верха горлышка к основанию
            const cy = flask.topY + flask.height * 0.10 + eased * flask.height * 0.72;
            blobs.push({
                cx: cx,
                cy: cy,
                r: b.r * flask.height * 1.05 * (1 + speed * 0.12)
            });
        }

        for (let gy = 0; gy < gh; gy++) {
            const py = gy / (gh - 1);
            const sy = py * H;
            for (let gx = 0; gx < gw; gx++) {
                const px = gx / (gw - 1);
                const sx = px * W;

                // n: 1 в центре капли, 0 на границе; суммируется с плавным слиянием
                let n = 0;
                for (let i = 0; i < blobs.length; i++) {
                    const b = blobs[i];
                    const dx = sx - b.cx;
                    const dy = sy - b.cy;
                    const d2 = (dx * dx + dy * dy) / (b.r * b.r);
                    if (d2 >= 1) continue;
                    const v = 1 - d2 * d2;
                    n += v * v * v;
                }

                const idx = (gy * gw + gx) * 4;
                const grain = noise.fbm(px * 9, py * 7 + s.t * 0.03, 4, 2.1, 0.55);
                const grain2 = noise(px * 30 + s.t * 0.01, py * 26, 2);
                const v = n + (grain - 0.5) * 0.14;

                if (v < 0.10) {
                    const base = 7 + grain * 4;
                    const lightY = 1 - py * 0.45;
                    data[idx] = base * 2.1 * lightY + 5;
                    data[idx + 1] = base * 0.78 * lightY + 2;
                    data[idx + 2] = base * 0.42 * lightY + 1;
                    data[idx + 3] = 255;
                    continue;
                }

                // 0 — кромка корки, 1 — раскалённое ядро (плавно, без ступеней)
                const q = Math.min(1, Math.max(0, (v - 0.10) / 0.95));
                const core = q * q * (3 - 2 * q);

                // Непрерывная палитра: бордовая корка → оранжевое тело → жёлтое ядро
                const h1 = 348 + core * 48;
                const sat = 84 + core * 16;
                let l = 14 + Math.pow(core, 0.85) * 68;
                l += (grain - 0.5) * 9 + (grain2 - 0.5) * 4;

                // Мягкая кромка: пиксель плавно входит в массу, а не «включается»
                const edgeA = Math.min(1, Math.max(0, (v - 0.10) / 0.18));
                const bgR = 9 + grain * 6;
                const bgG = bgR * 0.42;
                const bgB = bgR * 0.22;

                const rgb = hslToRgb(h1, sat, Math.max(6, Math.min(96, l)) / 100);
                data[idx] = rgb[0] * edgeA + bgR * (1 - edgeA);
                data[idx + 1] = rgb[1] * edgeA + bgG * (1 - edgeA);
                data[idx + 2] = rgb[2] * edgeA + bgB * (1 - edgeA);
                data[idx + 3] = 255;
                data[idx] = rgb[0];
                data[idx + 1] = rgb[1];
                data[idx + 2] = rgb[2];
                data[idx + 3] = 255;
            }
        }

        s.lowCtx.putImageData(image, 0, 0);

        ctx.save();
        this.clipFlask(s, flask);
        ctx.drawImage(s.canvasLow, 0, 0, gw, gh, 0, 0, s.w, s.h);
        // Мягкое свечение самой жидкости
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(22 * s.quality) + 'px)';
        ctx.globalAlpha = 0.30;
        ctx.drawImage(s.canvasLow, 0, 0, gw, gh, 0, 0, s.w, s.h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Силуэт колбы: узкое горлышко и пузатое тело. */
    clipFlask(s, flask) {
        const ctx = s.ctx;
        const cx = flask.cx;
        const top = flask.topY;
        const base = flask.baseY;
        const bodyW = flask.bodyW;
        const neckW = flask.neckW;
        const H = flask.height;

        ctx.beginPath();
        ctx.moveTo(cx - neckW * 0.5, top);
        ctx.bezierCurveTo(cx - neckW * 1.5, top + H * 0.12, cx - bodyW * 0.96, top + H * 0.40, cx - bodyW, base - H * 0.11);
        ctx.quadraticCurveTo(cx - bodyW * 0.97, base, cx - bodyW * 0.50, base);
        ctx.lineTo(cx + bodyW * 0.50, base);
        ctx.quadraticCurveTo(cx + bodyW * 0.97, base, cx + bodyW, base - H * 0.11);
        ctx.bezierCurveTo(cx + bodyW * 0.96, top + H * 0.40, cx + neckW * 1.5, top + H * 0.12, cx + neckW * 0.5, top);
        ctx.closePath();
        ctx.clip();
    },

    drawGlass(s, flask) {
        const { ctx } = s;
        const cx = flask.cx;
        const bodyW = flask.bodyW;
        const H = flask.height;

        // Широкий блик по левой кромке
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        ctx.moveTo(cx - bodyW * 0.62, flask.topY + H * 0.20);
        ctx.quadraticCurveTo(cx - bodyW * 0.80, flask.topY + H * 0.55, cx - bodyW * 0.60, flask.baseY - H * 0.14);
        ctx.strokeStyle = 'rgba(255,215,185,0.13)';
        ctx.lineWidth = bodyW * 0.14;
        ctx.lineCap = 'round';
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(cx - bodyW * 0.60, flask.topY + H * 0.26);
        ctx.quadraticCurveTo(cx - bodyW * 0.74, flask.topY + H * 0.55, cx - bodyW * 0.57, flask.baseY - H * 0.20);
        ctx.strokeStyle = 'rgba(255,250,235,0.28)';
        ctx.lineWidth = bodyW * 0.022;
        ctx.stroke();

        // Ответный тонкий блик справа
        ctx.beginPath();
        ctx.moveTo(cx + bodyW * 0.74, flask.topY + H * 0.34);
        ctx.quadraticCurveTo(cx + bodyW * 0.86, flask.topY + H * 0.58, cx + bodyW * 0.70, flask.baseY - H * 0.22);
        ctx.strokeStyle = 'rgba(255,190,140,0.10)';
        ctx.lineWidth = bodyW * 0.03;
        ctx.stroke();
        ctx.restore();

        // Металлическое основание
        const baseTop = flask.baseY;
        const baseH = s.h * 0.045;
        const g = ctx.createLinearGradient(cx - bodyW, baseTop, cx + bodyW, baseTop + baseH);
        g.addColorStop(0, '#0e0607');
        g.addColorStop(0.16, '#3a2320');
        g.addColorStop(0.45, '#1d100e');
        g.addColorStop(0.80, '#341d1a');
        g.addColorStop(1, '#080405');
        ctx.beginPath();
        ctx.moveTo(cx - bodyW * 0.90, baseTop);
        ctx.lineTo(cx + bodyW * 0.90, baseTop);
        ctx.lineTo(cx + bodyW * 1.06, baseTop + baseH);
        ctx.lineTo(cx - bodyW * 1.06, baseTop + baseH);
        ctx.closePath();
        ctx.fillStyle = g;
        ctx.fill();

        // Тёплая кромка базы
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const rim = ctx.createLinearGradient(cx - bodyW, baseTop, cx + bodyW, baseTop);
        rim.addColorStop(0, 'rgba(255,140,60,0)');
        rim.addColorStop(0.30, 'rgba(255,175,95,0.50)');
        rim.addColorStop(0.70, 'rgba(255,140,60,0.40)');
        rim.addColorStop(1, 'rgba(255,140,60,0)');
        ctx.fillStyle = rim;
        ctx.fillRect(cx - bodyW, baseTop - 2, bodyW * 2, 2.5);
        ctx.restore();

        // Крышка горлышка
        ctx.beginPath();
        ctx.ellipse(cx, flask.topY, flask.neckW * 0.55, flask.neckW * 0.16, 0, 0, SS.TAU);
        ctx.fillStyle = '#26150f';
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,150,80,0.30)';
        ctx.lineWidth = 1.1;
        ctx.stroke();
    },

    drawBubbles(s, flask) {
        const { ctx } = s;
        const cx = flask.cx;
        const bodyW = flask.bodyW;
        const H = flask.height;

        ctx.save();
        this.clipFlask(s, flask);
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.bubbles.length; i++) {
            const b = s.bubbles[i];
            const cycle = (s.t * b.speed + b.phase) % 1;
            const y = flask.baseY - H * 0.06 - cycle * H * 0.88;
            const narrow = 1 - Math.pow(cycle, 2.0) * 0.78;
            const x = cx + (b.x - 0.5) * bodyW * 2 * narrow;
            if (Math.abs(x - cx) > bodyW * 1.05) continue;

            const a = 0.12 + 0.30 * Math.sin(cycle * Math.PI);
            const r = b.r * (1 + cycle * 0.6);
            const grad = ctx.createRadialGradient(x - r * 0.35, y - r * 0.35, 0, x, y, r);
            grad.addColorStop(0, 'rgba(255,235,180,' + a.toFixed(3) + ')');
            grad.addColorStop(0.6, 'rgba(255,150,60,' + (a * 0.45).toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(255,90,20,0)');
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(x, y, r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawFloorLight(s, flask) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        const pulse = 0.75 + 0.25 * Math.sin(s.t * 0.35);
        SS.glow(ctx, flask.cx, flask.baseY + h * 0.03, flask.bodyW * 2.4, 'rgba(255,120,40,0.5)', 0.12 * pulse);

        // Пятно отсвета на полу
        ctx.save();
        ctx.translate(flask.cx, flask.baseY + h * 0.045);
        ctx.scale(1, 0.18);
        const refl = ctx.createRadialGradient(0, 0, 0, 0, 0, flask.bodyW * 2.8);
        refl.addColorStop(0, 'rgba(255,140,60,0.22)');
        refl.addColorStop(1, 'rgba(255,80,10,0)');
        ctx.fillStyle = refl;
        ctx.beginPath();
        ctx.arc(0, 0, flask.bodyW * 2.8, 0, SS.TAU);
        ctx.fill();
        ctx.restore();

        ctx.restore();
    }
});

/** HSL(0..360, 0..100, 0..1) → [r, g, b] 0..255. */
function hslToRgb(hDeg, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const hp = (((hDeg % 360) + 360) % 360) / 60;
    const x = c * (1 - Math.abs((hp % 2) - 1));
    let r = 0;
    let g = 0;
    let b = 0;
    if (hp < 1) { r = c; g = x; }
    else if (hp < 2) { r = x; g = c; }
    else if (hp < 3) { g = c; b = x; }
    else if (hp < 4) { g = x; b = c; }
    else if (hp < 5) { r = x; b = c; }
    else { r = c; b = x; }
    const m = l - c / 2;
    return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}
