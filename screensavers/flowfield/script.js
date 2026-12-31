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
/* Flowfield — частицы, летящие по полю потока.
 *
 * Идея прежней версии сохранена: на экране задано векторное поле, и
 * каждая частица просто идёт по его стрелке. Поле строится из шума —
 * это принципиально: сумма синусов даёт сетку узоров с равномерной
 * плотностью, а фрактальный шум даёт настоящие «течения» с завихрениями
 * и редкими вихрами, как в жидкости.
 *
 * Что добавлено ради сцены:
 *  - глубина. У каждой частицы есть z: дальние тусклее, тоньше и
 *    медленнее. Слой на экране перестаёт быть плоским.
 *  - подсветка потока. Частицы окрашены по локальной «температуре»
 *    поля: холодный синий в медленных зонах, бирюза и золото в
 *    быстрых. Так видно, где поток разгоняется.
 *  - шлейф. Частица оставляет след из последних позиций, а не
 *    телепортируется.
 *  - фон. Глубина воды с мягким светом сверху и мутью на дне, а не
 *    градиент ради градиента.
 *
 * Всё поле считается на невысокой сетке (32×18 узлов) и потом
 * билинейно интерполируется: пересчитывать шум на каждую частицу
 * каждый кадр слишком дорого.
 */
SS.start({
    title: 'Flowfield',

    init(s) {
        s.random = SS.rng(3141);
        s.noise = SS.makeNoise(2718);
        s._w = 0;
        s._h = 0;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.parts.length) return;
        s._w = w;
        s._h = h;

        /* Сетка поля: 40×24 узлов достаточно, чтобы течение читалось,
         * и дёшево, чтобы пересчитывать каждый кадр. */
        s.gx = 40;
        s.gy = 24;
        s.field = new Float32Array(s.gx * s.gy * 2);

        /* Частицы. Плотность по площади; на 1280×720 — около 700. */
        const count = Math.round(SS.clamp((w * h) / 780, 620, 1100));
        s.parts = [];
        const r = s.random;
        for (let i = 0; i < count; i++) {
            s.parts.push(this.newPart(s, true));
        }

        /* Медленное фоновое течение: длинные бледные штрихи, которые
         * заполняют пустые зоны и дают кадру второй план. Они не
         * подчиняются полю — идут почти горизонтально, поэтому
         * пустоты не выглядят случайными провалами. */
        s.bgLines = [];
        for (let i = 0; i < 150; i++) {
            s.bgLines.push({
                x: r() * w,
                y: r() * h,
                len: Math.min(w, h) * (0.03 + r() * 0.10),
                sp: 0.15 + r() * 0.5,
                a: 0.02 + r() * 0.06,
                tilt: (r() - 0.5) * 0.55,
                z: r()
            });
        }

        /* Муть: нечёткие пятна в толще воды — фон с глубиной */
        s.motes = [];
        for (let i = 0; i < 26; i++) {
            s.motes.push({
                x: r() * w,
                y: r() * h,
                r: Math.min(w, h) * (0.06 + r() * 0.16),
                a: 0.02 + r() * 0.035,
                ph: r() * SS.TAU,
                sp: 0.05 + r() * 0.12
            });
        }
    },

    newPart(s, initial) {
        const { w, h } = s;
        const r = s.random;
        /* z: 0 — у самой камеры, 1 — далеко в толще */
        const z = Math.pow(r(), 0.7);
        return {
            x: initial ? r() * w : r() * w,
            y: initial ? r() * h : r() * h,
            z: z,
            /* Скорость: ближние быстрее, дальние медленнее */
            speed: (0.55 + r() * 0.85) * (1.25 - z * 0.85),
            life: 0.35 + r() * 0.65,
            maxLife: 1,
            /* История позиций для шлейфа: 5 точек достаточно */
            trail: [],
            hueShift: (r() - 0.5) * 0.5
        };
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        this.drawWater(s, t);
        this.buildField(s, t);
        this.updateParts(s, dt);
        this.drawParts(s, t);
        this.drawSurface(s, t);
        SS.vignette(ctx, w, h, 0.80);
    },

    /* ---------------------------------------------------------------- */
    /* Фон: толща воды                                                   */
    /* ---------------------------------------------------------------- */

    drawWater(s, t) {
        const { ctx, w, h } = s;

        /* Сверху свет пробивается сквозь воду, снизу — глубина.
         * Тёмно-синий в зелень, без чёрного: чёрный убивает объём. */
        const water = ctx.createLinearGradient(0, 0, w * 0.3, h);
        water.addColorStop(0, 'hsl(203, 52%, 8%)');
        water.addColorStop(0.38, 'hsl(207, 50%, 6%)');
        water.addColorStop(0.72, 'hsl(212, 48%, 4%)');
        water.addColorStop(1, 'hsl(220, 52%, 3%)');
        ctx.fillStyle = water;
        ctx.fillRect(0, 0, w, h);

        /* Столб света сверху: в воде свет всегда идёт конусом вниз */
        const shaftX = w * (0.30 + 0.04 * Math.sin(t * 0.11));
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, shaftX, -h * 0.05, Math.max(w, h) * 0.62, 'rgba(90,180,210,0.9)', 0.055);
        SS.glow(ctx, w * 0.82, -h * 0.1, Math.max(w, h) * 0.42, 'rgba(70,150,190,0.9)', 0.035);

        /* Ядро вихря: там поток закручивается, и вода светится
         * изнутри. Это композиционный центр сцены — он держит взгляд
         * и не даёт кадру распасться на разрозненные штрихи. */
        const vx = w * 0.47;
        const vy = h * 0.47;
        const breath = 0.9 + 0.1 * Math.sin(t * 0.55);
        SS.glow(ctx, vx, vy, Math.min(w, h) * 0.52 * breath, 'rgba(30,150,175,0.95)', 0.105);
        SS.glow(ctx, vx, vy, Math.min(w, h) * 0.22 * breath, 'rgba(80,225,235,0.95)', 0.095);
        SS.glow(ctx, vx, vy, Math.min(w, h) * 0.07 * breath, 'rgba(180,255,255,0.95)', 0.14);
        ctx.restore();

        /* Муть: мягкие пятна, медленно дышат */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.motes.length; i++) {
            const m = s.motes[i];
            const a = m.a * (0.5 + 0.5 * Math.sin(t * m.sp * 3 + m.ph));
            const g = ctx.createRadialGradient(m.x, m.y, 0, m.x, m.y, m.r);
            g.addColorStop(0, 'rgba(80,160,190,' + a.toFixed(3) + ')');
            g.addColorStop(1, 'rgba(80,160,190,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(m.x, m.y, m.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /* ---------------------------------------------------------------- */
    /* Поле потока                                                       */
    /* ---------------------------------------------------------------- */

    buildField(s, t) {
        const n = s.noise;
        const f = s.field;
        const gx = s.gx;
        const gy = s.gy;
        const drift = t * 0.030;

        for (let j = 0; j < gy; j++) {
            for (let i = 0; i < gx; i++) {
                const idx = (j * gx + i) * 2;

                /* Узлы сетки в нормализованных координатах 0..1.
                 * Шум берём с крупным шагом: мелкий превращает поток
                 * в частокол горизонтальных штрихов. */
                const nx = i / (gx - 1);
                const ny = j / (gy - 1);

                /* Два поля шума с разной частотой. Разность их
                 * градиентов даёт бездивергентное поле — линии
                 * не собираются в точки, а плавно текут. */
                const a = n.fbm(nx * 2.2 + drift, ny * 2.2 - drift * 0.6, 3);
                const b = n.fbm(nx * 4.4 + 7.3 - drift * 0.8, ny * 4.4 + 2.1 + drift * 0.5, 2);

                let ang = (a - 0.5) * 3.4 + (b - 0.5) * 1.5;

                /* Большой медленный вихрь: без него поле остаётся
                 * однородным и не даёт композиции. */
                const dx = nx - 0.5;
                const dy = ny - 0.45;
                const rr = Math.sqrt(dx * dx + dy * dy) + 0.001;
                const swirl = Math.atan2(dy, dx) + Math.PI * 0.5;
                const swirlAmt = SS.clamp(0.55 - rr * 0.75, 0, 0.55);
                ang = ang * (1 - swirlAmt) + swirl * swirlAmt + (0.5 - rr) * 0.9;

                /* Сила потока: у краёв слабее, в вихре сильнее */
                const mag = 0.62 + SS.clamp(1 - rr * 1.5, 0, 1) * 0.75 + b * 0.35;

                f[idx] = Math.cos(ang) * mag;
                f[idx + 1] = Math.sin(ang) * mag * 1.15;
            }
        }
    },

    /** Вектор поля в точке экрана — билинейная интерполяция по сетке. */
    sampleField(s, x, y, out) {
        const { w, h } = s;
        const gx = s.gx;
        const gy = s.gy;
        const fx = SS.clamp(x / w, 0, 0.9999) * (gx - 1);
        const fy = SS.clamp(y / h, 0, 0.9999) * (gy - 1);
        const i0 = fx | 0;
        const j0 = fy | 0;
        const i1 = Math.min(gx - 1, i0 + 1);
        const j1 = Math.min(gy - 1, j0 + 1);
        const ax = fx - i0;
        const ay = fy - j0;
        const f = s.field;

        const a = (j0 * gx + i0) * 2;
        const b = (j0 * gx + i1) * 2;
        const c = (j1 * gx + i0) * 2;
        const d = (j1 * gx + i1) * 2;

        const top_x = f[a] + (f[b] - f[a]) * ax;
        const top_y = f[a + 1] + (f[b + 1] - f[a + 1]) * ax;
        const bot_x = f[c] + (f[d] - f[c]) * ax;
        const bot_y = f[c + 1] + (f[d + 1] - f[c + 1]) * ax;

        out.x = top_x + (bot_x - top_x) * ay;
        out.y = top_y + (bot_y - top_y) * ay;
    },
    updateParts(s, dt) {
        const { w, h } = s;
        const tmp = { x: 0, y: 0 };
        /* Скорость потока: на 720p около 300 px/с у ближних частиц.
         * Если меньше — шлейф короче пары пикселей и течение не видно. */
        const base = Math.min(w, h) * 0.62;

        for (let i = 0; i < s.parts.length; i++) {
            const p = s.parts[i];
            this.sampleField(s, p.x, p.y, tmp);

            /* Шлейф: сдвигаем историю, кладём текущую точку.
             * 12 точек при скорости 300 px/с дают след ~30 px. */
            p.trail.push(p.x, p.y);
            if (p.trail.length > 24) p.trail.splice(0, 2);

            const v = base * p.speed * (1.2 - p.z * 0.75);
            p.x += tmp.x * v * dt;
            p.y += tmp.y * v * dt;

            /* Вихрь жизни: частица то появляется, то растворяется.
             * Без этого поле выглядит статичной картинкой из линий. */
            p.life -= dt * 0.16;
            if (p.life <= 0) {
                /* Частица родится там, где поток сильный — у вихря и
                 * в быстринах. Равномерный по экрану респавн быстро
                 * заполняет пустые зоны и убивает композицию. */
                const ang = s.random() * SS.TAU;
                const rad = 0.15 + Math.pow(s.random(), 0.6) * 0.55;
                const np = this.newPart(s, false);
                np.x = (0.5 + Math.cos(ang) * rad * 1.5) * w;
                np.y = (0.46 + Math.sin(ang) * rad) * h;
                np.life = 0.001;
                s.parts[i] = np;
                continue;
            }

            /* Мягкий заворот у краёв: частица не упирается в стенку,
             * а уходит вдоль неё и возвращается в поток. Шлейф при
             * перевороте стираем — иначе линия соединяет две
             * противоположные стороны кадра и режет композицию. */
            if (p.x < -20) { p.x = w + 20; p.trail.length = 0; }
            else if (p.x > w + 20) { p.x = -20; p.trail.length = 0; }
            if (p.y < -20) { p.y = h + 20; p.trail.length = 0; }
            else if (p.y > h + 20) { p.y = -20; p.trail.length = 0; }

            /* Локальная сила потока — ею потом красится шлейф */
            p.heat = Math.sqrt(tmp.x * tmp.x + tmp.y * tmp.y);
        }
    },

    drawParts(s, t) {
        const { ctx, w, h } = s;
        const unit = Math.min(w, h);

        this.drawBackflow(s, t);

        ctx.save();
        ctx.lineCap = 'round';
        ctx.globalCompositeOperation = 'lighter';

        /* Три группы по глубине: чтобы не менять стиль на каждую
         * частицу, рисуем слоями. Дальние — первыми. */
        for (let layer = 0; layer < 3; layer++) {
            const lo = layer / 3;
            const hi = (layer + 1) / 3;

            for (let i = 0; i < s.parts.length; i++) {
                const p = s.parts[i];
                if (p.z < lo || p.z >= hi) continue;

                const tr = p.trail;
                if (tr.length < 4) continue;

                /* Прозрачность: рождается плавно, умирает плавно */
                const born = Math.min(1, (1 - p.life) * 6);
                const dying = Math.min(1, p.life * 3.2);
                let alpha = (0.16 + (1 - p.z) * 0.62) * born * dying * (0.55 + SS.clamp(p.heat - 0.7, 0, 1) * 0.85);
                if (alpha < 0.006) continue;

                /* Локальная сила потока задаёт цвет: в медленных зонах
                 * глубокая синева, в быстринах — бирюза и мята.
                 * Палитра узкая, чтобы кадр не стал радугой. */
                const heat = p.heat || 1;
                const warm = SS.clamp((heat - 0.55) * 0.9 + (1 - p.z) * 0.2, 0, 1);
                const hue = 214 - warm * 52 + p.hueShift * 10;
                const l = 38 + warm * 30;
                const sat = 66 + (1 - p.z) * 26;

                const width = Math.max(0.4, (1 - p.z) * 1.9 + 0.35);

                /* Шлейф рисуется одним путём: 6 сегментов */
                ctx.beginPath();
                ctx.moveTo(tr[0], tr[1]);
                for (let k = 2; k < tr.length; k += 2) {
                    ctx.lineTo(tr[k], tr[k + 1]);
                }
                ctx.lineTo(p.x, p.y);

                ctx.strokeStyle = SS.hsl(hue, sat, l, alpha);
                ctx.lineWidth = width;
                ctx.stroke();

                /* Голова частицы: яркая точка. Только у ближних —
                 * иначе экран превращается в звёздное небо. */
                if (p.z < 0.35) {
                    ctx.fillStyle = SS.hsl(hue + 26, 88, 78, alpha * 0.85);
                    ctx.beginPath();
                    ctx.arc(p.x, p.y, width * 0.75, 0, SS.TAU);
                    ctx.fill();
                }
            }
        }
        ctx.restore();
    },

    /* Фоновое течение: дальний план, бледные медленные штрихи.
     * Они держат плотность кадра там, где быстрый поток оставляет
     * провалы — и дают ощущение толщи воды за главным вихрем. */
    drawBackflow(s, t) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.bgLines.length; i++) {
            const b = s.bgLines[i];
            /* Плывут по кругу вокруг центра — как общая циркуляция */
            const cx = w * 0.5;
            const cy = h * 0.48;
            const dx = b.x - cx;
            const dy = b.y - cy;
            const ang = Math.atan2(dy, dx) + b.sp * 0.09 * s.dt;
            const rad = Math.sqrt(dx * dx + dy * dy);
            b.x = cx + Math.cos(ang) * rad;
            b.y = cy + Math.sin(ang) * rad;

            if (b.x < -60) b.x = w + 60;
            if (b.x > w + 60) b.x = -60;
            if (b.y < -60) b.y = h + 60;
            if (b.y > h + 60) b.y = -60;

            const a = b.a * (0.5 + 0.5 * Math.sin(t * 0.3 + i));
            const ex = b.x + Math.cos(Math.PI * 0.5 + b.tilt) * b.len;
            const ey = b.y + Math.sin(Math.PI * 0.5 + b.tilt) * b.len;

            ctx.strokeStyle = SS.hsl(190 - b.z * 16, 60, 34 + b.z * 10, a);
            ctx.lineWidth = 0.6 + b.z * 1.1;
            ctx.beginPath();
            ctx.moveTo(b.x, b.y);
            ctx.lineTo(ex, ey);
            ctx.stroke();
        }
        ctx.restore();
    },

    /* Верхний слой: свет, преломлённый на поверхности воды.
     * Не линии — линии читаются как сканлайны. Мягкие полосы света
     * с неровным краем, как каустика на потолке бассейна. */
    drawSurface(s, t) {
        const { ctx, w, h } = s;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 5; i++) {
            const y0 = h * (0.04 + i * 0.055);
            const amp = h * (0.012 + i * 0.004);
            const a = (0.05 - i * 0.008);
            ctx.beginPath();
            const steps = 24;
            for (let k = 0; k <= steps; k++) {
                const x = (k / steps) * w;
                const yy = y0 + Math.sin(x * 0.0042 + t * 0.35 + i * 1.4) * amp
                    + Math.sin(x * 0.011 - t * 0.22 + i) * amp * 0.45;
                if (k === 0) ctx.moveTo(x, yy);
                else ctx.lineTo(x, yy);
            }
            ctx.lineTo(w, y0 + h * 0.05);
            ctx.lineTo(0, y0 + h * 0.05);
            ctx.closePath();
            const g = ctx.createLinearGradient(0, y0 - h * 0.02, 0, y0 + h * 0.05);
            g.addColorStop(0, 'rgba(120,205,225,0)');
            g.addColorStop(0.5, 'rgba(120,205,225,' + a.toFixed(3) + ')');
            g.addColorStop(1, 'rgba(120,205,225,0)');
            ctx.fillStyle = g;
            ctx.fill();
        }
        ctx.restore();

        /* Тёмная кромка сверху: под водой верх кадра всегда темнее,
         * так сцена получает «потолок». */
        const top = ctx.createLinearGradient(0, 0, 0, h * 0.22);
        top.addColorStop(0, 'rgba(2,10,18,0.45)');
        top.addColorStop(1, 'rgba(2,10,18,0)');
        ctx.fillStyle = top;
        ctx.fillRect(0, 0, w, h * 0.22);
    }
});
