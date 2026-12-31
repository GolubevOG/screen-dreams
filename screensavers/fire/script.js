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

    /* Ошибка кадра: один раз сообщаем и неspam-им консоль. Сцены с GPU
     * могут падать в fallback по разным причинам — важно увидеть это. */
    function reportFrameError(e) {
        window.__sdFrameError = String(e && e.message ? e.message : e).slice(0, 300);
        if (window.SS && window.SS.gpu && window.SS.gpu.onError) {
            try { window.SS.gpu.onError(window.__sdFrameError); } catch (e2) { /* тихо */ }
        }
    }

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

    /** HSL (h 0..360, s/l 0..100) → [r, g, b] 0..255. Для fallback-путей,
     * которым нужны пиксели ImageData, а не CSS-цвет. */
    function hsl2rgb(h, s, l) {
        const hh = ((h % 360) + 360) % 360;
        const ss = clamp(s, 0, 100) / 100;
        const ll = clamp(l, 0, 100) / 100;
        const c = (1 - Math.abs(2 * ll - 1)) * ss;
        const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
        const m = ll - c / 2;
        let r = 0, g = 0, b = 0;
        if (hh < 60) { r = c; g = x; }
        else if (hh < 120) { r = x; g = c; }
        else if (hh < 180) { g = c; b = x; }
        else if (hh < 240) { g = x; b = c; }
        else if (hh < 300) { r = x; b = c; }
        else { r = c; b = x; }
        return [
            Math.round((r + m) * 255),
            Math.round((g + m) * 255),
            Math.round((b + m) * 255)
        ];
    }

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

    /* Предупреждение о fallback: пользователь должен видеть, почему GPU-сцена
     * работает не на полную (нет WebGPU/адаптера/контекста или шейдер не собрался),
     * а не гадать над молча упрощённой картинкой. В превью внутри галереи
     * не показываем — там мелко и мешает карточке. */
    function showFallbackNotice(reason, isShader) {
        if (document.querySelector('.sd-notice')) return;
        const style = document.createElement('style');
        style.textContent =
            '.sd-notice{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:200;' +
            'max-width:min(620px,calc(100vw - 32px));padding:12px 16px;border-radius:10px;' +
            'background:rgba(30,22,8,.92);border:1px solid rgba(250,194,19,.45);color:#f4e9c8;' +
            'font:13px/1.45 system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.5);' +
            'pointer-events:none;text-align:center}' +
            '.sd-notice b{color:#fac213}';
        document.head.appendChild(style);
        const box = document.createElement('div');
        box.className = 'sd-notice';
        box.setAttribute('role', 'status');
        const title = isShader ? 'Ошибка GPU-шейдера' : 'WebGPU недоступен';
        const tail = isShader
            ? ' Сцена переключилась на упрощённый режим Canvas 2D.'
            : ' Сцена работает в упрощённом режиме Canvas 2D. Полная версия требует видеокарты и браузера с поддержкой WebGPU (Chrome/Edge 113+).';
        box.innerHTML = '<b>' + title + ':</b> ' + escapeText(reason) + '.' + tail;
        document.body.appendChild(box);
        /* Не висит вечно: через 14 секунд убираем, чтобы не мешать просмотру */
        setTimeout(function () { if (box.parentNode) box.parentNode.removeChild(box); }, 14000);
    }

    function escapeText(v) {
        return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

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

        /* GPU-сценам 2D-контекст не нужен и вреден: canvas с 2D-контекстом
         * нельзя перевести в webgpu-контекст (getContext вернёт null), и
         * сцена молча упадёт в fallback. Поэтому 2D-контекст создаётся
         * ЛЕНИВО — только когда сцена реально дошла до drawFallback (WebGPU
         * нет или initGPU упал). Раньше для GPU-сцен ctx был null навсегда,
         * и при отсутствии WebGPU все 36 GPU-сцен рисовали чёрный экран. */
        const wantsGPU = config.gpu === true;
        let ctx = wantsGPU ? null : canvas.getContext('2d', { alpha: false });
        let ctxDpr = 1;

        function ensure2d() {
            if (ctx) return ctx;
            try {
                ctx = canvas.getContext('2d', { alpha: false });
            } catch (e) {
                ctx = null;
            }
            if (ctx) ctx.setTransform(ctxDpr, 0, 0, ctxDpr, 0, 0);
            return ctx;
        }

        const s = {
            canvas: canvas,
            get ctx() {
                return ensure2d();
            },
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
            ctxDpr = dpr;
            if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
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

            if (config.frame) {
                try {
                    config.frame.call(config, s);
                } catch (e) {
                    /* Ошибка кадра не должна убивать цикл: один раз
                     * сообщаем и продолжаем — сцена сама решит, что делать. */
                    if (!s._frameErrShown) {
                        s._frameErrShown = true;
                        reportFrameError(e);
                    }
                }
            }

            /* GPU-сцена попробовала GPU и не смогла (или рисовала ошибку
             * шейдера): один раз показываем пользователю причину — иначе он
             * видит упрощённый fallback и не понимает, почему картинка «не та». */
            if (wantsGPU && !s._gpuNoticeShown && !isPreview) {
                const gpuApi = window.SS && window.SS.gpu;
                const gpuErr = gpuApi && gpuApi.failure ? gpuApi.failure() : null;
                const shaderErr = window.__sdShaderError;
                if (gpuErr) {
                    s._gpuNoticeShown = true;
                    showFallbackNotice(gpuErr, false);
                } else if (shaderErr && s.frameCount > 2) {
                    s._gpuNoticeShown = true;
                    showFallbackNotice(shaderErr, true);
                } else if (s.frameCount > 60 && !s._gpuReady) {
                    /* initGPU вернул false молча: WebGPU нет или адаптер не дали */
                    const supported = !!(gpuApi && gpuApi.supported && gpuApi.supported());
                    s._gpuNoticeShown = true;
                    showFallbackNotice(
                        supported
                            ? 'GPU-путь не запустился: видеокарта или WebGPU-адаптер недоступны'
                            : 'браузер не поддерживает WebGPU',
                        false
                    );
                }
            }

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

        /* 66 сцен вызывают clamp(...) в коде сцены (внутри drawFallback и
         * т.п.), но kit.js был IIFE и наружу clamp не отдавал. Даём SS.clamp,
         * а заодно кладём глобальные алиасы clamp/lerp/smoothstep — иначе
         * такие fallback-пути падали с ReferenceError. */
        try {
            if (typeof window.clamp === 'undefined') window.clamp = clamp;
            if (typeof window.lerp === 'undefined') window.lerp = lerp;
            if (typeof window.smoothstep === 'undefined') window.smoothstep = smoothstep;
        } catch (e) { /* тихо */ }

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
        hsl2rgb: hsl2rgb,
        glow: glow,
        vignette: vignette,
        PALETTES: PALETTES,
        paletteToColors: paletteToColors
    };
})();

