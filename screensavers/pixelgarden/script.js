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
/* Pixel Garden — сад, который растёт пиксель за пикселем, как на старом экране.
 *
 * Слои: пиксельная земля с темнеющей кверху травой → кусты и деревья слоями
 * глубины → грядки цветов, которые растут по шагам → пиксельные бабочки →
 * редкие падающие пиксели → тонкая решётка поверх → виньетка.
 *
 * Приём. Всё рисуется клетками сетки: никаких плавных кругов, только
 * квадраты с шагом решётки. Дерево — это ствол из клеток и крона из
 * круга радиусом в клетках, собранного строками, поэтому силуэт остаётся
 * пиксельным, а не получается сглаженным эллипсом. Цветок проходит стадии:
 * стебель, бутон, лепестки, увядание — и начинает заново.
 */
SS.start({
    title: 'Pixel Garden',

    init(s) {
        s.random = SS.rng(8484);
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h) return;
        s._w = w;
        s._h = h;
        const rnd = s.random;

        /* Размер пикселя: сетка примерно 72 клетки по короткой стороне */
        s.px = Math.max(4, Math.round(Math.min(w, h) / 72));
        s.cols = Math.ceil(w / s.px);
        s.rows = Math.ceil(h / s.px);

        /* Деревья: ствол и крона, крона крупнее у ближних */
        s.trees = [];
        for (let i = 0; i < 6; i++) {
            const depth = i / 5;
            s.trees.push({
                cx: Math.round(s.cols * (0.08 + rnd() * 0.84)),
                base: Math.round(s.rows * (0.50 + depth * 0.28)),
                trunk: Math.round(s.rows * (0.10 + rnd() * 0.10)),
                crown: Math.round(s.rows * (0.08 + rnd() * 0.06)),
                hue: 110 + rnd() * 30,
                depth
            });
        }

        /* Грядки цветов */
        s.flowers = [];
        for (let i = 0; i < 26; i++) {
            s.flowers.push({
                cx: Math.round(s.cols * (0.04 + rnd() * 0.92)),
                cy: Math.round(s.rows * (0.60 + rnd() * 0.36)),
                stem: 3 + Math.floor(rnd() * 6),
                hue: [340, 45, 290, 12, 200, 55][Math.floor(rnd() * 6)],
                phase: rnd() * 20,
                period: 7 + rnd() * 6
            });
        }

        /* Бабочки */
        s.butterflies = [];
        for (let i = 0; i < 5; i++) {
            s.butterflies.push({
                x: rnd() * s.cols,
                y: s.rows * (0.15 + rnd() * 0.4),
                ax: 10 + rnd() * 25,
                ay: 5 + rnd() * 12,
                speed: 0.25 + rnd() * 0.4,
                phase: rnd() * SS.TAU,
                hue: [50, 190, 320, 90, 220][i]
            });
        }

        /* Падающие пиксели */
        s.rain = [];
        for (let i = 0; i < 40; i++) {
            s.rain.push({
                x: Math.floor(rnd() * s.cols),
                y: rnd() * s.rows,
                speed: 4 + rnd() * 12,
                hue: [50, 140, 190, 320][Math.floor(rnd() * 4)]
            });
        }
    },

    cell(ctx, s, cx, cy, color) {
        ctx.fillStyle = color;
        ctx.fillRect(cx * s.px, cy * s.px, s.px, s.px);
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        ctx.fillStyle = '#081018';
        ctx.fillRect(0, 0, w, h);

        /* --- Трава: полосы по глубине, сверху темнее --- */
        for (let cy = 0; cy < s.rows; cy++) {
            const depth = cy / s.rows;
            for (let cx = 0; cx < s.cols; cx++) {
                const wave = Math.sin(cx * 0.10 + t * 0.8) * Math.cos(cy * 0.12 - t * 0.6);
                const light = 9 + depth * 12 + wave * 3;
                const hue = 150 + Math.sin(cx * 0.05) * 10;
                this.cell(ctx, s, cx, cy, 'hsl(' + hue.toFixed(0) + ',45%,' + light.toFixed(1) + '%)');
            }
        }

        /* --- Деревья: дальние раньше --- */
        const treesSorted = s.trees.slice().sort((a, b) => a.depth - b.depth);
        for (let i = 0; i < treesSorted.length; i++) {
            const tr = treesSorted[i];
            const trunkCol = 'hsl(26,38%,' + (18 + tr.depth * 10).toFixed(0) + '%)';
            for (let k = 1; k <= tr.trunk; k++) {
                this.cell(ctx, s, tr.cx, tr.base - k, trunkCol);
                if (k < tr.trunk - 2) this.cell(ctx, s, tr.cx + 1, tr.base - k, trunkCol);
            }
            /* Крона: строки круга */
            const topY = tr.base - tr.trunk;
            const r = tr.crown;
            for (let dy = -r; dy <= r; dy++) {
                const half = Math.round(Math.sqrt(Math.max(0, r * r - dy * dy)));
                for (let dx = -half; dx <= half; dx++) {
                    /* Изредка вырезаем клетку — крона не сплошной круг */
                    if ((dx * 7 + dy * 13 + i) % 11 === 0) continue;
                    const shade = 30 + tr.depth * 12 + (dx + dy) * 0.6;
                    const col = 'hsl(' + tr.hue.toFixed(0) + ',52%,' + Math.max(12, shade).toFixed(0) + '%)';
                    this.cell(ctx, s, tr.cx + dx, topY + dy, col);
                }
            }
            /* Светлое пятно на кроне со стороны света */
            this.cell(ctx, s, tr.cx - Math.round(r * 0.4), topY - Math.round(r * 0.5), 'hsl(' + tr.hue.toFixed(0) + ',60%,' + (46 + tr.depth * 8).toFixed(0) + '%)');
        }

        /* --- Цветы --- */
        for (let i = 0; i < s.flowers.length; i++) {
            const fl = s.flowers[i];
            const cyc = ((t + fl.phase) % fl.period) / fl.period;
            const height = Math.min(1, cyc * 2.2);
            const bloom = cyc > 0.35 ? Math.min(1, (cyc - 0.35) * 4) : 0;
            const fade = cyc > 0.9 ? (cyc - 0.9) * 10 : 0;
            const stemLen = Math.floor(fl.stem * height);

            for (let k = 1; k <= stemLen; k++) {
                this.cell(ctx, s, fl.cx, fl.cy - k, 'hsl(120,45%,' + (26 - fade * 10).toFixed(0) + '%)');
            }
            if (stemLen > 2) {
                const ly = fl.cy - Math.floor(stemLen * 0.5);
                this.cell(ctx, s, fl.cx - 1, ly, 'hsl(118,50%,24%)');
                this.cell(ctx, s, fl.cx + 1, ly - 1, 'hsl(118,50%,24%)');
            }
            if (bloom > 0) {
                const top = fl.cy - stemLen;
                const lgt = (60 - fade * 40).toFixed(0);
                this.cell(ctx, s, fl.cx, top - 1, 'hsl(' + fl.hue + ',85%,' + lgt + '%)');
                if (bloom > 0.35) {
                    this.cell(ctx, s, fl.cx - 1, top, 'hsl(' + fl.hue + ',85%,' + lgt + '%)');
                    this.cell(ctx, s, fl.cx + 1, top, 'hsl(' + fl.hue + ',85%,' + lgt + '%)');
                }
                if (bloom > 0.6) {
                    this.cell(ctx, s, fl.cx, top, 'hsl(48,95%,' + lgt + '%)');
                    this.cell(ctx, s, fl.cx - 1, top - 1, 'hsl(' + fl.hue + ',85%,' + lgt + '%)');
                    this.cell(ctx, s, fl.cx + 1, top - 1, 'hsl(' + fl.hue + ',85%,' + lgt + '%)');
                }
                if (bloom > 0.85) {
                    this.cell(ctx, s, fl.cx, top + 1, 'hsl(' + fl.hue + ',85%,' + lgt + '%)');
                    this.cell(ctx, s, fl.cx, top - 2, 'hsl(' + fl.hue + ',85%,' + lgt + '%)');
                }
            }
        }

        /* --- Падающие пиксели --- */
        for (let i = 0; i < s.rain.length; i++) {
            const pr = s.rain[i];
            pr.y += pr.speed * dt;
            if (pr.y > s.rows) {
                pr.y = -1;
                pr.x = Math.floor(Math.random() * s.cols);
            }
            this.cell(ctx, s, pr.x, Math.floor(pr.y), 'hsla(' + pr.hue + ',85%,62%,0.75)');
        }

        /* --- Бабочки --- */
        for (let i = 0; i < s.butterflies.length; i++) {
            const bf = s.butterflies[i];
            const bx = bf.x + Math.sin(t * bf.speed + bf.phase) * bf.ax;
            const by = bf.y + Math.cos(t * bf.speed * 1.3 + bf.phase) * bf.ay;
            const fl = Math.sin(t * 7 + bf.phase) > 0;
            const gx = Math.round(bx);
            const gy = Math.round(by);
            const col = 'hsl(' + bf.hue + ',85%,62%)';
            this.cell(ctx, s, gx, gy, col);
            if (fl) {
                this.cell(ctx, s, gx - 1, gy - 1, col);
                this.cell(ctx, s, gx + 1, gy - 1, col);
            } else {
                this.cell(ctx, s, gx - 2, gy, col);
                this.cell(ctx, s, gx + 2, gy, col);
            }
        }

        /* --- Решётка --- */
        ctx.strokeStyle = 'rgba(4,8,16,0.35)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = 0; x <= w; x += s.px) {
            ctx.moveTo(x + 0.5, 0);
            ctx.lineTo(x + 0.5, h);
        }
        for (let y = 0; y <= h; y += s.px) {
            ctx.moveTo(0, y + 0.5);
            ctx.lineTo(w, y + 0.5);
        }
        ctx.stroke();

        SS.vignette(ctx, w, h, 0.85);
    }
});
