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
/* Galaxy — спиральная галактика без Three.js.
 *
 * 14 000 звёзд в четырёх рукавах. Каждая хранится в 3D (x, y, z) и
 * проецируется перспективой. Галактика наклонена, медленно вращается,
 * камера чуть покачивается от курсора.
 *
 * Слои: фон с далёкими галактиками → звёздная пыль рукавов (половинное
 * разрешение, blur) → ядро с балджем → отдельные яркие звёзды → вуаль и виньетка.
 */
SS.start({
    title: 'Galaxy',

    init(s) {
        s.random = SS.rng(1969);
        s.noise = SS.makeNoise(4711);

        const arms = 4;
        /* 32 тыс. частиц — плотность диска: без неё рукава распадаются на
         * зерно. Цена держится не числом заливок, а кэшем цвета ниже. */
        const perArm = 8000;
        const total = arms * perArm;
        const R = 1.0;

        // Плоские массивы быстрее объектов
        s.px = new Float32Array(total);
        s.py = new Float32Array(total);
        s.pz = new Float32Array(total);
        s.pr = new Float32Array(total);      // радиус в галактике
        s.pang = new Float32Array(total);    // угол
        s.psize = new Float32Array(total);
        s.pcol = new Float32Array(total);    // 0..1 — цветовое смещение
        s.total = total;

        for (let a = 0; a < arms; a++) {
            const armAngle = (a / arms) * SS.TAU;
            for (let i = 0; i < perArm; i++) {
                const idx = a * perArm + i;
                // Распределение радиуса: плотнее к центру
                const t = Math.pow(s.random(), 0.62);
                const dist = t * R;
                // Логарифмическая спираль
                const spiral = armAngle + Math.log(1 + dist * 9) * 1.55;
                // Разброс: чем дальше, тем шире рукав
                const spread = (s.random() - 0.5) * 0.46 * (0.35 + t * 1.15);
                const angle = spiral + spread;

                s.pang[idx] = angle;
                s.pr[idx] = dist;
                s.px[idx] = Math.cos(angle) * dist + (s.random() - 0.5) * 0.05;
                s.py[idx] = Math.sin(angle) * dist + (s.random() - 0.5) * 0.05;
                // Толщина диска: тоньше на краях, толще у центра (балдж)
                s.pz[idx] = (s.random() - 0.5) * (0.05 + (1 - t) * 0.18);

                s.psize[idx] = 0.45 + Math.pow(s.random(), 3) * 1.8;
                // Цвет: ядро тёплое, рукава голубые
                s.pcol[idx] = dist;
            }
        }

        // Области ионизированного водорода — розовые пятна в рукавах
        s.hii = [];
        for (let i = 0; i < 26; i++) {
            const armIdx = Math.floor(s.random() * arms);
            const armAngle = (armIdx / arms) * SS.TAU;
            const dist = 0.22 + s.random() * 0.66;
            const spiral = armAngle + Math.log(1 + dist * 9) * 1.55;
            const angle = spiral + (s.random() - 0.5) * 0.22;
            s.hii.push({
                x: Math.cos(angle) * dist,
                y: Math.sin(angle) * dist,
                z: (s.random() - 0.5) * 0.04,
                r: 0.022 + s.random() * 0.045,
                a: 0.35 + s.random() * 0.4
            });
        }

        // Далёкие галактики фона
        s.far = [];
        for (let i = 0; i < 160; i++) {
            s.far.push({
                x: s.random(),
                y: s.random(),
                r: 0.4 + s.random() * 1.4,
                a: 0.12 + s.random() * 0.30,
                rot: s.random() * SS.TAU,
                elong: 0.35 + s.random() * 0.5
            });
        }

        // Offscreen-слой для звёздной пыли
        s.dust = document.createElement('canvas');
        s.dust.width = Math.max(2, Math.round(s.w / 2));
        s.dust.height = Math.max(2, Math.round(s.h / 2));
        s.dustCtx = s.dust.getContext('2d');

        s.mouseX = 0;
        s.mouseY = 0;
        s.viewX = 0;
        s.viewY = 0;
    },

    onPointerMove(p, s) {
        s.mouseX = p.nx * 2 - 1;
        s.mouseY = p.ny * 2 - 1;
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        // Плавное следование за курсором
        s.viewX += (s.mouseX - s.viewX) * Math.min(1, s.dt * 1.2);
        s.viewY += (s.mouseY - s.viewY) * Math.min(1, s.dt * 1.2);

        /* Фон */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.8);
        bg.addColorStop(0, '#0a0d1e');
        bg.addColorStop(0.45, '#05070f');
        bg.addColorStop(1, '#010104');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        this.drawFar(s);

        /* Проекция */
        const scale = Math.min(w, h) * 0.42;
        const tiltX = -0.42 + s.viewY * 0.18;
        const rot = t * 0.055;

        const cosT = Math.cos(tiltX);
        const sinT = Math.sin(tiltX);
        const cosR = Math.cos(rot);
        const sinR = Math.sin(rot);

        const cx = w * 0.5 + s.viewX * w * 0.05;
        const cy = h * 0.5 + s.viewY * h * 0.04;
        const focal = 2.2;

        // Пересчитываем экранные координаты один раз
        const sx = s.sx || (s.sx = new Float32Array(s.total));
        const sy = s.sy || (s.sy = new Float32Array(s.total));
        const sz = s.sz || (s.sz = new Float32Array(s.total));

        for (let i = 0; i < s.total; i++) {
            // Вращение вокруг оси Z галактики
            const x0 = s.px[i];
            const y0 = s.py[i];
            const x1 = x0 * cosR - y0 * sinR;
            const y1 = x0 * sinR + y0 * cosR;
            const z1 = s.pz[i];

            // Наклон камеры
            const y2 = y1 * cosT - z1 * sinT;
            const z2 = y1 * sinT + z1 * cosT;

            const depth = z2 + focal;
            if (depth <= 0.1) {
                sx[i] = -99999;
                continue;
            }
            const k = (scale * focal) / depth;
            sx[i] = cx + x1 * k;
            sy[i] = cy + y2 * k;
            sz[i] = depth;
        }

        /* Звёздная пыль: рисуем в половинный слой (для свечения).
         * 32 тыс. отдельных fillRect стоили дороже всей остальной сцены
         * (замер: 20 fps). Пишем пиксели напрямую в ImageData: Uint8ClampedArray
         * сам обрезает переполнение, поэтому аддитивное смешивание — это
         * обычное сложение. */
        const dctx = s.dustCtx;
        const dw = s.dust.width;
        const dh = s.dust.height;
        dctx.clearRect(0, 0, dw, dh);

        if (!s.dustImg || s.dustImg.width !== dw || s.dustImg.height !== dh) {
            s.dustImg = dctx.createImageData(dw, dh);
        }
        const img = s.dustImg;
        const data = img.data;
        data.fill(0);
        for (let o = 3; o < data.length; o += 4) data[o] = 255;

        const halfScaleX = dw / w;
        const halfScaleY = dh / h;

        /* Числовые цвета вместо строк: в этом цикле каждая строка дороже
         * самой записи пикселя. Палитра: [тёплое ядро, голубой рукав, синий] */
        if (!s.rgb) {
            s.rgb = [
                [240, 226, 170],
                [196, 210, 222],
                [152, 186, 240]
            ];
        }

        for (let i = 0; i < s.total; i++) {
            if (sx[i] < -9999) continue;
            const fx = sx[i] * halfScaleX;
            const fy = sy[i] * halfScaleY;
            if (fx < -2 || fx >= dw + 2 || fy < -2 || fy >= dh + 2) continue;

            const dist = s.pcol[i];
            const brightness = 1 - Math.min(1, dist) * 0.6;
            /* Яркость как в исходной версии: альфа заливки в lighter была
             * 0.28–1.0 при общем множителе 0.60. Здесь то же самое, но при
             * сложении пикселей — иначе пыль выжигает рукава в белое. */
            const a = (0.10 + brightness * 0.30) * 0.7;
            const col = dist < 0.18 ? s.rgb[0] : dist < 0.5 ? s.rgb[1] : s.rgb[2];

            /* Мягкая точка: пиксель плюс четверть яркости в соседей. Без
             * этого рукава рассыпаются в зерно — интерполяция при растяжении
             * сглаживает, но не создаёт ореол. */
            const px = fx | 0;
            const py = fy | 0;
            const fr = fx - px;
            const fg = fy - py;
            const w00 = (1 - fr) * (1 - fg);
            const w10 = fr * (1 - fg);
            const w01 = (1 - fr) * fg;
            const w11 = fr * fg;

            const put = (x, y, k) => {
                if (x < 0 || x >= dw || y < 0 || y >= dh) return;
                const o = (y * dw + x) * 4;
                data[o] += col[0] * a * k;
                data[o + 1] += col[1] * a * k;
                data[o + 2] += col[2] * a * k;
                data[o + 3] = 255;
            };
            put(px, py, w00);
            put(px + 1, py, w10);
            put(px, py + 1, w01);
            put(px + 1, py + 1, w11);
        }
        /* Размытие по буферу пыли вместо полноэкранного ctx.filter = blur():
         * два box-прохода по половинному слою дешевле одного фильтра на кадр.
         * Без него рукава читаются как россыпь точек. */
        if (!s.blurTemp) s.blurTemp = new Uint8ClampedArray(data.length);
        boxBlur(data, s.blurTemp, dw, dh, 2);
        dctx.putImageData(img, 0, 0);

        /* Композит пыли: мягкое свечение поверх */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.95;
        ctx.drawImage(s.dust, 0, 0, w, h);
        ctx.globalAlpha = 1;
        ctx.restore();

        /* Пылевые полосы: тёмные прожилки поверх диска — признак настоящей галактики */
        this.drawDustLanes(s, cx, cy, scale, cosT, sinT, cosR, sinR, focal);

        /* Отдельные звёзды на полном разрешении — резкость.
         * 32 тыс. заливок по одной стоили 8 мс кадра. Собираем их в 32 пути
         * (по цвету и яркости) и заливаем каждый одной операцией: результат
         * тот же, вызовов в тысячу раз меньше. */
        if (!s.paletteFull) {
            s.paletteFull = [];
            for (let bi = 0; bi < 4; bi++) {
                const band = [];
                for (let ai = 0; ai < 8; ai++) {
                    const a = 0.22 + (bi / 3) * 0.5 + (ai / 7) * 0.02;
                    const dist = bi / 3;
                    const hue = dist < 0.18 ? 45 : dist < 0.5 ? 205 : 222;
                    const sat = dist < 0.18 ? 62 : dist < 0.5 ? 16 : 55;
                    band.push(SS.hsl(hue, sat, 86, a.toFixed(3)));
                }
                s.paletteFull.push(band);
            }
        }
        /* Группы: индекс = bi * 8 + ai */
        const groups = s.starGroups || (s.starGroups = Array.from({ length: 32 }, () => []));
        for (let g = 0; g < 32; g++) groups[g].length = 0;

        for (let i = 0; i < s.total; i++) {
            if (sx[i] < -9999) continue;
            const px = sx[i];
            const py = sy[i];
            if (px < -4 || px > w + 4 || py < -4 || py > h + 4) continue;

            const dist = s.pcol[i];
            const brightness = 1 - Math.min(1, dist) * 0.55;
            const bi = Math.min(3, (brightness * 3.99) | 0);
            const ai = Math.min(7, (s.psize[i] * 4) | 0);
            groups[bi * 8 + ai].push(px, py, s.psize[i] * 0.38);
        }
        for (let g = 0; g < 32; g++) {
            const arr = groups[g];
            if (!arr.length) continue;
            ctx.fillStyle = s.paletteFull[(g / 8) | 0][g % 8];
            ctx.beginPath();
            for (let k = 0; k < arr.length; k += 3) {
                ctx.rect(arr[k], arr[k + 1], arr[k + 2], arr[k + 2]);
            }
            ctx.fill();
        }

        /* Ядро */
        this.drawCore(s, cx, cy, scale);

        /* Облака HII — розовые, в той же проекции */
        this.drawHII(s, cx, cy, scale, cosT, sinT, cosR, sinR, focal);

        /* Яркие звёзды поверх */
        for (let i = 0; i < s.total; i++) {
            if (sx[i] < -9999) continue;
            if (s.psize[i] < 2.3) continue;
            const px = sx[i];
            const py = sy[i];
            if (px < -20 || px > w + 20 || py < -20 || py > h + 20) continue;
            const dist = s.pcol[i];
            const warm = dist < 0.25;
            const a = 0.55 + 0.45 * Math.sin(t * 1.4 + i * 0.7);
            ctx.fillStyle = warm
                ? 'rgba(255,240,205,' + a.toFixed(3) + ')'
                : 'rgba(215,235,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(px, py, s.psize[i] * 0.55, 0, SS.TAU);
            ctx.fill();
        }

        /* Ближние звёзды — крупные, изредка */
        this.drawNearStars(s, t);

        /* Вуаль и виньетка */
        SS.vignette(ctx, w, h, 0.9);
    },

    drawFar(s) {
        const { ctx, w, h } = s;
        for (let i = 0; i < s.far.length; i++) {
            const f = s.far[i];
            ctx.save();
            ctx.translate(f.x * w, f.y * h);
            ctx.rotate(f.rot);
            ctx.globalCompositeOperation = 'lighter';
            ctx.fillStyle = 'rgba(180,205,255,' + f.a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.ellipse(0, 0, f.r * 2.2, f.r * f.elong, 0, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }
    },

    /** Тёмные пылевые прожилки, идущие вдоль рукавов ближе к ядру. */
    drawDustLanes(s, cx, cy, scale, cosT, sinT, cosR, sinR, focal) {
        const { ctx, t } = s;
        if (!s.lanes) {
            s.lanes = [];
            for (let i = 0; i < 42; i++) {
                const armIdx = i % 4;
                const armAngle = (armIdx / 4) * SS.TAU;
                const dist = 0.14 + s.random() * 0.62;
                const spiral = armAngle + Math.log(1 + dist * 9) * 1.55;
                s.lanes.push({
                    ang: spiral + (s.random() - 0.5) * 0.06,
                    dist: dist,
                    len: 0.10 + s.random() * 0.18,
                    width: 0.006 + s.random() * 0.012,
                    a: 0.35 + s.random() * 0.4
                });
            }
        }

        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        for (let i = 0; i < s.lanes.length; i++) {
            const L = s.lanes[i];
            // Строим отрезок вдоль спирали: несколько точек
            for (let k = 0; k < 5; k++) {
                const p = k / 4;
                const dist = L.dist + p * L.len;
                const spiral = L.ang + Math.log(1 + dist * 9) * 0.4;
                const x0 = Math.cos(spiral) * dist;
                const y0 = Math.sin(spiral) * dist;
                const z0 = (p - 0.5) * 0.012;

                const x1 = x0 * cosR - y0 * sinR;
                const y1 = x0 * sinR + y0 * cosR;
                const y2 = y1 * cosT - z0 * sinT;
                const z2 = y1 * sinT + z0 * cosT;
                const depth = z2 + focal;
                if (depth <= 0.1) continue;
                const kk = (scale * focal) / depth;
                const px = cx + x1 * kk;
                const py = cy + y2 * kk;
                const r = L.width * kk;

                const grad = ctx.createRadialGradient(px, py, 0, px, py, r * 2);
                const a = L.a * (0.55 + 0.45 * Math.sin(t * 0.4 + i));
                grad.addColorStop(0, 'rgba(12,8,16,' + (a * 0.75).toFixed(3) + ')');
                grad.addColorStop(1, 'rgba(12,8,16,0)');
                ctx.fillStyle = grad;
                ctx.beginPath();
                ctx.arc(px, py, r * 2, 0, SS.TAU);
                ctx.fill();
            }
        }
        ctx.restore();
    },

    /** Розовые облака ионизированного водорода — оживляют рукава. */
    drawHII(s, cx, cy, scale, cosT, sinT, cosR, sinR, focal) {
        const { ctx, t } = s;
        const breath = 0.85 + 0.15 * Math.sin(t * 0.24);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.hii.length; i++) {
            const c = s.hii[i];
            // Вращение
            const x1 = c.x * cosR - c.y * sinR;
            const y1 = c.x * sinR + c.y * cosR;
            const z1 = c.z;
            // Наклон
            const y2 = y1 * cosT - z1 * sinT;
            const z2 = y1 * sinT + z1 * cosT;
            const depth = z2 + focal;
            if (depth <= 0.1) continue;

            const k = (scale * focal) / depth;
            const px = cx + x1 * k;
            const py = cy + y2 * k;
            const r = c.r * k;

            SS.glow(ctx, px, py, r * 1.6, 'rgba(255,110,170,0.85)', c.a * 0.55 * breath);
            SS.glow(ctx, px, py, r * 0.7, 'rgba(255,190,220,0.9)', c.a * 0.5 * breath);
        }
        ctx.restore();
    },

    drawCore(s, cx, cy, scale) {
        const { ctx, t } = s;
        const breath = 0.9 + 0.1 * Math.sin(t * 0.3);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        // Широкое гало
        SS.glow(ctx, cx, cy, scale * 0.55 * breath, 'rgba(255,205,130,0.85)', 0.30);
        // Яркое ядро
        SS.glow(ctx, cx, cy, scale * 0.16 * breath, 'rgba(255,246,220,1)', 0.75);
        // Точечный блик
        SS.glow(ctx, cx, cy, scale * 0.045, 'rgba(255,255,255,1)', 0.95);
        ctx.restore();
    },

    drawNearStars(s, t) {
        const { ctx, w, h } = s;
        const random = s.random;
        const count = 40;
        if (!s.near) {
            s.near = [];
            for (let i = 0; i < count; i++) {
                s.near.push({
                    x: random(),
                    y: random(),
                    r: 0.8 + random() * 1.8,
                    phase: random() * SS.TAU,
                    speed: 0.3 + random() * 1.1
                });
            }
        }
        for (let i = 0; i < count; i++) {
            const st = s.near[i];
            const a = 0.35 + 0.5 * Math.sin(t * st.speed + st.phase);
            ctx.fillStyle = 'rgba(225,238,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x * w, st.y * h, st.r, 0, SS.TAU);
            ctx.fill();
        }
    }
});

