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
/* Шаблон заставки.
 *
 * Скопируй папку _template в screensavers/<id>/, поменяй заголовок в
 * index.html и напиши свою сцену. Рантайм (DPR, цикл кадров, авто-пауза,
 * ?preview=1, контролы, Escape) уже вшит в начало этого файла: его
 * отбивает метка kit.js, ниже идёт только код сцены.
 */
/* Dinotrail — динозаврик бежит по дюнам, камера едет рядом с ним.
 *
 * Ощущение, ради которого всё сделано: не «я смотрю на динозавра», а
 * «кто-то бежит со мной рядом». Поэтому камера стоит на уровне его
 * пояса, динозавр идёт чуть правее центра, а не в фокусе, и покачивается
 * в такт шагам.
 *
 * Картинка рисуется в низком разрешении (пиксель = 2-4 экранных) и
 * растягивается без сглаживания. Это даёт пиксельный вид бесплатно:
 * обычные пути на маленьком полотне сами превращаются в ступеньки.
 *
 * Динозавр — сплошной силуэт без глаз. Пасхалки:
 *   - птеродактиль в небе, летит медленнее камеры;
 *   - НЛО с лучом, раз в полминуты;
 *   - мелкий динозаврик, который плетётся позади и отстаёт;
 *   - улитка на камне у дороги;
 *   - табличка «нет сети» с перечёркнутой антенной;
 *   - птица садится на спину и иногда улетает;
 *   - раз в полминуты динозавр останавливается понюхать цветок;
 *   - раз в сорок секунд надевает праздничный колпак на бегу;
 *   - иногда просто подпрыгивает.
 */

/* Детерминированный шум: одна и та же сцена на каждом кадре */
function dh(i, k) {
    const x = Math.sin(i * 37.71 + k * 91.13) * 21841.97;
    return x - Math.floor(x);
}

/* Фаза события: вернёт 0..1 пока событие идёт, -1 если оно не идёт.
 * Так все пасхалки живут по своим часам и не синхронизируются. */
function cyc(t, period, dur, off) {
    const u = (((t + (off || 0)) % period) + period) % period;
    return u < dur ? u / dur : -1;
}

const SKY_STOPS = [
    [0, '#241d3a'],
    [0.30, '#4a3256'],
    [0.58, '#96525c'],
    [0.80, '#cf7a58'],
    [1, '#f0ae72']
];

const C = {
    far: '#3c2b4e',
    mid: '#563a50',
    groundHi: '#8a5a3c',
    groundLo: '#38221e',
    edge: '#e0a06c',
    dino: '#171321',
    rim: '#a97a86',
    cactus: '#241a2c',
    dust: '#d79a68',
    snail: '#d8b078'
};