/* script.js */
/* Fire — костёр в ночном лесу.
 *
 * Прежняя версия пускала частицы снизу вверх и у каждого кадра
 * затухала весь экран. Получалась стена искр без источника.
 *
 * Здесь огонь привязан к очагу. Поленница лежит на земле: брёвна,
 * угли между ними, зола. Пламя растёт из углей — не из ниоткуда.
 *
 * Три физических вещи делают огонь огнём.
 *
 * Первое: пламя — конвективный столб. Нагретый газ легче холодного,
 * поэтому он поднимается, а на его место приходит воздух с боков.
 * Отсюда узкое основание и расширение вверх: язык пламени сужается
 * к низу, а не к верху. Если рисовать конус остриём вверх — получается
 * ёлка, а не огонь.
 *
 * Второе: вихревое движение. Поднимающийся газ закручивается в
 * вихри — их видно как завитки на краю пламени. Поэтому каждая
 * частица пламени качается по синусоиде, у которой амплитуда растёт
 * с высотой: у основания пламя стоит ровно, вверху его треплет.
 *
 * Третье: цвет по температуре, а не по случайности. Внизу пламени
 * самое горячее — бело-жёлтое; выше газ остывает и краснеет; на самом
 * верху — тёмно-красный дым. Плюс в основании синеватое ядро: туда
 * приходит кислород, и там горит самое жаркое.
 *
 * Слои: ночное небо → луна и звёзды → дальний лес → земля и зола →
 * очаг с углями → пламя → искры и угольки → дым → световой ореол →
 * отблеск на земле → виньетка.
 */