/* Два прохода box-blur по RGBA-буферу: строки, потом столбцы. Скользящая
 * сумма — O(1) на пиксель вместо O(R). Альфа не трогается. */
function boxBlur(data, temp, w, h, R) {
    const denom = 2 * R + 1;
    for (let y = 0; y < h; y++) {
        const row = y * w;
        let r = 0;
        let g = 0;
        let b = 0;
        for (let x = -R; x <= R; x++) {
            const xx = x < 0 ? 0 : x >= w ? w - 1 : x;
            const o = (row + xx) * 4;
            r += data[o];
            g += data[o + 1];
            b += data[o + 2];
        }
        for (let x = 0; x < w; x++) {
            const o = (row + x) * 4;
            temp[o] = r / denom;
            temp[o + 1] = g / denom;
            temp[o + 2] = b / denom;
            const xa = x - R < 0 ? 0 : x - R;
            const xb = x + R + 1 >= w ? w - 1 : x + R + 1;
            const oa = (row + xa) * 4;
            const ob = (row + xb) * 4;
            r += data[ob] - data[oa];
            g += data[ob + 1] - data[oa + 1];
            b += data[ob + 2] - data[oa + 2];
        }
    }
    for (let x = 0; x < w; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        for (let y = -R; y <= R; y++) {
            const yy = y < 0 ? 0 : y >= h ? h - 1 : y;
            const o = (yy * w + x) * 4;
            r += temp[o];
            g += temp[o + 1];
            b += temp[o + 2];
        }
        for (let y = 0; y < h; y++) {
            const o = (y * w + x) * 4;
            data[o] = r / denom;
            data[o + 1] = g / denom;
            data[o + 2] = b / denom;
            const ya = y - R < 0 ? 0 : y - R;
            const yb = y + R + 1 >= h ? h - 1 : y + R + 1;
            const oa = (ya * w + x) * 4;
            const ob = (yb * w + x) * 4;
            r += temp[ob] - temp[oa];
            g += temp[ob + 1] - temp[oa + 1];
            b += temp[ob + 2] - temp[oa + 2];
        }
    }
}