SS.start({
    title: 'Dinotrail',

    init(s) {
        s.rnd = SS.rng(0x7a31);
        s.speed = 104;          // мировых пикселей в секунду (в буфере)
        s.dust = [];
        s.birds = [];
        s._built = false;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;

        /* Пиксель: чем меньше экран, тем крупнее «зерно» */
        s.px = Math.max(2, Math.round(Math.min(w, h) / 210));
        s.bw = Math.ceil(w / s.px);
        s.bh = Math.ceil(h / s.px);

        if (!s.buf) {
            s.buf = document.createElement('canvas');
            s.bctx = s.buf.getContext('2d');
        }
        s.buf.width = s.bw;
        s.buf.height = s.bh;
        s.bctx.imageSmoothingEnabled = false;

        s.groundY = Math.round(s.bh * 0.775);
        s.dinoH = s.bh * 0.28;

        /* Небо: кэшированный градиент на буферном контексте */
        s.sky = s.bctx.createLinearGradient(0, 0, 0, s.groundY + 1);
        for (let i = 0; i < SKY_STOPS.length; i++) {
            s.sky.addColorStop(SKY_STOPS[i][0], SKY_STOPS[i][1]);
        }

        /* Земля: градиент от кромки вниз. Верх земли темнее кромки —
         * светлая кромка сама даёт линию горизонта. */
        s.soil = s.bctx.createLinearGradient(0, s.groundY, 0, s.bh);
        s.soil.addColorStop(0, '#4e3026');
        s.soil.addColorStop(0.22, '#3e2620');
        s.soil.addColorStop(1, '#22150f');

        /* Спрайт солнца: три вложенных диска вместо градиента —
         * на таком разрешении ступеньки всё равно не видны */
        s.dust = [];
        s.birds = [];
        s._built = true;
    },

    /* ---------------------------------------------------------------- */
    /* Слои                                                              */
    /* ---------------------------------------------------------------- */

    drawSky(b, s, t) {
        b.fillStyle = s.sky;
        b.fillRect(0, 0, s.bw, s.groundY + 1);

        /* Солнце низко над горизонтом, справа. Диск с двумя ореолами.
         * Держим его чуть выше мес: у самой кромки он прятался за ними. */
        const sx = s.bw * 0.68;
        const sy = s.groundY - s.bh * 0.175;
        const r = s.bh * 0.040;

        b.fillStyle = 'rgba(255,214,150,0.10)';
        b.beginPath();
        b.arc(sx, sy, r * 3.4, 0, SS.TAU);
        b.fill();
        b.fillStyle = 'rgba(255,206,140,0.18)';
        b.beginPath();
        b.arc(sx, sy, r * 2.1, 0, SS.TAU);
        b.fill();
        b.fillStyle = '#ffe0ac';
        b.beginPath();
        b.arc(sx, sy, r, 0, SS.TAU);
        b.fill();

        /* Пара медленных облачных полос: длинные сплюснутые прямоугольники.
         * На таком разрешении это читается как перистые облака. */
        b.fillStyle = 'rgba(255,196,170,0.13)';
        for (let i = 0; i < 5; i++) {
            const u = dh(i, 3);
            const yy = s.bh * (0.10 + u * 0.34);
            const len = s.bw * (0.10 + dh(i, 4) * 0.22);
            const xx = ((dh(i, 5) * s.bw * 1.4 + t * (2.2 + u * 4)) % (s.bw * 1.6)) - s.bw * 0.3;
            const th = Math.max(1, s.bh * 0.008);
            b.fillRect(Math.round(xx), Math.round(yy), Math.round(len), Math.round(th));
            b.fillRect(Math.round(xx + len * 0.22), Math.round(yy - th), Math.round(len * 0.5), Math.round(th));
        }
    },

    /* Дальние столы-месы. Параллакс почти нулевой: они не должны
     * «убегать», иначе пропадает чувство огромной пустыни. */
    drawMesas(b, s, t, scroll) {
        const sp = s.bw * 0.30;
        const off = (scroll * 0.035) % sp;
        const base = Math.floor((scroll * 0.035) / sp);

        for (let n = -1; n < s.bw / sp + 2; n++) {
            const i = base + n;
            const x = n * sp - off;
            const mh = s.bh * (0.05 + dh(i, 11) * 0.10);
            const mw = sp * (0.32 + dh(i, 12) * 0.42);
            const top = s.groundY - mh;

            b.fillStyle = C.far;
            b.beginPath();
            b.moveTo(x, s.groundY + 1);
            /* Ступенчатые бока: у настоящих мес обрыв, а не склон */
            b.lineTo(x + mw * 0.10, top + mh * 0.18);
            b.lineTo(x + mw * 0.22, top + mh * 0.05);
            b.lineTo(x + mw * 0.78, top);
            b.lineTo(x + mw * 0.92, top + mh * 0.22);
            b.lineTo(x + mw, s.groundY + 1);
            b.closePath();
            b.fill();

            /* Тень на правом боку: полоска темнее */
            b.fillStyle = 'rgba(20,14,30,0.35)';
            b.fillRect(Math.round(x + mw * 0.80), Math.round(top + mh * 0.20),
                Math.round(mw * 0.20), Math.round(mh * 0.85));
        }
    },

    /* Средний план: дюны. Пологие волны, параллакс небольшой. */
    drawDunes(b, s, t, scroll) {
        const off = (scroll * 0.22) % (s.bw * 0.42);
        const base = Math.floor((scroll * 0.22) / (s.bw * 0.42));
        const sp = s.bw * 0.42;

        /* Два ряда дюн: дальний светлее (в дымке), ближний темнее.
         * Один ряд сливался с месами — три силуэта одного тона
         * превращали горизонт в кашу. */
        for (let row = 0; row < 2; row++) {
            const o = off * (row === 0 ? 0.55 : 1);
            const bs = Math.floor((scroll * 0.22 * (row === 0 ? 0.55 : 1)) / sp);
            b.fillStyle = row === 0 ? 'rgba(120,80,96,0.55)' : C.mid;
            b.beginPath();
            b.moveTo(-2, s.groundY + 1);
            for (let n = -1; n < s.bw / sp + 2; n++) {
                const i = bs + n + row * 40;
                const x = n * sp - o;
                const peak = s.groundY - s.bh * (0.012 + dh(i, 21) * (row === 0 ? 0.035 : 0.058));
                b.lineTo(x, s.groundY);
                b.quadraticCurveTo(x + sp * 0.5, peak, x + sp, s.groundY);
            }
            b.lineTo(s.bw + 2, s.groundY + 1);
            b.closePath();
            b.fill();
        }
    },

    /* Земля под ногами: кромка, штрихи скорости, тёмный низ */
    drawGround(b, s, t, scroll) {
        b.fillStyle = s.soil;
        b.fillRect(0, s.groundY, s.bw, s.bh - s.groundY);

        /* Светлая кромка — линия, по которой идёт динозавр */
        b.fillStyle = C.edge;
        b.fillRect(0, s.groundY, s.bw, Math.max(1, Math.round(s.bh * 0.0035)));

        /* Песок у самой кромки: полоса светлее грунта глубже. Солнце
         * бьёт в грунт у горизонта сильнее, чем у камеры, — это даёт
         * воздушную перспективу в миниатюре. */
        const sandTop = s.groundY + Math.max(1, Math.round(s.bh * 0.0035));
        const sandH = Math.round((s.bh - s.groundY) * 0.24);
        const sandG = b.createLinearGradient(0, sandTop, 0, sandTop + sandH);
        sandG.addColorStop(0, 'rgba(206,134,84,0.52)');
        sandG.addColorStop(1, 'rgba(206,134,84,0)');
        b.fillStyle = sandG;
        b.fillRect(0, sandTop, s.bw, sandH);

        /* Штрихи пыли вдоль дороги: короткие светлые чёрточки. Они
         * дают скорость; без них земля стоит на месте. */
        const sp = Math.max(9, Math.round(s.bw * 0.035));
        const off = (scroll * 1.0) % sp;
        const base = Math.floor(scroll / sp);
        b.fillStyle = 'rgba(230,170,120,0.22)';
        for (let n = -1; n < s.bw / sp + 2; n++) {
            const i = base + n;
            const x = n * sp - off + dh(i, 31) * sp * 0.6;
            const y = s.groundY + Math.round((s.bh - s.groundY) * (0.10 + dh(i, 32) * 0.72));
            const len = Math.max(2, Math.round(s.bw * (0.006 + dh(i, 33) * 0.012)));
            b.fillRect(Math.round(x), y, len, 1);
        }

        /* Крупные тёмные пятна — неровности грунта */
        b.fillStyle = 'rgba(30,18,20,0.30)';
        for (let n = -1; n < s.bw / (sp * 2) + 2; n++) {
            const i = base + n;
            const x = n * sp * 2 - ((scroll * 1.0) % (sp * 2)) + dh(i, 34) * sp;
            const y = s.groundY + Math.round((s.bh - s.groundY) * (0.28 + dh(i, 35) * 0.55));
            const rw = Math.max(3, Math.round(s.bw * (0.012 + dh(i, 36) * 0.02)));
            b.fillRect(Math.round(x), y, rw, 1);
        }
    },

    /* Предметы у дороги: кактусы, камни, табличка «нет сети», улитка.
     * Всё процедурное по индексу слота — бесконечная дорога бесплатно. */
    drawProps(b, s, t, scroll) {
        const sp = Math.max(34, Math.round(s.bw * 0.115));
        const off = scroll % sp;
        const base = Math.floor(scroll / sp);

        for (let n = -1; n < s.bw / sp + 2; n++) {
            const i = base + n;
            const x = Math.round(n * sp - off + dh(i, 41) * sp * 0.55);
            const kind = dh(i, 42);

            if (kind < 0.42) {
                /* Кактус: ствол и две руки, загнутые вверх. Руки растут
                 * с разных сторон и на разной высоте — если провести
                 * одну горизонтальную перекладину через ствол, кактус
                 * превращается в плюс. */
                const hh = Math.round(s.bh * (0.055 + dh(i, 43) * 0.060));
                const tw = Math.max(2, Math.round(s.bw * 0.011));
                const top = s.groundY - hh;
                b.fillStyle = C.cactus;
                b.fillRect(x, top, tw, hh);

                const armW = Math.max(2, Math.round(tw * 0.80));
                const armLen = Math.round(tw * 2.2);

                /* Левая рука: вниз-вбок, потом вверх */
                const lY = top + Math.round(hh * 0.46);
                b.fillRect(x - armLen, lY, armLen + armW, armW);
                b.fillRect(x - armLen, lY - Math.round(hh * 0.26), armW, Math.round(hh * 0.26) + armW);

                /* Правая рука: ниже и короче */
                const rY = top + Math.round(hh * 0.62);
                const rLen = Math.round(armLen * 0.8);
                b.fillRect(x + tw, rY, rLen, armW);
                b.fillRect(x + tw + rLen - armW, rY - Math.round(hh * 0.18), armW, Math.round(hh * 0.18) + armW);

                /* Светлая кромка слева — солнце с одной стороны */
                b.fillStyle = 'rgba(160,116,146,0.30)';
                b.fillRect(x, top + 1, 1, hh - 2);
            } else if (kind < 0.66) {
                /* Камень: два-три блока друг на друге */
                const rw = Math.round(s.bw * (0.012 + dh(i, 44) * 0.018));
                const rh = Math.max(2, Math.round(rw * 0.65));
                b.fillStyle = '#2c1f26';
                b.fillRect(x, s.groundY - rh, rw, rh);
                b.fillRect(x + Math.round(rw * 0.15), s.groundY - rh - 2, Math.round(rw * 0.55), 2);
                b.fillStyle = 'rgba(190,140,120,0.16)';
                b.fillRect(x, s.groundY - rh, rw, 1);
            } else if (kind < 0.86) {
                /* Табличка: столб и доска с перечёркнутой антенной.
                 * Пасхалка к «динозавру без интернета». */
                const postH = Math.round(s.bh * 0.075);
                const bwid = Math.round(s.bw * 0.036);
                const bhh = Math.round(s.bh * 0.032);
                const top = s.groundY - postH;
                b.fillStyle = '#2a1e22';
                b.fillRect(x + Math.round(bwid * 0.45), top, 2, postH);
                b.fillStyle = '#e3c9a4';
                b.fillRect(x, top - bhh, bwid, bhh);
                b.fillStyle = '#2a1e22';
                /* Антенна: три дуги, вырожденные в ступеньки */
                const ax = x + Math.round(bwid * 0.5);
                const ay = top - bhh + Math.round(bhh * 0.72);
                b.fillRect(ax - 1, ay, 2, Math.round(bhh * 0.22));
                b.fillRect(ax - Math.round(bwid * 0.22), ay - Math.round(bhh * 0.20), Math.round(bwid * 0.44), 1);
                b.fillRect(ax - Math.round(bwid * 0.12), ay - Math.round(bhh * 0.34), Math.round(bwid * 0.24), 1);
                /* Перечёркнуто */
                b.fillStyle = '#a8384a';
                b.fillRect(x + 2, top - Math.round(bhh * 0.5), bwid - 4, 1);
            } else {
                /* Улитка на камне. Медленная, но упорная. */
                const rw = Math.round(s.bw * 0.015);
                b.fillStyle = '#2c1f26';
                b.fillRect(x, s.groundY - 2, rw + 2, 2);
                const cx = x + Math.round(rw * 0.35);
                const cy = s.groundY - 4;
                const bobS = Math.sin(t * 1.1 + i) > 0.6 ? 1 : 0;
                b.fillStyle = C.snail;
                b.fillRect(cx, cy - bobS, Math.round(rw * 0.7), 2);
                b.fillStyle = '#8a6a44';
                b.fillRect(cx + Math.round(rw * 0.18), cy - 3 - bobS, 3, 3);
                b.fillStyle = '#f0d8b0';
                b.fillRect(cx + Math.round(rw * 0.72), cy - 3 - bobS, 1, 1);
            }
        }
    },

    /* ---------------------------------------------------------------- */
    /* Динозавр                                                          */
    /* ---------------------------------------------------------------- */

    /* Нога: бедро → колено → стопа. Линия толстая, концы квадратные —
     * на низком разрешении это и есть пиксельная нога. */
    drawLeg(b, s, u, phase, color) {
        const hipX = -1 * u;
        const hipY = -17 * u;
        const kneeX = hipX + Math.sin(phase) * 6 * u;
        const kneeY = hipY + 9 * u;
        const footX = hipX + Math.sin(phase + 0.75) * 10.5 * u;
        const liftFoot = Math.max(0, Math.cos(phase)) * 4.2 * u;
        const footY = -liftFoot;

        b.strokeStyle = color;
        b.lineWidth = Math.max(2, 5.2 * u);
        b.lineCap = 'butt';
        b.lineJoin = 'miter';
        b.beginPath();
        b.moveTo(hipX, hipY);
        b.lineTo(kneeX, kneeY);
        b.lineTo(footX, footY);
        b.stroke();

        /* Стопа — горизонтальный блок: без неё нога читается палкой */
        b.fillStyle = color;
        b.fillRect(Math.round(footX - 1.2 * u), Math.round(footY - 1.6 * u),
            Math.max(2, Math.round(4.2 * u)), Math.max(1, Math.round(2 * u)));
    },

    drawDino(b, s, t, dx, dy) {
        const u = s.dinoH / 48;
        const stride = t * 10.5;

        /* Покачивание в такт шагам: два раза за шаг, как у бегуна */
        const bob = Math.abs(Math.sin(stride)) * 1.6 * u;

        /* Пасхалка: остановка понюхать цветок */
        const sniff = cyc(t, 26, 3.4, 6);
        const sniffing = sniff >= 0;

        /* Пасхалка: подпрыгнуть без повода */
        const hop = cyc(t, 13, 0.78, 2);
        const hopLift = hop >= 0 ? Math.sin(hop * Math.PI) * 17 * u : 0;

        /* Пасхалка: праздничный колпак */
        const hat = cyc(t, 41, 7, 11);

        /* На бегу динозавр наклонён вперёд; на остановке выпрямляется
         * и опускает голову — так видно, что он именно остановился. */
        const lean = sniffing ? 1 : 0;
        const headDrop = sniffing ? Math.sin(sniff * Math.PI) * 6 * u : 0;
        const headFwd = sniffing ? Math.sin(sniff * Math.PI) * 4 * u : 0;

        /* Дыхание: грудь ходит, когда стоит */
        const breath = sniffing ? Math.sin(t * 3.4) * 0.6 * u : 0;

        b.save();
        b.translate(
            Math.round(dx),
            Math.round(dy - bob - hopLift)
        );

        /* Тень на земле: она главный признак того, что объект стоит на
         * земле, а не висит над ней. Прыжок поднимает динозавра, но тень
         * остаётся на грунте и слабеет — это и читается как прыжок. */
        const shadowA = 0.34 * (1 - hopLift / (17 * u + 1));
        b.fillStyle = 'rgba(24,12,16,' + Math.max(0.05, shadowA).toFixed(3) + ')';
        b.beginPath();
        b.ellipse(2 * u, bob + hopLift, 16 * u, 2.6 * u, 0, 0, SS.TAU);
        b.fill();

        /* Порядок: дальняя нога, хвост, тело, ближняя нога, рука, шея,
         * голова. Ближние части перекрывают дальние — так силуэт
         * читается объёмным без единой тени. */
        const phase = sniffing ? 0.35 : stride;

        /* Дальняя нога — темнее */
        this.drawLeg(b, s, u, phase + Math.PI, '#0e0b16');

        /* Хвост: клин назад и вниз, кончик чуть приподнят */
        b.fillStyle = C.dino;
        b.beginPath();
        b.moveTo(-14 * u, -30 * u);
        b.lineTo(-36 * u, -25 * u);
        b.lineTo(-33 * u, -20 * u);
        b.lineTo(-13 * u, -20 * u);
        b.closePath();
        b.fill();

        /* Тело: эллипс, наклонённый вперёд */
        b.beginPath();
        b.ellipse(-6 * u, -26 * u + breath, 13.5 * u, 9.5 * u, -0.12 + (lean ? 0.10 : 0), 0, SS.TAU);
        b.fill();

        /* Бедро-масса: перекрывает стык ноги с телом */
        b.beginPath();
        b.ellipse(-1 * u, -21 * u, 7.5 * u, 7 * u, 0, 0, SS.TAU);
        b.fill();

        /* Ближняя нога */
        this.drawLeg(b, s, u, phase, C.dino);

        /* Рука: короткая, прижата к груди. У т-рекса она такая и есть. */
        b.strokeStyle = C.dino;
        b.lineWidth = Math.max(1.5, 3.2 * u);
        b.beginPath();
        b.moveTo(2 * u, -28 * u);
        b.lineTo(7 * u, -25 * u);
        b.lineTo(9 * u, -26.5 * u);
        b.stroke();

        /* Шея: от груди вверх и вперёд */
        b.fillStyle = C.dino;
        b.beginPath();
        b.moveTo(-1 * u, -31 * u);
        b.lineTo(4 * u, -46 * u);
        b.lineTo(11 * u, -47 * u);
        b.lineTo(9 * u, -32 * u);
        b.closePath();
        b.fill();

        /* Голова: череп, морда, челюсть. Без глаз — по условию силуэт.
         * Слегка опущена при остановке: это читается как «нюхает». */
        const hx = headFwd;
        const hy = headDrop;
        b.beginPath();
        b.moveTo(2 * u + hx, -48 * u + hy);
        b.lineTo(16 * u + hx, -48 * u + hy);
        b.lineTo(18 * u + hx, -43 * u + hy);
        b.lineTo(23 * u + hx, -43 * u + hy);
        b.lineTo(23 * u + hx, -39 * u + hy);
        b.lineTo(12 * u + hx, -38 * u + hy);
        b.lineTo(2 * u + hx, -39 * u + hy);
        b.closePath();
        b.fill();

        /* Челюсть: отдельный блок ниже морды, с щелью между ними */
        b.fillRect(
            Math.round(10 * u + hx), Math.round(-38 * u + hy),
            Math.round(11 * u), Math.max(1, Math.round(2.4 * u))
        );

        /* Светлая кромка сверху: один пиксель по спине и голове.
         * Она отделяет силуэт от тёмного неба у горизонта. */
        b.fillStyle = C.rim;
        b.fillRect(Math.round(2 * u + hx), Math.round(-48 * u + hy), Math.round(13 * u), 1);
        b.fillRect(Math.round(-8 * u), Math.round(-35 * u), Math.round(6 * u), 1);

        /* Колпак: конус из трёх ступенек + помпон */
        if (hat >= 0) {
            const hx2 = 9 * u + hx;
            const hy2 = -48 * u + hy;
            b.fillStyle = '#d24a6a';
            b.fillRect(Math.round(hx2 - 3 * u), Math.round(hy2 - 2 * u), Math.round(7 * u), Math.max(1, Math.round(2 * u)));
            b.fillRect(Math.round(hx2 - 1.5 * u), Math.round(hy2 - 5 * u), Math.round(4 * u), Math.max(1, Math.round(3 * u)));
            b.fillRect(Math.round(hx2), Math.round(hy2 - 8 * u), Math.max(1, Math.round(2 * u)), Math.max(1, Math.round(3 * u)));
            b.fillStyle = '#ffd86a';
            b.fillRect(Math.round(hx2), Math.round(hy2 - 10 * u), Math.max(1, Math.round(2 * u)), Math.max(1, Math.round(2 * u)));
        }

        /* Птица на спине: садится на 12 секунд из 23 */
        const perch = cyc(t, 23, 12, 4);
        if (perch >= 0) {
            const flyOff = perch > 0.82 ? (perch - 0.82) / 0.18 : 0;
            const bx = -9 * u - flyOff * 26 * u;
            const by = -36 * u - flyOff * flyOff * 26 * u;
            b.fillStyle = '#3a2a34';
            b.fillRect(Math.round(bx), Math.round(by), Math.max(1, Math.round(3 * u)), Math.max(1, Math.round(2 * u)));
            b.fillRect(Math.round(bx + 2.6 * u), Math.round(by - 1 * u), Math.max(1, Math.round(1.6 * u)), Math.max(1, Math.round(1.6 * u)));
            /* Хвостик вверх */
            b.fillRect(Math.round(bx - 1 * u), Math.round(by - 1 * u), Math.max(1, Math.round(1.4 * u)), 1);
            /* Крыло поднимается, когда улетает */
            if (flyOff > 0) {
                const wa = Math.abs(Math.sin(t * 22)) * 3 * u;
                b.fillRect(Math.round(bx + 1 * u), Math.round(by - 1 - wa), Math.max(1, Math.round(3 * u)), 1);
            }
        }

        b.restore();

        /* Цветок у ног, когда динозавр нюхает */
        if (sniffing) {
            const fx = Math.round(dx + 20 * u);
            const fy = Math.round(dy - 5 * u);
            b.strokeStyle = '#2f4a2a';
            b.lineWidth = Math.max(1, u);
            b.beginPath();
            b.moveTo(fx, dy);
            b.lineTo(fx, fy);
            b.stroke();
            b.fillStyle = '#f0c95a';
            b.fillRect(fx - 1, fy - 2, 3, 3);
            b.fillStyle = '#e07a4a';
            b.fillRect(fx, fy - 3, 1, 1);
        }

        return { u: u, phase: phase, sniffing: sniffing };
    },

    /* ---------------------------------------------------------------- */
    /* Небесные пасхалки                                                 */
    /* ---------------------------------------------------------------- */

    drawPtero(b, s, t) {
        const p = cyc(t, 19, 9.5, 3);
        if (p < 0) return;

        /* Летит справа налево, чуть быстрее параллакса облаков */
        const x = s.bw * (1.15 - p * 1.35);
        const y = s.bh * 0.16 + Math.sin(t * 1.1) * s.bh * 0.02;
        const flap = Math.sin(t * 7.5) > 0;
        const u = s.bh / 210;

        b.fillStyle = 'rgba(30,20,40,0.72)';
        /* Тело */
        b.fillRect(Math.round(x), Math.round(y), Math.round(9 * u), Math.max(1, Math.round(2 * u)));
        /* Клюв */
        b.fillRect(Math.round(x - 4 * u), Math.round(y + 0.5 * u), Math.round(4 * u), Math.max(1, Math.round(u)));
        /* Крылья: вверх или вниз, в зависимости от фазы */
        if (flap) {
            b.beginPath();
            b.moveTo(x + 1 * u, y);
            b.lineTo(x + 6 * u, y - 7 * u);
            b.lineTo(x + 11 * u, y);
            b.closePath();
            b.fill();
        } else {
            b.beginPath();
            b.moveTo(x + 1 * u, y + 2 * u);
            b.lineTo(x + 6 * u, y + 8 * u);
            b.lineTo(x + 11 * u, y + 2 * u);
            b.closePath();
            b.fill();
        }
        /* Гребень */
        b.fillRect(Math.round(x + 7 * u), Math.round(y - 1.4 * u), Math.round(3 * u), Math.max(1, Math.round(u)));
    },

    drawUfo(b, s, t) {
        const p = cyc(t, 34, 11, 15);
        if (p < 0) return;

        const x = s.bw * (0.20 + p * 0.62);
        const y = s.bh * (0.13 + Math.sin(t * 0.9) * 0.012);
        const u = s.bh / 210;
        const hover = Math.sin(t * 3.2) * u;

        /* Луч: сужающийся конус вниз, полупрозрачный */
        const beamTop = y + 3 * u;
        const beamBot = s.groundY - 2 * u;
        b.save();
        b.globalCompositeOperation = 'lighter';
        const bg = b.createLinearGradient(0, beamTop, 0, beamBot);
        bg.addColorStop(0, 'rgba(150,255,210,0.20)');
        bg.addColorStop(0.6, 'rgba(120,230,190,0.06)');
        bg.addColorStop(1, 'rgba(120,230,190,0)');
        b.fillStyle = bg;
        b.beginPath();
        b.moveTo(x - 3 * u, beamTop);
        b.lineTo(x + 3 * u, beamTop);
        b.lineTo(x + 11 * u, beamBot);
        b.lineTo(x - 11 * u, beamBot);
        b.closePath();
        b.fill();
        b.restore();

        /* Корпус: сплюснутый диск и купол */
        b.fillStyle = 'rgba(40,44,52,0.92)';
        b.beginPath();
        b.ellipse(x, y + hover, 11 * u, 2.6 * u, 0, 0, SS.TAU);
        b.fill();
        b.fillStyle = 'rgba(150,220,220,0.55)';
        b.beginPath();
        b.ellipse(x, y + hover - 1.6 * u, 5 * u, 2.6 * u, 0, Math.PI, SS.TAU);
        b.fill();

        /* Мигающие огни по краю диска */
        const blink = Math.sin(t * 6) > 0;
        b.fillStyle = blink ? 'rgba(255,220,120,0.95)' : 'rgba(160,120,90,0.55)';
        b.fillRect(Math.round(x - 7 * u), Math.round(y + hover), Math.max(1, Math.round(1.6 * u)), Math.max(1, Math.round(u)));
        b.fillRect(Math.round(x + 6 * u), Math.round(y + hover), Math.max(1, Math.round(1.6 * u)), Math.max(1, Math.round(u)));
    },

    /* Мелкий динозаврик плетётся позади и постепенно отстаёт.
     * Он и есть главная шутка: рядом с нами бежит большой, а этот
     * старается. Раз в цикл он догоняет и снова отстаёт. */
    drawChaser(b, s, t, dx, dy) {
        const cycle = (t % 21) / 21;
        /* Отставание растёт, потом он рвётся вперёд и снова отстаёт */
        const gap = 30 + cycle * 120 - (cycle > 0.85 ? (cycle - 0.85) * 700 : 0);
        const x = dx - gap;
        if (x < -40) return;

        const u = (s.dinoH / 48) * 0.46;
        const stride = t * 15;
        const bob = Math.abs(Math.sin(stride)) * 1.4 * u;

        b.save();
        b.translate(Math.round(x), Math.round(dy - bob));

        /* Ноги */
        this.drawLeg(b, s, u, stride + Math.PI, '#120e1c');
        b.fillStyle = '#241a2e';
        /* Хвост */
        b.beginPath();
        b.moveTo(-6 * u, -12 * u);
        b.lineTo(-17 * u, -9 * u);
        b.lineTo(-6 * u, -6 * u);
        b.closePath();
        b.fill();
        /* Тело */
        b.beginPath();
        b.ellipse(-2 * u, -11 * u, 7 * u, 5 * u, 0, 0, SS.TAU);
        b.fill();
        this.drawLeg(b, s, u, stride, '#241a2e');
        /* Голова — крупная, детская пропорция */
        b.beginPath();
        b.ellipse(6 * u, -14 * u, 5 * u, 4.4 * u, 0, 0, SS.TAU);
        b.fill();
        b.fillRect(Math.round(8 * u), Math.round(-13 * u), Math.round(4 * u), Math.max(1, Math.round(2 * u)));
        /* У него глаз есть: контраст с безглазым большим */
        b.fillStyle = '#f4e6c8';
        b.fillRect(Math.round(7 * u), Math.round(-15.4 * u), Math.max(1, Math.round(1.6 * u)), Math.max(1, Math.round(1.6 * u)));

        b.restore();
    },

    /* ---------------------------------------------------------------- */
    /* Пыль                                                              */
    /* ---------------------------------------------------------------- */

    updateDust(s, t, dt, dx, dy, running) {
        const u = s.dinoH / 48;

        /* Новая порция пыли раз в 0.09 с из-под стопы */
        s._dustTimer = (s._dustTimer || 0) + dt;
        if (running && s._dustTimer > 0.09) {
            s._dustTimer = 0;
            const side = Math.random() > 0.5 ? 1 : -1;
            s.dust.push({
                x: dx - 2 * u + side * 5 * u,
                y: dy - 2 * u,
                vx: -s.speed * (0.16 + Math.random() * 0.20),
                vy: -(6 + Math.random() * 14),
                life: 0,
                max: 0.5 + Math.random() * 0.4,
                r: 1 + Math.random() * 1.6
            });
        }

        for (let i = s.dust.length - 1; i >= 0; i--) {
            const d = s.dust[i];
            d.life += dt;
            if (d.life > d.max) {
                s.dust.splice(i, 1);
                continue;
            }
            d.x += d.vx * dt;
            d.y += d.vy * dt;
            d.vy += 26 * dt;
            d.r += dt * 5;
        }

        /* Потолок на количество частиц: иначе на слабой машине
         * массив растёт и кадр проседает */
        if (s.dust.length > 60) s.dust.splice(0, s.dust.length - 60);
    },

    drawDust(b, s) {
        b.fillStyle = C.dust;
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            const a = 1 - d.life / d.max;
            b.globalAlpha = a * 0.42;
            const r = Math.max(1, Math.round(d.r));
            b.fillRect(Math.round(d.x), Math.round(d.y), r, r);
        }
        b.globalAlpha = 1;
    },

    /* ---------------------------------------------------------------- */
    /* Кадр                                                              */
    /* ---------------------------------------------------------------- */

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        if (s._w !== w || s._h !== h) {
            s._w = w;
            s._h = h;
            this.layout(s);
        }

        const b = s.bctx;
        const bw = s.bw;
        const bh = s.bh;

        /* Мировое время в пикселях буфера */
        const scroll = t * s.speed;

        this.drawSky(b, s, t);
        this.drawMesas(b, s, t, scroll);
        this.drawPtero(b, s, t);
        this.drawUfo(b, s, t);
        this.drawDunes(b, s, t, scroll);
        this.drawGround(b, s, t, scroll);
        this.drawProps(b, s, t, scroll);

        /* Позиция динозавра: чуть правее центра, камера «едет рядом».
         * Медленное покачивание влево-вправо — как от шага оператора. */
        const sway = Math.sin(t * 0.37) * bw * 0.006 + Math.sin(t * 1.13) * bw * 0.0025;
        const dx = bw * 0.42 + sway;
        const dy = s.groundY;

        this.drawChaser(b, s, t, dx, dy);
        const info = this.drawDino(b, s, t, dx, dy);

        this.updateDust(s, t, Math.min(dt, 0.05), dx, dy, !info.sniffing);
        this.drawDust(b, s);

        /* Передний план: тёмная полоса грунта у самой камеры с редкими
         * травинками. Крестики из прямоугольников читались как знаки
         * препинания на земле — траву делаем наклонными штрихами. */
        const fgTop = bh - Math.round(bh * 0.055);
        b.fillStyle = 'rgba(18,11,16,0.85)';
        b.fillRect(0, fgTop, bw, bh - fgTop);

        b.strokeStyle = '#120d18';
        b.lineWidth = Math.max(1, Math.round(bh * 0.0025));
        for (let i = 0; i < 40; i++) {
            const x = ((dh(i, 73) * bw * 1.6 - scroll * 2.2) % (bw * 1.6) + bw * 1.6) % (bw * 1.6) - bw * 0.3;
            const hh = bh * (0.020 + dh(i, 71) * 0.045);
            const lean = (dh(i, 74) - 0.5) * hh * 0.55;
            b.beginPath();
            b.moveTo(x, bh);
            b.quadraticCurveTo(x + lean * 0.4, bh - hh * 0.55, x + lean, bh - hh);
            b.stroke();
        }

        /* Композит: без сглаживания, ровно в экранный размер */
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(s.buf, 0, 0, bw, bh, 0, 0, w, h);

        /* Мягкая виньетка поверх пикселей: она снимает «резкость»
         * картинки и не даёт кадру выглядеть как тестовая сцена. */
        SS.vignette(ctx, w, h, 0.86);
    }
});
