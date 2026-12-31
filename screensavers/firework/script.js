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
/* Firework — залпы над ночным городом у воды.
 *
 * Слои (сзади вперёд):
 *   1. небо с градиентом, звёзды, дымка у горизонта
 *   2. подсветка фона от взрывов (аддитивные пятна света)
 *   3. силуэт города с окнами
 *   4. вода: градиент по глубине, блики, отражение залпов полосами с рябью
 *   5. дым от разрывов (медленно всплывает, расширяется)
 *   6. сами частицы залпа и искры ракет — на offscreen-слое половинного
 *      разрешения, поверх кадра и размытым слоем для гало
 *
 * Ракеты взлетают с кромки воды, тянут дрожащий хвост искр и на вершине
 * разрываются одним из пяти типов: пион, хризантема, кольцо, палма, ива.
 */
SS.start({
    title: 'Firework',

    init(s) {
        s.random = SS.rng(4711);
        s.noise = SS.makeNoise(90210);

        s.horizon = Math.round(s.h * 0.735);
        s.scale = SS.clamp(Math.min(s.w, s.h) / 720, 0.55, 2);

        // Все яркие объекты рисуются в половинном разрешении: дешевле и
        // даёт естественное мягкое свечение при растяжении
        s.fx = document.createElement('canvas');
        s.fx.width = Math.max(2, Math.round(s.w * 0.5));
        s.fx.height = Math.max(2, Math.round(s.h * 0.5));
        s.fxCtx = s.fx.getContext('2d');
        s.fxK = s.fx.width / s.w;
        s.fxCtx.setTransform(s.fxK, 0, 0, s.fxK, 0, 0);

        s.particles = [];
        s.rockets = [];
        s.smoke = [];
        s.flashes = [];
        s.flash = 0;
        s.spawnTimer = 0.5;

        this.buildStars(s);
        this.buildCity(s);
        this.buildGlints(s);
        this.buildClouds(s);
        this.buildGrain(s);

        // Сцена стартует «уже идущей»: несколько залпов в воздухе
        for (let i = 0; i < 5; i++) {
            const x = s.w * (0.14 + 0.72 * s.random());
            const y = s.horizon * (0.24 + 0.26 * s.random());
            this.spawnBurst(s, x, y, 0.30 + s.random() * 0.85);
        }
        for (let i = 0; i < 3; i++) {
            const r = this.launchRocket(s, true);
            this.advanceRocket(s, r, 0.35 + s.random() * 0.75);
        }
    },

    /* ---------------------------------------------------------------- */
    /* Предрасчёт статики                                                */
    /* ---------------------------------------------------------------- */

    buildStars(s) {
        s.stars = [];
        const count = Math.round((s.w * s.horizon) / 4200);
        for (let i = 0; i < count; i++) {
            s.stars.push({
                x: s.random() * s.w,
                y: s.random() * s.horizon * 0.82,
                r: 0.3 + s.random() * 1.5,
                phase: s.random() * SS.TAU,
                speed: 0.5 + s.random() * 1.9
            });
        }
    },

    buildCity(s) {
        const rnd = s.random;
        const noise = s.noise;
        s.buildings = [];
        s.windows = [];

        let x = -20;
        while (x < s.w + 40) {
            const bw = (30 + rnd() * 70) * s.scale;
            const tall = noise.fbm(x * 0.0018 + 4.2, 7.7, 3, 2.1, 0.55);
            const bh = (26 + Math.pow(tall, 1.5) * 190 + rnd() * 40) * s.scale;
            const top = s.horizon - bh;
            s.buildings.push({ x: x, w: bw, top: top });

            // Окна: часть горит, часть подмигивает
            const cols = Math.max(1, Math.floor(bw / (10 * s.scale)));
            const rows = Math.max(1, Math.floor(bh / (13 * s.scale)));
            for (let c = 0; c < cols; c++) {
                for (let r = 0; r < rows; r++) {
                    if (rnd() > 0.34) continue;
                    s.windows.push({
                        x: x + (c + 0.32) * (bw / cols),
                        y: top + (r + 0.28) * (bh / rows),
                        w: 2.2 * s.scale,
                        h: 3.4 * s.scale,
                        a: 0.3 + rnd() * 0.6,
                        warm: rnd() > 0.24,
                        phase: rnd() * SS.TAU,
                        speed: 0.4 + rnd() * 2.2
                    });
                }
            }
            x += bw + (2 + rnd() * 6) * s.scale;
        }
    },

    buildGlints(s) {
        const rnd = s.random;
        s.glints = [];
        const n = Math.round(s.w / 5);
        for (let i = 0; i < n; i++) {
            s.glints.push({
                x: rnd() * s.w,
                y: s.horizon + 2 + Math.pow(rnd(), 1.35) * (s.h - s.horizon),
                len: (8 + rnd() * 52) * s.scale,
                phase: rnd() * SS.TAU,
                speed: 0.5 + rnd() * 1.6,
                base: 0.035 + rnd() * 0.11,
                hue: 190 + rnd() * 50
            });
        }

        // Длинные полосы ряби: двигаются волной, дают «тело» воде
        s.ripples = [];
        for (let i = 0; i < 70; i++) {
            s.ripples.push({
                y: s.horizon + 3 + Math.pow(rnd(), 1.2) * (s.h - s.horizon),
                len: (60 + rnd() * 320) * s.scale,
                phase: rnd() * SS.TAU,
                speed: 0.25 + rnd() * 0.8,
                a: 0.02 + rnd() * 0.05
            });
        }
    },

    /** Тучи: текстура считается один раз из fbm, потом ползёт по небу. */
    buildClouds(s) {
        const cw = 512;
        const ch = 256;
        const cv = document.createElement('canvas');
        cv.width = cw;
        cv.height = ch;
        const g = cv.getContext('2d');
        const img = g.createImageData(cw, ch);
        const d = img.data;
        const noise = SS.makeNoise(8801);

        for (let y = 0; y < ch; y++) {
            const ny = y / ch;
            // Края текстуры гаснут, чтобы не было видно прямоугольника
            const edgeY = SS.smoothstep(Math.min(ny, 1 - ny) * 5.5);
            for (let x = 0; x < cw; x++) {
                const nx = x / cw;
                const edgeX = SS.smoothstep(Math.min(nx, 1 - nx) * 6.5);
                const n = noise.fbm(nx * 3.6, ny * 2.6 + 5.5, 5, 2.15, 0.55);
                const n2 = noise.fbm(nx * 9.0 + 2.2, ny * 6.4, 3, 2.3, 0.5);
                let v = (n - 0.45) * 2.6 + (n2 - 0.5) * 0.6;
                v = SS.clamp(v, 0, 1);
                v = Math.pow(v, 1.45) * edgeX * edgeY;
                const idx = (y * cw + x) * 4;
                // Холодный синий с фиолетовым подтоном
                d[idx] = 74 + v * 46 + n2 * 20;
                d[idx + 1] = 92 + v * 36 + n2 * 10;
                d[idx + 2] = 140 + v * 44 + n2 * 34;
                d[idx + 3] = v * 205;
            }
        }
        g.putImageData(img, 0, 0);
        s.cloudTex = cv;
    },

    /** Зерно-дизеринг: снимает полосы на тёмных градиентах и оживляет кадр. */
    buildGrain(s) {
        const size = 256;
        const cv = document.createElement('canvas');
        cv.width = size;
        cv.height = size;
        const g = cv.getContext('2d');
        const img = g.createImageData(size, size);
        const d = img.data;
        const rnd = SS.rng(20260101);
        for (let i = 0; i < d.length; i += 4) {
            // Разные каналы считаются независимо: тонкое цветное зерно.
            // Диапазон симметричен вокруг 128, чтобы overlay не сдвигал яркость.
            d[i] = 128 + (rnd() - 0.5) * 130;
            d[i + 1] = 128 + (rnd() - 0.5) * 130;
            d[i + 2] = 128 + (rnd() - 0.5) * 118;
            d[i + 3] = 255;
        }
        g.putImageData(img, 0, 0);
        s.grain = cv;
    },

    drawGrain(s, t) {
        const { ctx, w, h } = s;
        const g = s.grain;
        const size = g.width;
        // Сдвиг тайла каждый кадр — статичное зерно читается как грязь
        const ox = (Math.sin(t * 91.7) * 0.5 + 0.5) * size;
        const oy = (Math.cos(t * 63.1) * 0.5 + 0.5) * size;
        ctx.save();
        // overlay не поднимает среднюю яркость, но даёт сотни оттенков
        ctx.globalCompositeOperation = 'overlay';
        ctx.globalAlpha = 0.85;
        ctx.translate(-ox, -oy);
        ctx.fillStyle = ctx.createPattern(g, 'repeat');
        ctx.fillRect(0, 0, w + size, h + size);
        ctx.restore();
    },

    /* ---------------------------------------------------------------- */
    /* Ракеты                                                            */
    /* ---------------------------------------------------------------- */

    launchRocket(s, anywhere) {
        const rnd = s.random;
        const startY = s.horizon - 4;
        s.rockets.push({
            x: 0, y: 0, vx: 0, vy: 0
        });
        const r = s.rockets[s.rockets.length - 1];

        // Точка старта ближе к центру города, разлёт — по всему небу
        r.x = s.w * (0.12 + rnd() * 0.76);
        r.y = startY;
        const targetY = s.horizon * (0.36 + rnd() * 0.26);
        const grav = 260 * s.scale;
        r.grav = grav;
        r.vx = (rnd() - 0.5) * 46 * s.scale;
        r.vy = -Math.sqrt(2 * grav * Math.max(30, startY - targetY));

        if (!anywhere) return r;

        // Для предпрогрева поднимаем ракету на случайную высоту
        r.y = startY - (startY - targetY) * (0.2 + rnd() * 0.55);
        return r;
    },

    advanceRocket(s, r, time) {
        const step = 1 / 60;
        for (let t = 0; t < time; t += step) {
            if (!this.stepRocket(s, r, step)) break;
        }
    },

    stepRocket(s, r, dt) {
        r.vy += r.grav * dt;
        r.x += r.vx * dt;
        r.y += r.vy * dt;
        return r.vy < -14;
    },

    /* ---------------------------------------------------------------- */
    /* Взрывы                                                            */
    /* ---------------------------------------------------------------- */

    /** Создаёт залп и прокручивает его вперёд на age секунд. */
    spawnBurst(s, x, y, age) {
        const rnd = s.random;
        const kinds = ['peony', 'chrysanthemum', 'ring', 'palm', 'willow'];
        const kind = kinds[Math.floor(rnd() * kinds.length)];
        // Палитра залпа: янтарь → маджента → ледяной голубой
        const hues = [40, 46, 335, 200, 24, 348];
        const hue = hues[Math.floor(rnd() * hues.length)] + (rnd() - 0.5) * 12;

        const R = (78 + rnd() * 96) * s.scale;   // желаемый радиус разлёта
        const list = s.particles;
        const q = s.quality;

        const push = (dx, dy, speedMul, life, size, extra) => {
            const sp = speedMul;
            list.push({
                x: x,
                y: y,
                vx: dx * sp,
                vy: dy * sp,
                life: life,
                life0: life,
                grav: extra.grav,
                drag: extra.drag,
                hue: hue + (rnd() - 0.5) * extra.spread,
                sat: 96 + rnd() * 4,
                light: 58 + rnd() * 14,
                size: size,
                tail: extra.tail,
                sparkle: extra.sparkle,
                flick: rnd() * SS.TAU,
                col: ''
            });
        };

        if (kind === 'peony' || kind === 'chrysanthemum') {
            const crisp = kind === 'peony';
            const n = Math.round((crisp ? 190 + rnd() * 110 : 230 + rnd() * 140) * q);
            const base = {
                grav: (crisp ? 190 : 150) * s.scale,
                drag: crisp ? 1.95 : 1.25,
                tail: crisp ? 0.020 : 0.036,
                spread: crisp ? 26 : 40,
                sparkle: !crisp
            };
            for (let i = 0; i < n; i++) {
                // Равномерное распределение по сфере
                const u = rnd() * 2 - 1;
                const phi = rnd() * SS.TAU;
                const rxy = Math.sqrt(1 - u * u);
                const v = R * base.drag * (0.86 + rnd() * 0.26);
                push(rxy * Math.cos(phi), u, v, 1.5 + rnd() * (crisp ? 0.5 : 1.1),
                    (crisp ? 1.7 : 1.35) * s.scale, base);
            }
        } else if (kind === 'ring') {
            const n = Math.round((170 + rnd() * 90) * q);
            const rot = (rnd() - 0.5) * 0.5;
            const tilt = 0.16 + rnd() * 0.16;
            const cr = Math.cos(rot);
            const sr = Math.sin(rot);
            const base = {
                grav: 170 * s.scale,
                drag: 1.7,
                tail: 0.026,
                spread: 34,
                sparkle: false
            };
            for (let i = 0; i < n; i++) {
                const a = (i / n) * SS.TAU;
                const ex = Math.cos(a);
                const ey = Math.sin(a) * tilt;
                const v = R * base.drag * 0.72 * (0.94 + rnd() * 0.12);
                // Плоское кольцо поворачиваем в плоскости экрана
                push(ex * cr - ey * sr, ex * sr + ey * cr, v,
                    1.6 + rnd() * 0.6, 1.6 * s.scale, base);
            }
        } else if (kind === 'palm') {
            const arms = 9 + Math.floor(rnd() * 6);
            const base = {
                grav: 235 * s.scale,
                drag: 1.55,
                tail: 0.032,
                spread: 18,
                sparkle: true
            };
            const perArm = Math.round((13 + rnd() * 6) * q);
            for (let a = 0; a < arms; a++) {
                const ang = (a / arms) * SS.TAU + rnd() * 0.18;
                const dx = Math.cos(ang);
                const dy = Math.sin(ang);
                const v = R * base.drag * (0.9 + rnd() * 0.3);
                for (let k = 0; k < perArm; k++) {
                    const j = 0.05 + k * 0.02;
                    push(dx + (rnd() - 0.5) * j * 2, dy + (rnd() - 0.5) * j * 2,
                        v * (0.9 + rnd() * 0.25), 2.1 + rnd() * 0.9,
                        1.5 * s.scale, base);
                }
            }
        } else {
            // Ива: медленные тяжёлые капли, долго висят и стекают вниз
            const n = Math.round((190 + rnd() * 110) * q);
            const base = {
                grav: 330 * s.scale,
                drag: 1.05,
                tail: 0.058,
                spread: 22,
                sparkle: true
            };
            for (let i = 0; i < n; i++) {
                const u = rnd() * 2 - 1;
                const phi = rnd() * SS.TAU;
                const rxy = Math.sqrt(1 - u * u);
                const v = R * base.drag * (0.55 + rnd() * 0.5);
                push(rxy * Math.cos(phi), u * 0.8 + 0.25, v,
                    2.6 + rnd() * 1.1, 1.45 * s.scale, base);
            }
        }

        // Свет и дым от разрыва
        s.flashes.push({ x: x, y: y, life: 1.0, life0: 1.0, hue: hue });
        s.flash = Math.min(1, s.flash + 0.55);
        for (let i = 0; i < 7; i++) {
            s.smoke.push({
                x: x + (rnd() - 0.5) * 40 * s.scale,
                y: y + (rnd() - 0.5) * 40 * s.scale,
                r: (18 + rnd() * 26) * s.scale,
                vr: (16 + rnd() * 26) * s.scale,
                vx: (rnd() - 0.5) * 9 * s.scale,
                vy: -(3 + rnd() * 9) * s.scale,
                life: 4 + rnd() * 4,
                life0: 4 + rnd() * 4
            });
        }

        // Прокрутка вперёд для предпрогрева
        if (age > 0) {
            const step = 1 / 60;
            for (let t = 0; t < age; t += step) {
                for (let i = list.length - 1; i >= 0; i--) {
                    const p = list[i];
                    this.stepParticle(p, step);
                }
                for (let i = s.flashes.length - 1; i >= 0; i--) s.flashes[i].life -= step;
                for (let i = s.smoke.length - 1; i >= 0; i--) {
                    const sm = s.smoke[i];
                    sm.life -= step;
                    sm.r += sm.vr * step;
                    sm.x += sm.vx * step;
                    sm.y += sm.vy * step;
                }
            }
            s.particles = list.filter((p) => p.life > 0);
        }
    },

    stepParticle(p, dt) {
        p.vy += p.grav * dt;
        const f = Math.exp(-p.drag * dt);
        p.vx *= f;
        p.vy *= f;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.life -= dt;
    },

    /* ---------------------------------------------------------------- */
    /* Кадр                                                              */
    /* ---------------------------------------------------------------- */

    frame(s) {
        const { ctx, w, h, t } = s;
        const horizon = s.horizon;
        const breath = 0.5 + 0.5 * Math.sin(t * 0.24);

        this.update(s);

        /* 1. Небо */
        const sky = ctx.createLinearGradient(0, 0, 0, horizon);
        sky.addColorStop(0, '#05060f');
        sky.addColorStop(0.22, '#08101f');
        sky.addColorStop(0.46, '#0b1a2c');
        sky.addColorStop(0.66, '#0f2136');
        sky.addColorStop(0.84, '#152a3e');
        sky.addColorStop(1, '#1c2f45');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, horizon + 1);

        // Цветные пятна в небе — небо не должно быть одним синим полем
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const neb = 0.5 + 0.5 * Math.sin(t * 0.11);
        SS.glow(ctx, w * 0.24, horizon * 0.30, w * 0.42, 'rgba(46,52,120,0.5)', 0.16 + 0.05 * neb);
        SS.glow(ctx, w * 0.78, horizon * 0.52, w * 0.36, 'rgba(30,86,110,0.5)', 0.14 + 0.05 * (1 - neb));
        SS.glow(ctx, w * 0.52, horizon * 0.86, w * 0.55, 'rgba(96,64,120,0.4)', 0.10);
        ctx.restore();

        // Дымка у горизонта — тёплая, от города
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const haze = ctx.createLinearGradient(0, horizon - h * 0.26, 0, horizon);
        haze.addColorStop(0, 'rgba(40,70,110,0)');
        haze.addColorStop(1, 'rgba(72,96,132,' + (0.13 + 0.05 * breath).toFixed(3) + ')');
        ctx.fillStyle = haze;
        ctx.fillRect(0, horizon - h * 0.26, w, h * 0.26);
        ctx.restore();

        /* Звёзды */
        ctx.save();
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const tw = 0.42 + 0.58 * (0.5 + 0.5 * Math.sin(t * st.speed + st.phase));
            ctx.fillStyle = 'rgba(215,230,255,' + (tw * 0.8).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* Тучи — два слоя с разной скоростью, для параллакса */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const span = s.w * 1.9;
        const drift = (t * 7 * s.scale) % span;
        ctx.globalAlpha = 0.5;
        ctx.drawImage(s.cloudTex, -drift, horizon * 0.10, span, horizon * 0.62);
        ctx.drawImage(s.cloudTex, span - drift, horizon * 0.10, span, horizon * 0.62);
        ctx.globalAlpha = 0.34;
        const drift2 = (t * 12 * s.scale) % span;
        ctx.drawImage(s.cloudTex, -drift2, horizon * 0.34, span, horizon * 0.5);
        ctx.drawImage(s.cloudTex, span - drift2, horizon * 0.34, span, horizon * 0.5);
        ctx.globalAlpha = 1;
        ctx.restore();

        /* 2. Свет взрывов на фоне — до города, чтобы силуэт читался */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.flashes.length; i++) {
            const f = s.flashes[i];
            const a = f.life / f.life0;
            if (a <= 0) continue;
            SS.glow(ctx, f.x, f.y, h * (0.35 + 0.25 * a),
                SS.hsl(f.hue, 90, 62, 0.55), 0.30 * a * a);
            SS.glow(ctx, f.x, f.y + h * 0.12, h * 0.42,
                'rgba(120,160,255,0.4)', 0.06 * a);
        }
        ctx.restore();

        /* 3. Город */
        this.drawCity(s, breath);

        /* 4. Вода */
        this.drawWater(s, t, breath);

        /* 5. Дым */
        this.drawSmoke(s);

        /* 6. Частицы на offscreen-слое */
        this.renderFx(s, t);

        /* 7. Отражение залпов в воде */
        this.drawReflection(s, t);

        /* 8. Сами частицы и их гало */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        // Мягкое широкое гало
        ctx.filter = 'blur(' + Math.round(16 * s.quality) + 'px)';
        ctx.globalAlpha = 0.50;
        ctx.drawImage(s.fx, 0, 0, s.fx.width, s.fx.height, 0, 0, w, h);

        // Умеренное свечение
        ctx.filter = 'blur(' + Math.round(5 * s.quality) + 'px)';
        ctx.globalAlpha = 0.75;
        ctx.drawImage(s.fx, 0, 0, s.fx.width, s.fx.height, 0, 0, w, h);

        // Чёткие точки поверх
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.drawImage(s.fx, 0, 0, s.fx.width, s.fx.height, 0, 0, w, h);
        ctx.restore();

        /* 9. Общая вспышка */
        if (s.flash > 0.01) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.fillStyle = 'rgba(150,170,220,' + (s.flash * 0.10).toFixed(3) + ')';
            ctx.fillRect(0, 0, w, h);
            ctx.restore();
        }

        /* 10. Смахивающая полоса дымки для «дыхания» */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const bandY = horizon - h * 0.20 + Math.sin(t * 0.18) * h * 0.03;
        const band = ctx.createLinearGradient(0, bandY - h * 0.09, 0, bandY + h * 0.09);
        band.addColorStop(0, 'rgba(90,120,200,0)');
        band.addColorStop(0.5, 'rgba(90,120,200,0.035)');
        band.addColorStop(1, 'rgba(90,120,200,0)');
        ctx.fillStyle = band;
        ctx.fillRect(0, bandY - h * 0.09, w, h * 0.18);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.88);
        this.drawGrain(s, t);
    },

    update(s) {
        const { dt } = s;

        // Новые ракеты: залпы идут потоком
        s.spawnTimer -= dt;
        if (s.spawnTimer <= 0) {
            s.spawnTimer = 1.0 + s.random() * 1.1;
            const n = s.random() > 0.72 ? 2 : 1;
            for (let i = 0; i < n; i++) this.launchRocket(s, false);
        }

        // Ракеты
        for (let i = s.rockets.length - 1; i >= 0; i--) {
            const r = s.rockets[i];
            if (!this.stepRocket(s, r, dt)) {
                this.spawnBurst(s, r.x, r.y, 0);
                s.rockets.splice(i, 1);
                continue;
            }
            // Дрожащий хвост искр
            const emit = s.random() > 0.35 ? 2 : 1;
            for (let k = 0; k < emit; k++) {
                const life = 0.22 + s.random() * 0.4;
                s.particles.push({
                    x: r.x + (s.random() - 0.5) * 4,
                    y: r.y + 2 + s.random() * 3,
                    vx: (s.random() - 0.5) * 46 * s.scale,
                    vy: 22 + s.random() * 40 * s.scale,
                    life: life,
                    life0: life,
                    grav: 130 * s.scale,
                    drag: 0.6,
                    hue: 30 + s.random() * 20,
                    sat: 96,
                    light: 66,
                    size: 1.1 * s.scale,
                    tail: 0.012,
                    sparkle: false,
                    flick: 0,
                    col: ''
                });
            }
        }

        // Частицы
        const list = s.particles;
        for (let i = list.length - 1; i >= 0; i--) {
            const p = list[i];
            this.stepParticle(p, dt);
            if (p.life <= 0) list.splice(i, 1);
        }

        // Дым
        for (let i = s.smoke.length - 1; i >= 0; i--) {
            const sm = s.smoke[i];
            sm.life -= dt;
            if (sm.life <= 0) { s.smoke.splice(i, 1); continue; }
            sm.r += sm.vr * dt;
            sm.x += sm.vx * dt;
            sm.y += sm.vy * dt;
            sm.vx += Math.sin(s.t * 0.5 + i) * 1.2 * dt;
        }

        // Вспышки
        for (let i = s.flashes.length - 1; i >= 0; i--) {
            s.flashes[i].life -= dt * 1.5;
            if (s.flashes[i].life <= 0) s.flashes.splice(i, 1);
        }
        s.flash *= Math.exp(-dt * 4.5);
    },

    drawCity(s, breath) {
        const { ctx, w } = s;

        for (let i = 0; i < s.buildings.length; i++) {
            const b = s.buildings[i];
            const g = ctx.createLinearGradient(0, b.top, 0, s.horizon);
            g.addColorStop(0, '#0a1420');
            g.addColorStop(1, '#03080e');
            ctx.fillStyle = g;
            ctx.fillRect(b.x, b.top, b.w, s.horizon - b.top + 1);
        }

        // Кромка города чуть светлее — подсвечена снизу
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.buildings.length; i++) {
            const b = s.buildings[i];
            ctx.fillStyle = 'rgba(90,120,170,' + (0.05 + 0.03 * breath).toFixed(3) + ')';
            ctx.fillRect(b.x, b.top, b.w, 1.2);
        }
        ctx.restore();

        // Окна
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.windows.length; i++) {
            const win = s.windows[i];
            const tw = 0.65 + 0.35 * Math.sin(s.t * win.speed + win.phase);
            ctx.fillStyle = win.warm
                ? 'rgba(255,205,130,' + (win.a * tw * 0.85).toFixed(3) + ')'
                : 'rgba(180,220,255,' + (win.a * tw * 0.55).toFixed(3) + ')';
            ctx.fillRect(win.x, win.y, win.w, win.h);
        }
        ctx.restore();
    },

    drawWater(s, t, breath) {
        const { ctx, w, h, horizon } = s;
        const waterH = h - horizon;

        const water = ctx.createLinearGradient(0, horizon, 0, h);
        water.addColorStop(0, '#123049');
        water.addColorStop(0.10, '#0c2136');
        water.addColorStop(0.34, '#061626');
        water.addColorStop(0.70, '#030c15');
        water.addColorStop(1, '#01060c');
        ctx.fillStyle = water;
        ctx.fillRect(0, horizon, w, waterH + 1);

        // Дорожка света от города у самой кромки
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const glowLine = ctx.createLinearGradient(0, horizon, 0, horizon + waterH * 0.30);
        glowLine.addColorStop(0, 'rgba(255,190,120,' + (0.22 + 0.05 * breath).toFixed(3) + ')');
        glowLine.addColorStop(0.25, 'rgba(190,150,110,' + (0.08 + 0.02 * breath).toFixed(3) + ')');
        glowLine.addColorStop(1, 'rgba(120,90,60,0)');
        ctx.fillStyle = glowLine;
        ctx.fillRect(0, horizon, w, waterH * 0.30);

        // Медленные цветовые пятна на воде: синева слева, фиолет справа,
        // они же дают плавные переходы оттенка вместо ровной заливки
        const ph = t * 0.13;
        SS.glow(ctx, w * (0.30 + 0.06 * Math.sin(ph)), horizon + waterH * 0.55,
            w * 0.55, 'rgba(60,110,190,0.55)', 0.10 + 0.03 * breath);
        SS.glow(ctx, w * (0.72 + 0.06 * Math.sin(ph + 2.1)), horizon + waterH * 0.72,
            w * 0.45, 'rgba(96,68,160,0.55)', 0.08 + 0.03 * (1 - breath));
        SS.glow(ctx, w * 0.5, horizon + waterH * 0.98,
            w * 0.6, 'rgba(30,90,120,0.5)', 0.10);

        // Блики-штрихи
        for (let i = 0; i < s.glints.length; i++) {
            const g = s.glints[i];
            const a = g.base * (0.4 + 0.6 * (0.5 + 0.5 * Math.sin(t * g.speed + g.phase)));
            const depth = (g.y - horizon) / waterH;
            ctx.fillStyle = 'hsla(' + g.hue.toFixed(0) + ',70%,72%,' + a.toFixed(3) + ')';
            ctx.fillRect(g.x, g.y, g.len * (0.5 + depth * 0.9), 1);
        }

        // Полосы ряби
        for (let i = 0; i < s.ripples.length; i++) {
            const rp = s.ripples[i];
            const depth = (rp.y - horizon) / waterH;
            const a = rp.a * (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * rp.speed + rp.phase)));
            const x = (Math.sin(t * rp.speed * 0.4 + rp.phase) * 0.5 + 0.5) * (w - rp.len);
            const grad = ctx.createLinearGradient(x, 0, x + rp.len, 0);
            grad.addColorStop(0, 'rgba(150,195,240,0)');
            grad.addColorStop(0.4, 'rgba(150,195,240,' + a.toFixed(3) + ')');
            grad.addColorStop(0.6, 'rgba(150,195,240,' + a.toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(150,195,240,0)');
            ctx.fillStyle = grad;
            ctx.fillRect(x, rp.y, rp.len, 1 + depth * 2.2);
        }

        // Отражения окон города: короткие дрожащие штрихи под городом
        for (let i = 0; i < s.windows.length; i += 14) {
            const win = s.windows[i];
            const depth = 0.02 + ((i * 37) % 100) / 100 * 0.10;
            const y = horizon + depth * waterH;
            const wob = Math.sin(t * 1.1 + i * 0.7) * 3 * s.scale;
            const a = 0.055 * (0.4 + 0.6 * (0.5 + 0.5 * Math.sin(t * win.speed * 0.6 + win.phase)));
            ctx.fillStyle = win.warm
                ? 'rgba(255,195,125,' + a.toFixed(3) + ')'
                : 'rgba(170,210,255,' + (a * 0.7).toFixed(3) + ')';
            ctx.fillRect(win.x + wob, y, win.w * 0.9, 2 + depth * waterH * 0.35);
        }
        ctx.restore();

        // Кромка воды
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const edge = ctx.createLinearGradient(0, horizon - 2, 0, horizon + 3);
        edge.addColorStop(0, 'rgba(120,170,230,0)');
        edge.addColorStop(0.5, 'rgba(170,205,245,' + (0.22 + 0.06 * breath).toFixed(3) + ')');
        edge.addColorStop(1, 'rgba(120,170,230,0)');
        ctx.fillStyle = edge;
        ctx.fillRect(0, horizon - 2, w, 5);
        ctx.restore();
    },

    drawSmoke(s) {
        const { ctx } = s;
        ctx.save();
        for (let i = 0; i < s.smoke.length; i++) {
            const sm = s.smoke[i];
            const a = Math.sin((sm.life / sm.life0) * Math.PI) * 0.13;
            if (a < 0.005) continue;
            const g = ctx.createRadialGradient(sm.x, sm.y, 0, sm.x, sm.y, sm.r);
            g.addColorStop(0, 'rgba(38,46,66,' + a.toFixed(3) + ')');
            g.addColorStop(0.6, 'rgba(26,32,48,' + (a * 0.5).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(18,22,34,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(sm.x, sm.y, sm.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    renderFx(s, t) {
        const fx = s.fxCtx;
        const horizon = s.horizon;
        fx.clearRect(0, 0, s.w, s.h);
        fx.globalCompositeOperation = 'lighter';

        const list = s.particles;
        for (let i = 0; i < list.length; i++) {
            const p = list[i];
            if (p.y > horizon + 2) continue;
            const rel = p.life / p.life0;
            let a = Math.pow(rel, 0.85);
            if (p.sparkle) {
                // Мерцание «звёздочек» — ближе к концу жизни частица мигает
                a *= 0.55 + 0.45 * Math.sin(t * 22 + p.flick);
            }
            if (a < 0.012) continue;

            fx.globalAlpha = a > 1 ? 1 : a;
            fx.strokeStyle = p.col ||
                (p.col = 'hsl(' + p.hue.toFixed(0) + ',' + p.sat.toFixed(0) + '%,' + p.light.toFixed(0) + '%)');
            fx.lineWidth = p.size * (0.55 + 0.7 * rel);
            fx.lineCap = 'round';
            fx.beginPath();
            fx.moveTo(p.x - p.vx * p.tail, p.y - p.vy * p.tail);
            fx.lineTo(p.x, p.y);
            fx.stroke();

            // Голова — короткий яркий штрих поверх
            if (p.size > 1.4) {
                fx.globalAlpha = Math.min(1, a * 1.3);
                fx.strokeStyle = '#fff8e8';
                fx.lineWidth = p.size * 0.55;
                fx.beginPath();
                fx.moveTo(p.x - p.vx * p.tail * 0.35, p.y - p.vy * p.tail * 0.35);
                fx.lineTo(p.x, p.y);
                fx.stroke();
            }
        }

        // Ракеты: яркая точка с хвостом
        for (let i = 0; i < s.rockets.length; i++) {
            const r = s.rockets[i];
            fx.globalAlpha = 1;
            fx.strokeStyle = 'rgba(255,214,150,0.95)';
            fx.lineWidth = 2.2 * s.scale;
            fx.lineCap = 'round';
            fx.beginPath();
            fx.moveTo(r.x - r.vx * 0.03, r.y - r.vy * 0.03);
            fx.lineTo(r.x, r.y);
            fx.stroke();
            fx.fillStyle = '#fffdf2';
            fx.beginPath();
            fx.arc(r.x, r.y, 1.9 * s.scale, 0, SS.TAU);
            fx.fill();
        }

        fx.globalAlpha = 1;
        fx.globalCompositeOperation = 'source-over';
    },

    drawReflection(s, t) {
        const { ctx, w, h, horizon } = s;
        const waterH = h - horizon;
        const fxHorizon = horizon * s.fxK;
        const strips = 44;
        // Берём полосу неба над горизонтом и растягиваем её на воду:
        // отражение должно занимать всю воду, а не только верхнюю треть
        const srcSpan = fxHorizon * 0.80;
        const srcStep = srcSpan / strips;
        const dstSpan = waterH * 0.94;
        const dstStep = dstSpan / strips;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(1.6 * s.quality) + 'px)';

        for (let i = 0; i < strips; i++) {
            const p = i / strips;
            const srcBottom = fxHorizon - srcStep * i;
            const srcTop = srcBottom - srcStep;
            if (srcBottom <= 0) break;
            const dstY = horizon + p * dstSpan;
            const sway = Math.sin(t * 1.6 + p * 8.5) * (1 + p * 9) * s.scale;
            const alpha = 1.05 * Math.pow(1 - p, 0.85);
            if (alpha < 0.01) continue;
            ctx.globalAlpha = alpha > 1 ? 1 : alpha;
            ctx.drawImage(
                s.fx,
                0, Math.max(0, srcTop), s.fx.width, Math.max(1, srcBottom - Math.max(0, srcTop)),
                sway, dstY, w, dstStep + 1.2
            );
        }

        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        // Крупные вспышки дают на воде размытое пятно цвета залпа
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.flashes.length; i++) {
            const f = s.flashes[i];
            const a = SS.clamp(f.life / f.life0, 0, 1);
            if (a <= 0.05) continue;
            const py = horizon + (horizon - f.y) * 0.16;
            ctx.save();
            ctx.translate(f.x, py);
            ctx.scale(1.0, 0.35);
            SS.glow(ctx, 0, 0, w * 0.10, SS.hsl(f.hue, 92, 62, 0.5), 0.30 * a * a);
            ctx.restore();
        }
        ctx.restore();
    }
});
