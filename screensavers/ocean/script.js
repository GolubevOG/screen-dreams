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
/* Ocean — ночной океан до горизонта под луной.
 *
 * Волны считаются в экранных координатах с перспективным сжатием: фаза волны
 * растёт как p^0.3, где p — прогресс строки от горизонта к зрителю. Так гребни
 * густеют к горизонту сами, без ручной подгонки, а ближний вал растягивается
 * в широкую зыбь. Три системы волн дают зыбь, среднюю волну и рябь.
 *
 * Слои (сзади вперёд):
 *   1. небо: ночной градиент с дымкой у горизонта
 *   2. звёзды, гаснущие к горизонту
 *   3. луна: диск, ореол, воздушное сияние
 *   4. вода в буфере пониженного разрешения: высота волн, затенение по
 *      склону, лунная дорожка по нормали, пена на гребнях
 *   5. мягкое отражение луны поверх воды (аддитивно, с блюром)
 *   6. ближние брызги и кромка горизонта
 *   7. виньетка
 */
SS.start({
    title: 'Ocean',

    init(s) {
        s.noise = SS.makeNoise(8123);
        s.random = SS.rng(1971);

        s.horizon = s.h * 0.44;
        s.waterH = s.h - s.horizon;

        // Буфер воды: один пиксель на ~1.7 экранных — гребни остаются резкими
        /* Буфер волн: 1 пиксель на 2.2 экранных. Мельче — 334 тыс. пикселей
         * с волновой функцией на каждом давали 29 fps; при растяжении на
         * полный экран разницы не видно, вода и так мягкая. */
        s.gw = Math.round(SS.clamp(s.w / 2.2, 280, 620));
        s.gh = Math.round(SS.clamp(s.waterH / 2.2, 150, 380));
        s.buf = document.createElement('canvas');
        s.buf.width = s.gw;
        s.buf.height = s.gh;
        s.bufCtx = s.buf.getContext('2d');
        s.img = s.bufCtx.createImageData(s.gw, s.gh);

        // Предрасчёт строк: прогресс и дымка у горизонта
        s.rows = new Float32Array(s.gh * 2);
        for (let j = 0; j < s.gh; j++) {
            const p = (j + 0.5) / s.gh;
            s.rows[j * 2] = p;
            // Дымка: у горизонта вода сливается с небом
            s.rows[j * 2 + 1] = Math.pow(1 - p, 3.4);
        }

        // Луна: правее центра, над горизонтом
        s.moon = { x: s.w * 0.63, y: s.horizon - s.h * 0.185, r: Math.min(s.w, s.h) * 0.040 };
        s.moonCol = (s.moon.x / s.w) * s.gw;

        // Звёзды над водой
        s.stars = [];
        const count = Math.round((s.w * s.horizon) / 4200);
        for (let i = 0; i < count; i++) {
            s.stars.push({
                x: s.random() * s.w,
                y: s.random() * s.horizon * 0.95,
                r: 0.4 + s.random() * 1.5,
                a: 0.18 + s.random() * 0.58,
                phase: s.random() * SS.TAU,
                speed: 0.4 + s.random() * 1.6,
                warm: s.random() > 0.85
            });
        }

        // Брызги ближнего плана: точки над гребнями
        s.spray = [];
        for (let i = 0; i < 220; i++) {
            s.spray.push({
                u: s.random(),
                p: 0.30 + s.random() * 0.70,
                r: 0.6 + s.random() * 1.8,
                a: 0.10 + s.random() * 0.35,
                phase: s.random() * SS.TAU,
                speed: 0.6 + s.random() * 1.8
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        const horizon = s.horizon;

        // Дыхание сцены: яркость, период ~40 с
        const breath = 0.5 + 0.5 * Math.sin(t * 0.10);
        const gain = 0.86 + breath * 0.22;

        /* ---- 1. Небо ---- */
        const sky = ctx.createLinearGradient(0, 0, 0, horizon);
        sky.addColorStop(0, '#01030a');
        sky.addColorStop(0.30, '#05101f');
        sky.addColorStop(0.62, '#0a1e2f');
        sky.addColorStop(0.85, '#123245');
        sky.addColorStop(1, '#1b4557');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, horizon + 1);

        /* ---- 2. Звёзды ---- */
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const tw = 0.5 + 0.5 * Math.sin(t * st.speed + st.phase);
            // У горизонта звёзды тонут в дымке
            const fade = 1 - Math.pow(st.y / horizon, 2.6) * 0.92;
            const a = st.a * (0.45 + tw * 0.65) * fade;
            if (a < 0.02) continue;
            ctx.fillStyle = st.warm
                ? 'rgba(255,228,196,' + a.toFixed(3) + ')'
                : 'rgba(206,226,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
        }

        /* ---- 3. Луна ---- */
        const mx = s.moon.x;
        const my = s.moon.y - breath * h * 0.005;
        const mr = s.moon.r;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, mx, my, mr * 16, 'rgba(96,150,210,0.5)', 0.13 * gain);
        SS.glow(ctx, mx, my, mr * 6.2, 'rgba(150,192,238,0.5)', 0.19 * gain);
        SS.glow(ctx, mx, my, mr * 2.8, 'rgba(208,230,255,0.5)', 0.21 * gain);
        ctx.restore();

        const disc = ctx.createRadialGradient(mx - mr * 0.28, my - mr * 0.32, mr * 0.1, mx, my, mr);
        disc.addColorStop(0, '#ffffff');
        disc.addColorStop(0.52, '#f4f8ff');
        disc.addColorStop(1, '#ccddf3');
        ctx.fillStyle = disc;
        ctx.beginPath();
        ctx.arc(mx, my, mr, 0, SS.TAU);
        ctx.fill();

        /* ---- 4. Вода ---- */
        this.renderWater(s, t, gain);
        ctx.drawImage(s.buf, 0, 0, s.gw, s.gh, 0, horizon, w, s.waterH);

        /* ---- 5. Отражение луны поверх воды: мягкий столб бликов ---- */
        this.drawMoonPath(s, t, gain);

        /* ---- 6. Брызги ---- */
        this.drawSpray(s, t, gain);

        /* ---- 7. Кромка горизонта ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const edge = ctx.createLinearGradient(0, horizon - 4, 0, horizon + 8);
        edge.addColorStop(0, 'rgba(120,180,210,0)');
        edge.addColorStop(0.34, 'rgba(150,208,232,' + (0.22 * gain).toFixed(3) + ')');
        edge.addColorStop(1, 'rgba(60,120,160,0)');
        ctx.fillStyle = edge;
        ctx.fillRect(0, horizon - 4, w, 12);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.66);
    },

    /**
     * Высота волн в точке (p — прогресс строки, du — поперёк).
     * Фаза ~ p^0.3: гребни густеют к горизонту, как при реальной перспективе.
     * Поперечная модуляция волнит гребни — иначе они выглядят прямыми полосами.
     */
    heightAt(p, du, t) {
        const lateral = du * (2.2 + p * 3.4);
        const p1 = 42 * Math.pow(p, 0.30) + lateral * 1.05 + t * 1.05;
        const p2 = 79 * Math.pow(p, 0.285) - lateral * 1.95 + t * 1.55;
        const p3 = 148 * Math.pow(p, 0.27) + lateral * 3.30 + t * 2.15;

        // Рябь и средняя волна гаснут у горизонта: иначе даль «кипит»
        const fadeMid = SS.smoothstep(p * 2.4);
        const fadeNear = SS.smoothstep(p * 3.2);

        // Крупные «зыби» поперёк экрана: гребни изгибаются, а не идут линейкой
        const swell = Math.sin(du * 3.1 + p * 4.2 - t * 0.42) * 0.34 * (0.4 + p);

        return Math.sin(p1) +
            0.52 * Math.sin(p2) * fadeMid +
            0.24 * Math.sin(p3) * fadeNear +
            swell;
    },

    /** Постоянная по строке часть heightAt: три степени и затухания.
     * Math.pow в пиксельном цикле — 1.3 млн вызовов на кадр; здесь их 440. */
    rowConst(p, t) {
        return {
            latK: 2.2 + p * 3.4,
            a1: 42 * Math.pow(p, 0.30) + t * 1.05,
            a2: 79 * Math.pow(p, 0.285) + t * 1.55,
            a3: 148 * Math.pow(p, 0.27) + t * 2.15,
            fadeMid: SS.smoothstep(p * 2.4),
            fadeNear: SS.smoothstep(p * 3.2),
            swellPhase: p * 4.2 - t * 0.42,
            swellAmp: 0.34 * (0.4 + p)
        };
    },

    /** Пер-пиксельный расчёт воды в буфер пониженного разрешения. */
    renderWater(s, t, gain) {
        const gw = s.gw;
        const gh = s.gh;
        const d = s.img.data;
        const rows = s.rows;
        const moonCol = s.moonCol;
        const n = s.noise;
        const dp = 0.5 / gh;

        for (let j = 0; j < gh; j++) {
            const p = rows[j * 2];
            const mist = rows[j * 2 + 1];

            // Глубина воды: почти чёрная вблизи, сине-стальная у горизонта
            const lin = Math.pow(p, 0.5);
            const baseR = SS.lerp(2, 18, lin);
            const baseG = SS.lerp(8, 48, lin);
            const baseB = SS.lerp(18, 70, lin);

            // Лунная дорожка расширяется к зрителю — отражение «разбивается»
            const pathHalf = 0.018 + p * 0.24;
            const pathHalf2 = pathHalf * pathHalf;

            /* Постоянное по строке выносим из пиксельного цикла: степень,
             * затухания, фаза зыби считаются один раз на строку. */
            const c1 = this.rowConst(p, t);
            const c2 = this.rowConst(p + dp, t);

            for (let i = 0; i < gw; i++) {
                const du = (i - moonCol) / gw;
                const lat1 = du * c1.latK;
                const lat2 = du * c2.latK;

                const h = Math.sin(c1.a1 + lat1 * 1.05) +
                    0.52 * Math.sin(c1.a2 - lat1 * 1.95) * c1.fadeMid +
                    0.24 * Math.sin(c1.a3 + lat1 * 3.30) * c1.fadeNear +
                    Math.sin(du * 3.1 + c1.swellPhase) * c1.swellAmp;
                const h2 = Math.sin(c2.a1 + lat2 * 1.05) +
                    0.52 * Math.sin(c2.a2 - lat2 * 1.95) * c2.fadeMid +
                    0.24 * Math.sin(c2.a3 + lat2 * 3.30) * c2.fadeNear +
                    Math.sin(du * 3.1 + c2.swellPhase) * c2.swellAmp;
                // Склон по вертикали экрана: положительный — вал к зрителю
                const slope = SS.clamp((h2 - h) / dp * 0.055, -1.4, 1.4);

                // Затенение: вал к луне светлый, обратный склон в тени
                const lum = 0.32 + (0.5 + slope * 0.5) * 1.35;

                // Зеркальный блик: нормаль волны разворачивается к луне
                const pathFall = Math.exp(-(du * du) / pathHalf2);
                const mirror = SS.clamp(0.5 + slope * 0.55, 0, 1);
                const spec = Math.pow(mirror, 9) * pathFall;

                // Пена: только высокие гребни, и только вблизи
                const crest = SS.clamp((h - 0.85) / 0.55, 0, 1);
                const foam = crest * crest * SS.smoothstep(p * 2.0) * 0.55;

                // Зерно: широкие тона дают мало различимых цветов
                const grain = n(i * 0.55, j * 0.55 + t * 0.35) - 0.5;

                const idx = (j * gw + i) * 4;
                let r = baseR * lum + spec * 158 + foam * 104 + grain * 11;
                let g = baseG * lum + spec * 180 + foam * 120 + grain * 13;
                let b = baseB * lum + spec * 212 + foam * 138 + grain * 16;

                // Дымка: у горизонта вода сливается с небом по цвету
                if (mist > 0.01) {
                    r = SS.lerp(r, 33, mist * 0.76);
                    g = SS.lerp(g, 76, mist * 0.76);
                    b = SS.lerp(b, 98, mist * 0.76);
                }

                d[idx] = r > 255 ? 255 : r;
                d[idx + 1] = g > 255 ? 255 : g;
                d[idx + 2] = b > 255 ? 255 : b;
                d[idx + 3] = 255;
            }
        }

        s.bufCtx.putImageData(s.img, 0, 0);
    },

    /** Столб лунных бликов: пятна света, разбросанные по дорожке. */
    drawMoonPath(s, t, gain) {
        const { ctx, w } = s;
        const horizon = s.horizon;
        const waterH = s.waterH;
        const mx = s.moon.x;
        const n = s.noise;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        // Мягкая общая подсветка дорожки
        const halo = ctx.createLinearGradient(0, horizon, 0, horizon + waterH * 0.85);
        halo.addColorStop(0, 'rgba(176,210,240,' + (0.03 * gain).toFixed(3) + ')');
        halo.addColorStop(0.5, 'rgba(150,190,228,' + (0.05 * gain).toFixed(3) + ')');
        halo.addColorStop(1, 'rgba(120,160,200,0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.moveTo(mx - w * 0.012, horizon);
        ctx.lineTo(mx + w * 0.012, horizon);
        ctx.lineTo(mx + w * 0.13, horizon + waterH * 0.85);
        ctx.lineTo(mx - w * 0.13, horizon + waterH * 0.85);
        ctx.closePath();
        ctx.fill();

        // Блики: 90 коротких штрихов, положение — по шуму и фазе волны
        const N = 110;
        for (let i = 0; i < N; i++) {
            const r1 = n(i * 1.7, t * 0.35 + 3.1);
            const r2 = n(i * 2.9 + 11.3, t * 0.28);
            // Дорожка: расходится от луны к зрителю
            const p = 0.06 + r1 * 0.92;
            const spread = 0.014 + p * 0.115;
            const du = (r2 - 0.5) * 2 * spread;
            const y = horizon + p * waterH;
            const x = mx + du * w;

            const h = this.heightAt(p, du * 2, t);
            // Блик живёт на гребне: на впадине его нет
            const onCrest = SS.clamp((h - 0.15) / 1.5, 0, 1);
            const a = onCrest * (0.30 + p * 0.30) * gain * 0.55;
            if (a < 0.02) continue;

            const len = (3 + p * 26) * (0.5 + onCrest);
            ctx.strokeStyle = 'rgba(226,240,255,' + a.toFixed(3) + ')';
            ctx.lineWidth = 0.8 + p * 2.0;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(x - len * 0.5, y);
            ctx.lineTo(x + len * 0.5, y);
            ctx.stroke();
        }
        ctx.restore();
    },

    /** Брызги над гребнями ближнего плана. */
    drawSpray(s, t, gain) {
        const { ctx, w } = s;
        const horizon = s.horizon;
        const waterH = s.waterH;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.spray.length; i++) {
            const b = s.spray[i];
            const du = (b.u - 0.5) * (0.25 + b.p * 0.9);
            const h = this.heightAt(b.p, du * 2, t);
            // Капля появляется только над гребнем
            const onCrest = SS.clamp((h - 0.55) / 0.9, 0, 1);
            if (onCrest < 0.05) continue;

            const tw = 0.5 + 0.5 * Math.sin(t * b.speed + b.phase);
            const a = b.a * onCrest * tw * gain * SS.smoothstep(b.p * 2.2);
            if (a < 0.015) continue;

            const x = s.moon.x + du * w;
            const y = horizon + b.p * waterH - onCrest * 3;
            ctx.fillStyle = 'rgba(216,236,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x, y, b.r * (0.5 + b.p), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
