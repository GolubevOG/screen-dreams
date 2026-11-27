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
/* Black Hole — чёрная дыра с аккреционным диском.
 *
 * Главный приём: диск рисуется в полярных координатах напрямую на холсте.
 * Спиральные волокна вещества — это ломаные, идущие от внутренней кромки
 * к внешней с закруткой и доплеровским усилением на ближней стороне
 * (левая половина диска летит на нас — она ярче и голубее, правая уходит
 * в красное). Излучение за горизонтом линзируется: над и под тенью
 * появляются дуги «второго изображения» диска.
 *
 * Слои (сзади вперёд):
 *   1. глубокий фон с холодной туманностью и звёздами
 *   2. дальняя половина диска (за тенью)
 *   3. фотонное кольцо + тень горизонта
 *   4. ближняя половина диска с яркостью и закруткой
 *   5. линзированные дуги над и под тенью
 *   6. свечение короны и виньетка
 */
SS.start({
    title: 'Black Hole',

    init(s) {
        s.rng = SS.rng(31337);

        s.low = document.createElement('canvas');
        s.low.width = Math.max(2, Math.round(s.w / 2));
        s.low.height = Math.max(2, Math.round(s.h / 2));
        s.lowCtx = s.low.getContext('2d');

        s.cx = s.w * 0.5;
        s.cy = s.h * 0.5;
        s.R = Math.min(s.w, s.h) * 0.125;       // радиус горизонта событий
        s.diskIn = s.R * 1.42;                   // внутренняя кромка диска
        s.diskOut = Math.min(s.w, s.h) * 0.70;   // внешняя кромка
        s.tilt = 0.30;                           // наклон диска: сплюснутость эллипса

        // Волокна диска. Каждое — свой радиус старта, шаг закрутки и яркость.
        s.filaments = [];
        for (let i = 0; i < 420; i++) {
            const u = Math.pow(s.rng(), 0.55);   // гуще у внутренней кромки
            s.filaments.push({
                r0: s.diskIn + (s.diskOut - s.diskIn) * u,
                span: 0.8 + s.rng() * 3.6,
                thick: 0.6 + s.rng() * 2.6,
                bright: 0.35 + s.rng() * 0.85,
                phase: s.rng() * SS.TAU,
                heat: s.rng()
            });
        }

        // Мелкая пыль в диске — точки, чтобы вещество не выглядело линиями
        s.grains = [];
        for (let i = 0; i < 1400; i++) {
            const u = Math.pow(s.rng(), 0.55);
            s.grains.push({
                r: s.diskIn + (s.diskOut - s.diskIn) * u,
                a: s.rng() * SS.TAU,
                omega: 0.55 / Math.pow(u + 0.25, 1.4), // кеплеровское вращение
                size: 0.4 + s.rng() * 1.5,
                heat: s.rng()
            });
        }

        s.stars = [];
        const n = Math.round((s.w * s.h) / 2600);
        for (let i = 0; i < n; i++) {
            s.stars.push({
                x: s.rng() * s.w,
                y: s.rng() * s.h,
                r: 0.3 + s.rng() * 1.4,
                phase: s.rng() * SS.TAU,
                sp: 0.3 + s.rng() * 1.2,
                warm: s.rng() > 0.85
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        const breathe = 0.5 + 0.5 * Math.sin(t * 0.24);
        const zoom = 1 + 0.045 * Math.sin(t * 0.21);   // дыхание сцены

        ctx.save();
        ctx.translate(s.cx, s.cy);
        ctx.scale(zoom, zoom);
        ctx.translate(-s.cx, -s.cy);

        this.drawSpace(s, breathe);
        this.drawHalo(s, breathe);
        this.buildDisk(s, breathe, false);
        this.compositeDisk(s, 0.75);
        this.drawShadow(s, breathe);
        this.buildDisk(s, breathe, true);
        this.compositeDisk(s, 1);
        this.drawShadowCore(s);
        this.drawNearArc(s, breathe);
        this.drawLens(s, breathe);
        this.drawStarsFront(s);

        ctx.restore();
        SS.vignette(ctx, w, h, 0.9);
    },

    drawSpace(s, breathe) {
        const { ctx, w, h } = s;
        const bg = ctx.createRadialGradient(s.cx, s.cy, 0, s.cx, s.cy, Math.hypot(w, h) * 0.62);
        bg.addColorStop(0, '#0a0a12');
        bg.addColorStop(0.42, '#070710');
        bg.addColorStop(1, '#020206');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.18, h * 0.20, Math.max(w, h) * 0.42, 'rgba(60,52,120,0.5)', 0.16 + breathe * 0.05);
        SS.glow(ctx, w * 0.86, h * 0.78, Math.max(w, h) * 0.40, 'rgba(96,44,60,0.5)', 0.13 + breathe * 0.04);
        ctx.restore();
    },

    drawStarsFront(s) {
        const { ctx, t } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const tw = 0.4 + 0.6 * Math.sin(t * st.sp + st.phase);
            const a = tw * 0.55;
            if (a < 0.03) continue;
            ctx.fillStyle = st.warm
                ? 'rgba(255,226,200,' + a.toFixed(3) + ')'
                : 'rgba(200,216,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /** Готовит offscreen-слой диска: nearHalf === false — дальняя половина, true — ближняя. */
    buildDisk(s, breathe, nearHalf) {
        const { lowCtx, w } = s;
        const sc = s.low.width / w;
        const t = s.t;

        lowCtx.setTransform(1, 0, 0, 1, 0, 0);
        lowCtx.clearRect(0, 0, s.low.width, s.low.height);
        lowCtx.save();
        lowCtx.scale(sc, sc);

        // Обрезаем слой половиной диска: дальняя — верх, ближняя — низ.
        // Так каждая половина рисуется независимо, без ветвлений в цикле.
        lowCtx.beginPath();
        if (nearHalf) lowCtx.rect(0, s.cy, w, s.h - s.cy);
        else lowCtx.rect(0, 0, w, s.cy);
        lowCtx.clip();

        lowCtx.globalCompositeOperation = 'lighter';
        lowCtx.lineCap = 'round';

        const cx = s.cx;
        const cy = s.cy;
        const tilt = s.tilt;

        for (let i = 0; i < s.filaments.length; i++) {
            const f = s.filaments[i];
            const u = (f.r0 - s.diskIn) / (s.diskOut - s.diskIn);
            const omega = 0.30 / Math.pow(u + 0.16, 1.3);
            const a0 = f.phase + t * omega;
            const steps = 14;

            lowCtx.beginPath();
            for (let p = 0; p <= steps; p++) {
                const q = p / steps;
                const a = a0 + q * f.span;
                const r = f.r0 * (1 + q * 0.10);
                const x = cx + Math.cos(a) * r;
                const y = cy + Math.sin(a) * r * tilt;
                if (p === 0) lowCtx.moveTo(x, y);
                else lowCtx.lineTo(x, y);
            }

            const heat = 1 - u * 0.85;              // внутренний край горячее
            // Щели плотности: волокна группируются в кольца разной яркости
            const band = 0.55 + 0.45 * Math.sin(u * 26 + f.phase * 0.35);
            const dop = nearHalf ? 1 : 0.5;         // доплер: ближняя сторона ярче
            // Доплеровский сдвиг: ближняя сторона уходит в белый и голубой,
            // дальняя — в тёмно-красный. Отсюда весь цветовой диапазон диска.
            const hue = nearHalf ? 26 - heat * 10 : 8 + heat * 6;
            const sat = nearHalf ? 96 - heat * 34 : 96 - heat * 18;
            const lit = nearHalf ? 52 + heat * 36 : 34 + heat * 26;
            const alpha = (0.075 + heat * 0.20) * f.bright * band * dop * (0.7 + breathe * 0.5);
            lowCtx.strokeStyle = SS.hsl(hue, sat, lit, Math.min(1, alpha));
            lowCtx.lineWidth = f.thick * (0.8 + heat * 2.2);
            lowCtx.stroke();
        }

        // Пыль
        for (let i = 0; i < s.grains.length; i++) {
            const g = s.grains[i];
            const a = g.a + t * g.omega;
            const x = cx + Math.cos(a) * g.r;
            const y = cy + Math.sin(a) * g.r * tilt;
            const u = (g.r - s.diskIn) / (s.diskOut - s.diskIn);
            const dop = nearHalf ? 1 : 0.45;
            const a2 = Math.min(1, (0.30 * (1 - u * 0.8) + 0.03) * dop * (0.7 + breathe * 0.5));
            lowCtx.fillStyle = g.heat > 0.6
                ? 'rgba(255,228,182,' + a2.toFixed(3) + ')'
                : 'rgba(255,148,88,' + a2.toFixed(3) + ')';
            lowCtx.beginPath();
            lowCtx.arc(x, y, g.size * (0.6 + (1 - u) * 1.2), 0, SS.TAU);
            lowCtx.fill();
        }

        lowCtx.restore();
    },

    compositeDisk(s, strength) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(14 * s.quality) + 'px)';
        ctx.globalAlpha = 0.72 * strength;
        ctx.drawImage(s.low, 0, 0, s.low.width, s.low.height, 0, 0, w, h);
        ctx.filter = 'blur(' + Math.round(3.5 * s.quality) + 'px)';
        ctx.globalAlpha = 0.55 * strength;
        ctx.drawImage(s.low, 0, 0, s.low.width, s.low.height, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Тень горизонта: чёрный диск, чуть сплющенный, с резкой границей. */
    drawShadow(s, breathe) {
        const { ctx } = s;
        const R = s.R;
        const pulse = 1 + 0.012 * Math.sin(s.t * 0.5);

        // Сама тень
        ctx.beginPath();
        ctx.ellipse(s.cx, s.cy, R * pulse, R * 0.93 * pulse, 0, 0, SS.TAU);
        ctx.fillStyle = '#000000';
        ctx.fill();

        // Фотонное кольцо — тонкий горячий обод по границе тени
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        ctx.ellipse(s.cx, s.cy, R * 1.02, R * 0.95, 0, 0, SS.TAU);
        ctx.strokeStyle = 'rgba(255,226,182,' + (0.62 + breathe * 0.2).toFixed(3) + ')';
        ctx.lineWidth = Math.max(1.2, R * 0.028);
        ctx.stroke();

        // Внешний ореол кольца — узкий и тёплый, не серый
        ctx.beginPath();
        ctx.ellipse(s.cx, s.cy, R * 1.055, R * 0.983, 0, 0, SS.TAU);
        ctx.strokeStyle = 'rgba(255,168,92,' + (0.20 + breathe * 0.10).toFixed(3) + ')';
        ctx.lineWidth = Math.max(1.6, R * 0.055);
        ctx.stroke();
        ctx.restore();
    },

    /** Возвращает непрозрачную черноту в тени: блюр диска её слегка подсвечивал. */
    drawShadowCore(s) {
        const { ctx } = s;
        const R = s.R;
        const g = ctx.createRadialGradient(s.cx, s.cy, 0, s.cx, s.cy, R * 0.96);
        g.addColorStop(0, '#000000');
        g.addColorStop(0.72, '#000000');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(s.cx, s.cy, R * 0.94, R * 0.88, 0, 0, SS.TAU);
        ctx.clip();
        ctx.fillStyle = g;
        ctx.fillRect(s.cx - R, s.cy - R, R * 2, R * 2);
        ctx.restore();
    },

    /** Ближняя часть диска, проходящая перед горизонтом: яркая дуга по нижней кромке. */
    drawNearArc(s, breathe) {
        const { ctx } = s;
        const R = s.R;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        for (let k = 0; k < 4; k++) {
            const rx = R * (1.015 + k * 0.055);
            const ry = R * (0.945 + k * 0.05);
            const alpha = (0.40 - k * 0.09) * (0.65 + breathe * 0.55);
            ctx.beginPath();
            for (let p = 0; p <= 24; p++) {
                const a = 0.16 + (p / 24) * (Math.PI - 0.32);
                const x = s.cx + Math.cos(a) * rx;
                const y = s.cy + Math.sin(a) * ry;
                if (p === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
            ctx.strokeStyle = SS.hsl(32 + k * 4, 96, 64 - k * 4, alpha);
            ctx.lineWidth = Math.max(1.2, R * (0.05 - k * 0.009));
            ctx.stroke();
        }
        ctx.restore();
    },

    /** Линзированные дуги: свет диска, обогнувший тень сверху и снизу. */
    drawLens(s, breathe) {
        const { ctx } = s;
        const R = s.R;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';

        // Верхняя группа — главное «второе изображение» диска над тенью
        for (let k = 0; k < 5; k++) {
            const rx = R * (1.03 + k * 0.075);
            const ry = R * (0.96 + k * 0.065);
            const spread = 1.30 - k * 0.05;
            const alpha = (0.30 - k * 0.055) * (0.6 + breathe * 0.6);
            ctx.beginPath();
            for (let p = 0; p <= 30; p++) {
                const u = p / 30;
                const a = -Math.PI * 0.5 - spread + u * spread * 2;
                const x = s.cx + Math.cos(a) * rx;
                const y = s.cy + Math.sin(a) * ry;
                if (p === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
            ctx.strokeStyle = SS.hsl(36 + k * 4, 98, 66 - k * 5, alpha);
            ctx.lineWidth = Math.max(1, R * (0.030 - k * 0.005));
            ctx.stroke();
        }

        // Нижняя дуга — слабая, свет уходит за горизонт
        for (let k = 0; k < 2; k++) {
            const rx = R * (1.02 + k * 0.08);
            const ry = R * (0.95 + k * 0.07);
            const spread = 0.92 - k * 0.12;
            ctx.beginPath();
            for (let p = 0; p <= 20; p++) {
                const u = p / 20;
                const a = Math.PI * 0.5 - spread + u * spread * 2;
                const x = s.cx + Math.cos(a) * rx;
                const y = s.cy + Math.sin(a) * ry;
                if (p === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
            ctx.strokeStyle = SS.hsl(28, 96, 58, (0.16 - k * 0.05) * (0.6 + breathe * 0.6));
            ctx.lineWidth = Math.max(1, R * 0.028);
            ctx.stroke();
        }
        ctx.restore();
    },

    /** Гало вокруг диска — рисуется до тени, чтобы её не подсвечивать. */
    drawHalo(s, breathe) {
        const { ctx } = s;
        const R = s.R;
        const pulse = 0.9 + 0.1 * Math.sin(s.t * 0.42);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, s.cx, s.cy - R * 0.05, R * 5.4, 'rgba(255,120,50,0.5)', 0.14 * pulse * (0.7 + breathe * 0.5));
        SS.glow(ctx, s.cx, s.cy, R * 3.0, 'rgba(255,172,104,0.5)', 0.10 * pulse * (0.7 + breathe * 0.5));
        ctx.restore();
    },

    drawGlow(s, breathe) {
        const { ctx } = s;
        const R = s.R;
        const pulse = 0.9 + 0.1 * Math.sin(s.t * 0.42);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, s.cx, s.cy, R * 5.2, 'rgba(255,124,52,0.5)', 0.16 * pulse * (0.7 + breathe * 0.5));
        SS.glow(ctx, s.cx, s.cy, R * 2.6, 'rgba(255,178,108,0.5)', 0.14 * pulse * (0.7 + breathe * 0.5));
        ctx.restore();
    }
});