SS.start({
    title: 'Fire',

    init(s) {
        s.rnd = SS.rng(9001);
        s.noise = SS.makeNoise(3141);
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        const r = s.rnd;

        /* Очаг: чуть левее центра — симметрия скучна */
        s.heart = {
            x: w * (0.46 + r() * 0.06),
            y: h * 0.815
        };

        /* Поленница: брёвна лежат под углом друг к другу, как их
         * действительно кладут — два внизу, два поперёк сверху.
         * Лучше — шалашом: брёвна сходятся к центру костра, поэтому
         * огонь горит в их средоточии, а не над плоским настилом. */
        s.logs = [
            { ang: -0.30, len: 0.19, th: 0.021, y: 0.014, shade: 0 },
            { ang: 0.29, len: 0.18, th: 0.020, y: 0.014, shade: 1 },
            { ang: -0.10, len: 0.16, th: 0.018, y: 0.000, shade: 2 },
            { ang: 0.13, len: 0.155, th: 0.017, y: -0.004, shade: 3 },
            { ang: -0.52, len: 0.15, th: 0.015, y: -0.016, shade: 1 },
            { ang: 0.50, len: 0.145, th: 0.015, y: -0.016, shade: 0 }
        ];

        /* Угли: раскалённые точки между брёвнами, каждая дышит своим
         * ритмом — угли тлеют неравномерно */
        s.embers = [];
        for (let i = 0; i < 40; i++) {
            const spread = Math.min(w, h) * 0.10;
            s.embers.push({
                x: s.heart.x + (r() - 0.5) * spread * 2.0,
                y: s.heart.y + (r() - 0.3) * spread * 0.35,
                rad: 1.5 + r() * 5.5,
                ph: r() * SS.TAU,
                sp: 0.5 + r() * 1.8,
                base: 0.35 + r() * 0.5
            });
        }

        /* Искры: то, что реально летит вверх. Отдельная популяция
         * с собственными жизнями — иначе огонь и искры сливаются
         * в одно пятно. */
        s.sparks = [];
        for (let i = 0; i < 90; i++) {
            s.sparks.push(this.newSpark(s, true));
        }

        /* Дым: крупные медленные клубы над огнём */
        s.smoke = [];
        for (let i = 0; i < 26; i++) {
            s.smoke.push({
                x: s.heart.x + (r() - 0.5) * w * 0.10,
                y: s.heart.y - h * (0.12 + r() * 0.40),
                rad: Math.min(w, h) * (0.05 + r() * 0.10),
                a: 0.03 + r() * 0.055,
                vy: -Math.min(w, h) * (0.008 + r() * 0.020),
                vx: (r() - 0.5) * Math.min(w, h) * 0.005,
                ph: r() * SS.TAU,
                sp: 0.2 + r() * 0.5
            });
        }

        /* Дальний лес: силуэты елей на фоне неба */
        s.trees = [];
        for (let i = 0; i < 26; i++) {
            s.trees.push({
                x: (i + 0.5 + (r() - 0.5) * 0.8) / 26 * w * 1.1 - w * 0.05,
                size: h * (0.10 + r() * 0.16),
                lean: (r() - 0.5) * 0.08,
                tiers: 4 + Math.floor(r() * 3),
                phase: r() * SS.TAU
            });
        }

        /* Звёзды */
        s.stars = [];
        for (let i = 0; i < 110; i++) {
            s.stars.push({
                x: r() * w,
                y: r() * h * 0.5,
                rad: 0.4 + r() * 1.2,
                a: 0.10 + r() * 0.5,
                ph: r() * SS.TAU,
                sp: 0.4 + r() * 1.6
            });
        }

        /* Дизеринг. Восемь бит на канал — это 256 ступеней, и на
         * плавном градиенте по тёмному фону каждая ступень видна как
         * кольцо или полоса. Мелкий шум поверх кадра разбивает
         * границы между ступенями, и глаз видит плавный переход.
         *
         * Шум только положительный и очень слабый (0..7 уровней):
         * в аддитивном режиме он подмешивает ровно столько, чтобы
         * сбить порог округления, но не поднимать чёрное. */
        const TILE = 128;
        const tile = document.createElement('canvas');
        tile.width = TILE;
        tile.height = TILE;
        const tctx = tile.getContext('2d');
        const img = tctx.createImageData(TILE, TILE);
        for (let i = 0; i < img.data.length; i += 4) {
            const v = Math.random() * 7;
            img.data[i] = v;
            img.data[i + 1] = v;
            img.data[i + 2] = v;
            img.data[i + 3] = 255;
        }
        tctx.putImageData(img, 0, 0);
        s.grain = s.ctx.createPattern(tile, 'repeat');
    },

    newSpark(s, initial) {
        const r = s.rnd;
        const spread = Math.min(s.w, s.h) * 0.075;
        return {
            x: s.heart.x + (r() - 0.5) * spread * 2,
            y: initial ? s.heart.y - r() * s.h * 0.45 : s.heart.y - r() * s.h * 0.03,
            /* Скорость вверх: восходящий поток подхватывает искру */
            vy: -Math.min(s.w, s.h) * (0.10 + r() * 0.28),
            vx: (r() - 0.5) * Math.min(s.w, s.h) * 0.05,
            size: 0.6 + Math.pow(r(), 2) * 2.2,
            life: 1,
            /* Искра гаснет за счёт теплоотдачи: чем меньше, тем быстрее */
            decay: 0.22 + r() * 0.55,
            ph: r() * SS.TAU,
            swayAmp: Math.min(s.w, s.h) * (0.006 + r() * 0.020),
            swaySp: 1.2 + r() * 2.6
        };
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        /* --- Небо: от почти чёрного сверху к тёплому у земли от огня --- */
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#05060d');
        sky.addColorStop(0.30, '#0a0d1a');
        sky.addColorStop(0.58, '#141422');
        sky.addColorStop(0.76, '#241a1e');
        sky.addColorStop(1, '#0c0a0c');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        this.drawStars(s, t);

        /* --- Луна: тусклая, за лесом. Даёт холодный контрапункт
         * тёплому огню — без него кадр монохромный --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.80, h * 0.18, Math.min(w, h) * 0.28, 'rgba(150,180,240,0.85)', 0.09);
        ctx.restore();
        ctx.fillStyle = 'rgba(222,232,250,0.55)';
        ctx.beginPath();
        ctx.arc(w * 0.80, h * 0.18, Math.min(w, h) * 0.026, 0, SS.TAU);
        ctx.fill();

        /* --- Дальний лес --- */
        this.drawTrees(s, t);

        /* --- Земля: тёмная, но не чёрная — её подсвечивает очаг --- */
        this.drawGround(s, t);

        /* --- Поленница, потом угли поверх неё: угли лежат МЕЖДУ
         * брёвнами, поэтому рисуются после, а не до. --- */
        this.drawLogs(s, t);
        this.drawEmbers(s, t);

        /* --- Пламя: столб, растущий из углей --- */
        this.drawFlame(s, t);

        /* --- Искры --- */
        this.updateSparks(s, t, s.dt);

        /* --- Дым поверх пламени, но под светом --- */
        this.drawSmoke(s, t, s.dt);

        /* --- Световой ореол: главный источник тепла в кадре --- */
        this.drawFirelight(s, t);

        this.drawSparks(s, t);

        SS.vignette(ctx, w, h, 0.86);

        /* Дизеринг последним слоем: только так он разбивает ступени
         * во ВСЕХ градиентах кадра, включая пламя и ореол. Режим
         * lighter с почти чёрным шумом подмешивает по чуть-чуть. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = s.grain;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
    },

    drawStars(s, t) {
        const { ctx } = s;
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const a = st.a * (0.5 + 0.5 * Math.sin(t * st.sp + st.ph));
            if (a < 0.03) continue;
            ctx.fillStyle = 'rgba(210,225,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.rad, 0, SS.TAU);
            ctx.fill();
        }
    },

    drawTrees(s, t) {
        const { ctx, w, h } = s;
        const baseY = h * 0.72;

        for (let i = 0; i < s.trees.length; i++) {
            const tr = s.trees[i];
            const size = tr.size;
            const sway = Math.sin(t * 0.4 + tr.phase) * size * 0.008;

            ctx.save();
            ctx.translate(tr.x + sway, baseY);
            ctx.rotate(tr.lean);

            /* Деревья не чёрные: огонь подсвечивает их снизу. Чем
             * ближе к очагу по горизонтали, тем сильнее подсветка.
             * Подсвечиваем сами ярусы, а не прямоугольник за ними:
             * прямоугольник светил мимо силуэта и выдавал себя. */
            const dx = Math.abs(tr.x - s.heart.x) / w;
            const lit = Math.max(0, 1 - dx * 2.6);

            ctx.fillStyle = 'rgba(3,4,8,0.96)';
            for (let k = 0; k < tr.tiers; k++) {
                const p = k / (tr.tiers - 1);
                const y0 = -size * (0.10 + p * 0.82);
                const halfW = size * (0.26 - p * 0.19);
                const hTier = size * 0.26;

                ctx.beginPath();
                ctx.moveTo(0, y0 - hTier);
                ctx.lineTo(halfW, y0);
                ctx.lineTo(-halfW, y0);
                ctx.closePath();
                ctx.fill();

                /* Тёплая кромка на нижнем срезе яруса от огня */
                if (lit > 0.05) {
                    ctx.strokeStyle = 'rgba(255,140,55,' + (0.18 * lit).toFixed(3) + ')';
                    ctx.lineWidth = 1;
                    ctx.beginPath();
                    ctx.moveTo(-halfW, y0);
                    ctx.lineTo(halfW, y0);
                    ctx.stroke();
                }
            }
            ctx.restore();
        }
    },

    drawGround(s, t) {
        const { ctx, w, h } = s;
        const g = ctx.createLinearGradient(0, h * 0.70, 0, h);
        g.addColorStop(0, '#1a1410');
        g.addColorStop(0.35, '#120e0a');
        g.addColorStop(1, '#070505');
        ctx.fillStyle = g;
        ctx.fillRect(0, h * 0.70, w, h * 0.30);

        /* Кромка земли: трава и мелкий сор, освещённые снизу огнём.
         * Рисуем короткими штрихами по неровной линии. */
        ctx.save();
        const steps = 60;
        for (let i = 0; i < steps; i++) {
            const nx = i / steps;
            const x = nx * w;
            /* Огибающая: у очага земля выше, к краям уходит вниз */
            const dx = (nx - s.heart.x / w);
            const bump = Math.exp(-dx * dx * 9) * h * 0.010;
            const y = h * 0.722 - bump + Math.sin(nx * 31) * h * 0.002;

            const dxh = Math.abs(nx - s.heart.x / w);
            const lit = Math.max(0, 1 - dxh * 3.4);
            const bladeH = h * (0.006 + (i % 4) * 0.004);

            ctx.strokeStyle = lit > 0.02
                ? 'rgba(' + Math.round(120 + lit * 110) + ',' + Math.round(60 + lit * 60) + ',' + Math.round(25 + lit * 20) + ',' + (0.25 + lit * 0.5).toFixed(3) + ')'
                : 'rgba(30,26,22,0.6)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x + Math.sin(i * 2.3) * 3, y - bladeH);
            ctx.stroke();
        }
        ctx.restore();
    },

    /* Поленница: брёвна тёмные сверху и раскалённые снизу. Именно
     * переход от горящего низа к холодному верху читается как «дрова». */
    drawLogs(s, t) {
        const { ctx, w, h } = s;
        const sc = Math.min(w, h);

        for (let i = 0; i < s.logs.length; i++) {
            const lg = s.logs[i];
            const len = lg.len * sc * 1.5;
            const th = lg.th * sc;
            const cx = s.heart.x;
            const cy = s.heart.y + lg.y * sc;

            ctx.save();
            ctx.translate(cx, cy);
            ctx.rotate(lg.ang);
            ctx.translate(-len * 0.5, 0);

            /* Тело бревна: цилиндр. Верх — тёмный, низ — раскалён.
             * Линейный градиент по толщине даёт объём без фильтров. */
            const g = ctx.createLinearGradient(0, -th * 0.5, 0, th * 0.5);
            g.addColorStop(0, '#2a1e16');
            g.addColorStop(0.35, '#3a2418');
            g.addColorStop(0.62, '#7a2f0d');
            g.addColorStop(0.85, '#c05a12');
            g.addColorStop(1, '#e89018');
            ctx.fillStyle = g;
            /* Бревно — не цилиндр с плоскими торцами, а сужающийся к
             * концам обрубок: у настоящего полена tapered ствол. */
            ctx.beginPath();
            ctx.moveTo(0, -th * 0.36);
            ctx.quadraticCurveTo(len * 0.5, -th * 0.62, len, -th * 0.30);
            ctx.lineTo(len, th * 0.30);
            ctx.quadraticCurveTo(len * 0.5, th * 0.62, 0, th * 0.36);
            ctx.closePath();
            ctx.fill();

            /* Трещины: уголь растрескивается, из щелей идёт жар */
            const cracks = 3 + (lg.shade % 2);
            for (let k = 0; k < cracks; k++) {
                const p = (k + 0.5) / cracks;
                const cx2 = len * p + Math.sin(k * 4.1) * len * 0.03;
                ctx.strokeStyle = 'rgba(255,' + (150 + (k % 2) * 60) + ',60,' +
                    (0.35 + 0.35 * Math.sin(t * 2.4 + k + i * 2)).toFixed(3) + ')';
                ctx.lineWidth = Math.max(0.8, th * 0.09);
                ctx.beginPath();
                ctx.moveTo(cx2, -th * 0.15);
                ctx.lineTo(cx2 + th * 0.3, th * 0.25);
                ctx.stroke();
            }

            /* Торцы: срез бревна светлее и с годовыми кольцами */
            ctx.fillStyle = '#4a3324';
            ctx.beginPath();
            ctx.ellipse(len, 0, th * 0.22, th * 0.30, 0, 0, SS.TAU);
            ctx.fill();
            ctx.fillStyle = 'rgba(20,14,10,0.55)';
            for (let k = 1; k <= 2; k++) {
                ctx.beginPath();
                ctx.ellipse(len, 0, th * 0.22 * (k / 3), th * 0.30 * (k / 3), 0, 0, SS.TAU);
                ctx.fill();
            }

            ctx.restore();
        }
    },

    /* Угли: тлеющие точки между брёвнами. Каждый уголь дышит — тление
     * неравномерно, где-то прорвался воздух, где-то зола осела. */
    drawEmbers(s, t) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.embers.length; i++) {
            const e = s.embers[i];
            const pulse = 0.45 + 0.55 * Math.sin(t * e.sp + e.ph);
            const a = e.base * pulse;
            if (a < 0.05) continue;

            /* Два слоя: ореол и ядро. Ядро белое — раскалённый уголь
             * не красный, он жёлто-белый в точке горения. */
            SS.glow(ctx, e.x, e.y, e.rad * 4.5, 'rgba(255,110,30,0.9)', a * 0.30);
            ctx.fillStyle = 'rgba(255,' + Math.round(180 + pulse * 60) + ',' + Math.round(90 + pulse * 100) + ',' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(e.x, e.y, e.rad * (0.8 + pulse * 0.3), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /* Пламя: конвективный столб. Основание узкое, кверху расширяется.
     *
     * Рисуем слоями от холодного к горячему: внешнее тёмно-красное
     * облако, внутри оранжевое, в сердцевине жёлто-белое, у самого
     * основания — синеватое ядро (там больше кислорода).
     *
     * Каждый слой — цепочка кругов, поднимающихся вдоль центральной
     * оси. Смещение по синусоиде с растущей кверху амплитудой даёт
     * завихрения: пламя не стоит, его треплет. */
    drawFlame(s, t) {
        const { ctx, w, h } = s;
        const sc = Math.min(w, h);
        const fh = h * 0.44;              // полная высота пламени
        const baseR = sc * 0.155;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Слои: от внешнего холодного к внутреннему горячему.
         * k — доля высоты, на которую достаёт слой (внутренние короче). */
        const layers = [
            { w: 1.50, k: 1.00, hue: 14, sat: 92, lit: 40, a: 0.085 },
            { w: 1.12, k: 0.84, hue: 24, sat: 95, lit: 52, a: 0.095 },
            { w: 0.78, k: 0.66, hue: 36, sat: 100, lit: 64, a: 0.10 },
            { w: 0.48, k: 0.48, hue: 48, sat: 100, lit: 78, a: 0.095 },
            { w: 0.25, k: 0.31, hue: 55, sat: 95, lit: 91, a: 0.10 }
        ];

        for (let L = 0; L < layers.length; L++) {
            const ly = layers[L];

            /* Число пятен в цепочке: мелкий шаг нужен, чтобы края
             * соседних пятен перекрывались и не читались отдельными
             * дугами (16 пятен давали видимые кольца на тёмном небе). */
            const N = 26;
            for (let i = 0; i < N; i++) {
                const p = i / (N - 1);
                /* Высота вдоль пламени: доля слоя */
                const t01 = Math.pow(p, 0.92);

                /* Ширина: у костра пламя широкое в основании и сужается
                 * к языкам. Обратный конус (узко внизу, широко вверху)
                 * даёт ёлку, а не огонь.
                 *
                 * Модуляция двумя долями: живое пламя распадается на
                 * отдельные языки, а не идёт сплошным яйцом. Каждый
                 * язык колеблется в своей фазе. */
                const narrow = Math.pow(1 - t01 * 0.94, 0.62);
                const tongue = 0.62 + 0.38 * Math.abs(
                    Math.sin(t01 * 5.4 - t * 1.9 + L * 1.3) *
                    Math.sin(t01 * 2.7 + t * 0.7 + L * 2.1)
                );
                const widthHere = baseR * ly.w * narrow * tongue;

                /* Горизонтальное смещение: турбулентность растёт с
                 * высотой — снизу пламя стоит ровно */
                const turb = Math.sin(t * 2.1 + t01 * 6.2 + L * 1.7) * 0.55 +
                    Math.sin(t * 3.7 - t01 * 9.1 + L * 3.3) * 0.30;
                const dx = turb * baseR * 0.60 * t01 * t01;

                /* Вертикальное «дыхание» — пламя то вытягивается,
                 * то приседает целиком */
                const breathe = 1 + Math.sin(t * 0.9 + L * 0.6) * 0.045;

                const y = s.heart.y - h * 0.02 - t01 * ly.k * fh * breathe;
                const x = s.heart.x + dx;

                /* Пятна перекрываются, поэтому альфу делим на корень
                 * из числа пятен — иначе сумма выжигает всё в белое */
                const a = ly.a * (1 - t01 * 0.55);
                const rad = widthHere * (1.02 + t01 * 0.42);
                if (rad < 0.5) continue;

                const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
                /* Профиль близок к гауссову: шесть стопов по кривой
                 * exp(-x²). У двух-трёх стопов край пятна обрывается
                 * ступенью, и в аддитивном режиме ступени соседних
                 * пятен складываются в кольца. */
                g.addColorStop(0.00, SS.hsl(ly.hue, ly.sat, ly.lit, a));
                g.addColorStop(0.22, SS.hsl(ly.hue + 2, ly.sat, ly.lit - 3, a * 0.93));
                g.addColorStop(0.42, SS.hsl(ly.hue + 3, ly.sat, ly.lit - 6, a * 0.74));
                g.addColorStop(0.62, SS.hsl(ly.hue + 5, ly.sat, ly.lit - 9, a * 0.47));
                g.addColorStop(0.82, SS.hsl(ly.hue + 7, ly.sat, ly.lit - 12, a * 0.20));
                g.addColorStop(1.00, SS.hsl(ly.hue + 9, ly.sat, ly.lit - 16, 0));
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(x, y, rad, 0, SS.TAU);
                ctx.fill();
            }
        }

        /* Синее ядро у основания: сюда приходит кислород, здесь самое
         * жаркое горение. Оно маленькое и не спорит с жёлтым пламенем. */
        for (let i = 0; i < 8; i++) {
            const p = i / 7;
            const y = s.heart.y - h * 0.005 - p * fh * 0.13;
            const rad = baseR * 0.34 * (1 - p * 0.5);
            const a = 0.10 * (1 - p * 0.7);
            const g = ctx.createRadialGradient(s.heart.x, y, 0, s.heart.x, y, rad);
            g.addColorStop(0, 'rgba(120,190,255,' + a.toFixed(3) + ')');
            g.addColorStop(1, 'rgba(60,120,255,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(s.heart.x, y, rad, 0, SS.TAU);
            ctx.fill();
        }

        ctx.restore();
    },

    updateSparks(s, t, dt) {
        const { w, h } = s;
        for (let i = 0; i < s.sparks.length; i++) {
            const sp = s.sparks[i];

            /* Восходящий поток ослабевает с высотой — искра замедляется */
            sp.vy += h * 0.05 * dt;

            /* Вихрь: искру сносит вбок тем сильнее, чем выше она поднялась */
            const height01 = Math.max(0, (s.heart.y - sp.y) / (h * 0.6));
            sp.x += (sp.vx + Math.sin(t * sp.swaySp + sp.ph) * sp.swayAmp * height01 * 6) * dt;
            sp.y += sp.vy * dt;

            /* Теплоотдача: искра гаснет тем быстрее, чем она меньше */
            sp.life -= sp.decay * dt;

            /* Погасла или ушла за верх — новый уголь отправил искру */
            if (sp.life <= 0 || sp.y < -h * 0.05) {
                s.sparks[i] = this.newSpark(s, false);
            }
        }
    },

    drawSparks(s, t) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.sparks.length; i++) {
            const sp = s.sparks[i];
            if (sp.life <= 0.02) continue;

            /* Остывающая искра меняет цвет: бело-жёлтая → оранжевая →
             * тёмно-красная. Это и есть «гаснет», а не «исчезает». */
            const heat = sp.life;
            const hue = 18 + heat * 34;
            const lit = 40 + heat * 50;
            const a = Math.min(1, heat * 1.6);

            ctx.fillStyle = SS.hsl(hue, 100, lit, a);
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, sp.size * (0.6 + heat * 0.6), 0, SS.TAU);
            ctx.fill();

            /* У яркой искры есть короткий хвост по направлению движения */
            if (heat > 0.55) {
                ctx.strokeStyle = SS.hsl(hue, 100, lit, a * 0.35);
                ctx.lineWidth = sp.size * 0.9;
                ctx.lineCap = 'round';
                ctx.beginPath();
                ctx.moveTo(sp.x, sp.y);
                ctx.lineTo(sp.x - sp.vx * 0.05, sp.y - sp.vy * 0.05);
                ctx.stroke();
            }
        }
        ctx.restore();
    },

    drawSmoke(s, t, dt) {
        const { ctx, h } = s;
        ctx.save();
        for (let i = 0; i < s.smoke.length; i++) {
            const sm = s.smoke[i];
            sm.x += (sm.vx + Math.sin(t * sm.sp + sm.ph) * 2) * dt;
            sm.y += sm.vy * dt;
            /* Клуб поднимается и расширяется: газ расходится в воздухе.
             * vy отрицательный, поэтому модуль: без него радиус
             * уходил в минус и createRadialGradient падал. */
            sm.rad += Math.abs(sm.vy) * dt * 1.6;

            /* Ушёл высоко — рождается заново у огня */
            if (sm.y < -sm.rad || sm.y < h * 0.10) {
                sm.y = s.heart.y - h * (0.10 + Math.random() * 0.05);
                sm.x = s.heart.x + (Math.random() - 0.5) * s.w * 0.06;
                sm.rad = Math.min(s.w, s.h) * (0.04 + Math.random() * 0.05);
            }

            /* Дым светится снизу: у огня он тёплый, выше — холодный серый.
             *
             * Градиент с ГЛАДКИМ профилем и без ровной середины: резкая
             * граница между стопами давала в кадре муар из концентрических
             * колец на каждой сфере. */
            const warm = Math.max(0, Math.min(1, (s.heart.y - sm.y) / (h * 0.45)));
            const g = ctx.createRadialGradient(sm.x, sm.y, 0, sm.x, sm.y, sm.rad);
            const c0 = warm > 0.45 ? 'rgba(120,72,44,' : 'rgba(74,64,70,';
            const a0 = sm.a * (warm > 0.45 ? 0.55 : 0.85);
            g.addColorStop(0, c0 + (a0 * 0.45).toFixed(3) + ')');
            g.addColorStop(0.35, c0 + (a0 * 0.30).toFixed(3) + ')');
            g.addColorStop(0.7, c0 + (a0 * 0.09).toFixed(3) + ')');
            g.addColorStop(1, c0 + '0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(sm.x, sm.y, sm.rad, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /* Световой ореол. Главное в огне — не сам огонь, а то, как он
     * освещает всё вокруг: землю, воздух, стволы. */
    drawFirelight(s, t) {
        const { ctx, w, h } = s;
        const sc = Math.min(w, h);
        const breath = 0.88 + 0.12 * Math.sin(t * 1.5) + 0.04 * Math.sin(t * 3.9);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Воздух: широкая тёплая дымка вокруг очага.
         * Ореол слабый и очень широкий: яркий близкий круг читался
         * как нимб, а не как свечение воздуха. */
        SS.glow(ctx, s.heart.x, s.heart.y - sc * 0.16, sc * 1.05,
            'rgba(255,120,30,0.95)', 0.075 * breath);
        SS.glow(ctx, s.heart.x, s.heart.y - sc * 0.08, sc * 0.46,
            'rgba(255,158,55,1)', 0.10 * breath);

        /* Отблеск на земле: свет ложится пятном, вытянутым к зрителю —
         * так падает свет от низкого источника */
        const g = ctx.createRadialGradient(
            s.heart.x, s.heart.y, 0,
            s.heart.x, s.heart.y, sc * 0.55
        );
        g.addColorStop(0, 'rgba(255,140,45,' + (0.26 * breath).toFixed(3) + ')');
        g.addColorStop(0.35, 'rgba(220,100,30,' + (0.12 * breath).toFixed(3) + ')');
        g.addColorStop(1, 'rgba(180,70,20,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(s.heart.x, s.heart.y + sc * 0.02,
            sc * 0.55, sc * 0.16, 0, 0, SS.TAU);
        ctx.fill();

        ctx.restore();
    }
});
