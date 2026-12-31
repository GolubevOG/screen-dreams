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
/* Fractal Tree — дерево, растущее по одному правилу.
 *
 * Смысл фрактала в том, что крона описана одной строкой: ветвь длиной L
 * делится на две, каждая короче в k раз и повёрнута на угол a. Дальше
 * правило просто повторяется. Поэтому ветви строятся рекурсией.
 *
 * Но одного правила мало. Если пустить рекурсию от земли, все ветви
 * выходят из одной точки, и дерево превращается в веер или зонт.
 * Настоящее дерево устроено иначе: есть ствол, и от него на разной
 * высоте отходят ветви — нижние длинные и почти горизонтальные, верхние
 * короткие и крутые. Поэтому ствол рисуется отдельно, а рекурсия
 * запускается из точек крепления вдоль него.
 *
 * Что делает картинку живой:
 *  - ветер накапливается по глубине: кончик седьмого порядка качается
 *    в разы сильнее ствола. Так ведёт себя настоящая древесина —
 *    жёсткая у корня, гибкая у листа.
 *  - цвет по глубине. Ствол почти чёрный, середина — медь, кончики
 *    раскалены. Это не декор: тонкая ветвь просвечивает насквозь.
 *  - свет на кончиках. Каждый лист — точка с ореолом, они дышат
 *    вразнобой, поэтому крона мерцает.
 *
 * Слои: небо с зарёй → ореол за кроной → дальние стволы → вода →
 * отражение → круги на воде → дерево → споры → виньетка.
 */
SS.start({
    title: 'Fractal Tree',

    init(s) {
        s.random = SS.rng(9001);
        s.MAXD = 8;
        this.grow(s);
        this.layout(s);
    },

    /** Форма дерева фиксируется один раз: углы и длины случайны, но
     *  постоянны — иначе крона «кипела» бы на каждом кадре. */
    grow(s) {
        const r = s.random;

        /* Ветвь: угол раскрытия, отношение длин, перекос. */
        const build = (depth) => {
            const node = {
                /* Угол раскрытия. У комля шире, к концу уже: тонкие
                 * веточки не расходятся так сильно, как толстые. */
                spread: 0.40 + (depth / s.MAXD) * 0.16 + r() * 0.10,
                ratio: 0.70 + r() * 0.08,
                curl: (r() - 0.5) * 0.14,
                /* Асимметрия: одна ветвь всегда сильнее другой. Без неё
                 * крона — правильный веер, и это видно сразу. */
                bias: (r() - 0.5) * 0.20,
                skew: 0.80 + r() * 0.40,
                phase: r() * SS.TAU,
                kids: []
            };
            if (depth > 1) {
                /* К концу ветвление плотнее: тонких веточек много,
                 * толстых — единицы */
                const n = depth <= 2 ? 2 : (r() < 0.35 ? 3 : 2);
                for (let i = 0; i < n; i++) node.kids.push(build(depth - 1));
            }
            return node;
        };

        /* Точки крепления ветвей вдоль ствола: p — доля высоты ствола,
         * side — в какую сторону, tilt — насколько ветвь «вверх». */
        s.limbs = [];
        const starts = [0.40, 0.53, 0.64, 0.74, 0.83, 0.90, 0.96];
        for (let i = 0; i < starts.length; i++) {
            const p = starts[i];
            s.limbs.push({
                p: p,
                side: i % 2 === 0 ? -1 : 1,
                /* Нижние ветви отходят почти горизонтально, верхние круто */
                tilt: 0.95 - p * 0.72 + (r() - 0.5) * 0.14,
                /* Нижние длиннее верхних — снова как у настоящего дерева */
                len: (0.30 - p * 0.13) * (0.82 + r() * 0.36),
                node: build(s.MAXD - 2)
            });
            /* Парная ветвь с другой стороны, но слабее и короче:
             * полная симметрия выглядит как ёлка из проволоки */
            if (p < 0.82) {
                s.limbs.push({
                    p: p + 0.025,
                    side: -s.limbs[s.limbs.length - 1].side,
                    tilt: 1.05 - p * 0.70 + (r() - 0.5) * 0.14,
                    len: (0.23 - p * 0.11) * (0.70 + r() * 0.34),
                    node: build(s.MAXD - 3)
                });
            }
        }

        /* Верхушка: главная ветвь продолжает ствол вверх */
        s.top = { node: build(s.MAXD - 1), tilt: (r() - 0.5) * 0.12 };
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h) return;
        s._w = w;
        s._h = h;

        const r = s.random;

        /* Корень ниже центра: сверху воздух для кроны, снизу вода */
        s.rootX = w * 0.5;
        s.rootY = h * 0.800;
        /* Ствол 0.41 кадра: верхушка должна остаться в кадре с запасом */
        s.trunkHeight = h * 0.405;
        s.trunkWidth = Math.min(w, h) * 0.023;

        /* Круги на воде: расходятся от ствола, как от брошенного камня */
        s.rings = [];
        for (let i = 0; i < 9; i++) {
            s.rings.push({
                r: 0,
                max: Math.min(w, h) * (0.10 + i * 0.035),
                speed: 0.055 + r() * 0.03
            });
        }

        /* Споры: мелкие светящиеся точки, медленно опускаются */
        s.spores = [];
        for (let i = 0; i < 70; i++) {
            s.spores.push({
                x: r(),
                y: r(),
                size: 0.5 + r() * 1.8,
                vy: 0.008 + r() * 0.020,
                phase: r() * SS.TAU,
                speed: 0.4 + r() * 1.3
            });
        }

        /* Дальние стволы: лес вокруг, еле видный в дымке. Без них
         * главное дерево висело бы в пустоте. */
        s.far = [];
        for (let i = 0; i < 7; i++) {
            s.far.push({
                x: r() * w,
                h: h * (0.14 + r() * 0.20),
                w: w * (0.004 + r() * 0.006),
                phase: r() * SS.TAU
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        /* --- Небо: от почти чёрного зенита к медному горизонту --- */
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#06080f');
        sky.addColorStop(0.28, '#0c1020');
        sky.addColorStop(0.52, '#1a1a2e');
        sky.addColorStop(0.68, '#3a2333');
        sky.addColorStop(0.80, '#5c2f2c');
        sky.addColorStop(1, '#160d14');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* --- Ореол за кроной: дерево растёт из света --- */
        const glowY = s.rootY - s.trunkHeight * 0.62;
        ctx.save();
        SS.glow(ctx, w * 0.5, glowY, Math.min(w, h) * 1.05,
            'rgba(255,140,90,0.9)', 0.13);
        SS.glow(ctx, w * 0.5, glowY, Math.min(w, h) * 0.42,
            'rgba(255,180,110,0.9)', 0.15);
        ctx.restore();

        /* --- Дальние стволы, затем вода --- */
        this.drawFar(s, t);

        const waterY = s.rootY + Math.min(w, h) * 0.014;
        const water = ctx.createLinearGradient(0, waterY, 0, h);
        water.addColorStop(0, 'rgba(34,20,26,0.60)');
        water.addColorStop(0.35, 'rgba(14,12,20,0.94)');
        water.addColorStop(1, 'rgba(4,4,9,1)');
        ctx.fillStyle = water;
        ctx.fillRect(0, waterY, w, h - waterY);

        /* Кромка воды: тонкая светлая линия, иначе горизонт
         * сливается с землёй в сплошное пятно */
        ctx.strokeStyle = 'rgba(255,190,140,0.18)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(0, waterY);
        ctx.lineTo(w, waterY);
        ctx.stroke();

        /* --- Отражение: то же дерево, перевёрнутое и притушенное.
         * В воде видны только освещённые ветви, поэтому альфа падает
         * сильнее к низу — дальние части тонут во тьме. --- */
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, waterY, w, h - waterY);
        ctx.clip();
        ctx.globalAlpha = 0.62;
        ctx.translate(0, waterY * 2);
        ctx.scale(1, -1);
        this.drawTree(s, t, true);
        ctx.restore();

        /* Рябь: тёмные горизонтальные полосы поверх отражения, чтобы
         * оно не выглядело зеркалом, а лежало в воде */
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        for (let i = 0; i < 14; i++) {
            const yy = waterY + (i / 14) * (h - waterY);
            const a = 0.05 + (i / 14) * 0.16;
            ctx.fillStyle = 'rgba(4,4,9,' + a.toFixed(3) + ')';
            ctx.fillRect(0, yy, w, (h - waterY) / 22);
        }
        ctx.restore();

        this.drawRings(s, dt);

        /* --- Главное дерево --- */
        this.drawTree(s, t, false);
        this.drawSpores(s, t);

        SS.vignette(ctx, w, h, 0.86);
    },

    /** Лес на заднем плане: тонкие силуэты в тёплой дымке. */
    drawFar(s, t) {
        const { ctx, w } = s;
        const baseY = s.rootY + Math.min(s.w, s.h) * 0.012;

        ctx.save();
        for (let i = 0; i < s.far.length; i++) {
            const f = s.far[i];
            const sway = Math.sin(t * 0.35 + f.phase) * w * 0.004;

            ctx.fillStyle = 'rgba(34,20,26,0.62)';
            ctx.beginPath();
            ctx.moveTo(f.x - f.w * 0.5, baseY);
            ctx.lineTo(f.x - f.w * 0.22 + sway, baseY - f.h);
            ctx.lineTo(f.x + f.w * 0.22 + sway, baseY - f.h);
            ctx.lineTo(f.x + f.w * 0.5, baseY);
            ctx.closePath();
            ctx.fill();

            /* Пара косых веточек — силуэт перестаёт быть палкой */
            ctx.strokeStyle = 'rgba(42,26,30,0.55)';
            ctx.lineWidth = Math.max(1, f.w * 0.35);
            for (let k = 0; k < 3; k++) {
                const p = 0.42 + k * 0.19;
                const y = baseY - f.h * p;
                const dir = k % 2 ? 1 : -1;
                ctx.beginPath();
                ctx.moveTo(f.x + sway * p, y);
                ctx.lineTo(f.x + sway * p + dir * f.h * 0.20, y - f.h * 0.14);
                ctx.stroke();
            }
        }
        ctx.restore();
    },

    /** Ствол, ветви вдоль него, крона. Всё в экранных координатах. */
    drawTree(s, t, isReflection) {
        const { ctx } = s;
        const wind = Math.sin(t * 0.55) * 0.9 + Math.sin(t * 1.37 + 1.1) * 0.35;
        const breath = 1 + Math.sin(t * 0.9) * 0.008;

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        /* --- Ствол: сужающийся клин с расширением у комля --- */
        const topY = s.rootY - s.trunkHeight * breath;
        const lean = Math.sin(t * 0.31) * s.trunkHeight * 0.010
            + Math.sin(t * 0.17 + 2) * s.trunkHeight * 0.006;
        const wBase = s.trunkWidth;
        const wTop = s.trunkWidth * 0.34;
        const midY = (s.rootY + topY) * 0.5;

        const tg = ctx.createLinearGradient(s.rootX - wBase, 0, s.rootX + wBase, 0);
        if (isReflection) {
            tg.addColorStop(0, SS.hsl(18, 14, 3, 0.85));
            tg.addColorStop(0.6, SS.hsl(22, 18, 6, 0.85));
            tg.addColorStop(1, SS.hsl(26, 22, 8, 0.85));
        } else {
            /* Боковой свет: одна сторона ствола ловит зарю */
            tg.addColorStop(0, SS.hsl(12, 26, 4, 1));
            tg.addColorStop(0.55, SS.hsl(18, 34, 9, 1));
            tg.addColorStop(1, SS.hsl(26, 48, 19, 1));
        }

        /* Ствол строится кривой, а не прямой: ровная линия сразу
         * выдаёт рисунок, живой ствол всегда чуть изогнут */
        const axisX = (p) => s.rootX + lean * p * p;

        ctx.fillStyle = tg;
        ctx.beginPath();
        ctx.moveTo(s.rootX - wBase * 1.55, s.rootY + wBase * 0.25);
        /* Комель: расширение в обе стороны, как у настоящего дерева */
        ctx.quadraticCurveTo(s.rootX - wBase * 0.90, s.rootY - wBase * 0.60,
            axisX(0.22) - wBase * 0.62, midY - s.trunkHeight * 0.22);
        ctx.lineTo(axisX(0.78) - wTop * 0.62, topY + s.trunkHeight * 0.18);
        ctx.lineTo(axisX(1) - wTop * 0.30, topY);
        ctx.lineTo(axisX(1) + wTop * 0.30, topY);
        ctx.lineTo(axisX(0.78) + wTop * 0.62, topY + s.trunkHeight * 0.18);
        ctx.quadraticCurveTo(axisX(0.22) + wBase * 0.90, midY - s.trunkHeight * 0.22,
            s.rootX + wBase * 1.55, s.rootY + wBase * 0.25);
        ctx.closePath();
        ctx.fill();

        /* Кора: продольные прожилки. Без них ствол — плоский силуэт. */
        ctx.strokeStyle = isReflection ? 'rgba(0,0,0,0.22)' : 'rgba(0,0,0,0.38)';
        for (let k = -2; k <= 1; k++) {
            ctx.lineWidth = Math.max(0.7, wBase * 0.075);
            const off = k * wBase * 0.30;
            ctx.beginPath();
            ctx.moveTo(s.rootX + off * 1.4, s.rootY);
            ctx.quadraticCurveTo(s.rootX + off * 1.1 + lean * 0.3, midY,
                axisX(1) + off * 0.28, topY);
            ctx.stroke();
        }
        if (!isReflection) {
            /* Светлая кромка с освещённой стороны */
            ctx.strokeStyle = 'rgba(255,196,140,0.22)';
            ctx.lineWidth = Math.max(0.9, wBase * 0.10);
            ctx.beginPath();
            ctx.moveTo(s.rootX + wBase * 1.20, s.rootY);
            ctx.quadraticCurveTo(s.rootX + wBase * 0.70, midY,
                axisX(1) + wTop * 0.30, topY);
            ctx.stroke();
        }

        /* --- Ветви вдоль ствола --- */
        for (let i = 0; i < s.limbs.length; i++) {
            const L = s.limbs[i];
            const p = L.p;
            const bx = axisX(p);
            const by = s.rootY - s.trunkHeight * p * breath;
            const len = s.trunkHeight * L.len;
            /* Ветвь отклоняется от вертикали на tilt в свою сторону;
             * у комля смещения по горизонтали почти нет */
            const ang = -Math.PI / 2 + L.side * L.tilt;
            this.walk(s, L.node, bx, by, ang, len, s.MAXD - 2,
                wind, t, isReflection, p);
        }

        /* --- Верхушка: ствол продолжается главной ветвью --- */
        const tx = axisX(1);
        this.walk(s, s.top.node, tx, topY, -Math.PI / 2 + s.top.tilt,
            s.trunkHeight * 0.19, s.MAXD - 1, wind, t, isReflection, 1);

        ctx.restore();
    },

    /**
     * Обход ветви. depth — сколько порядков осталось.
     * pBase — высота крепления: верхние ветви качаются сильнее нижних,
     * потому что у них длиннее рычаг до корня.
     */
    walk(s, node, x, y, ang, len, depth, wind, t, isReflection, pBase) {
        const { ctx } = s;

        const p = depth / s.MAXD;
        const lever = 0.35 + (pBase === undefined ? 0.5 : pBase) * 0.65;
        const sway = wind * 0.024 * lever * (1 - p) * Math.sin(t * 0.8 + node.phase);
        const a = ang + node.curl * 0.4 + sway;

        const nx = x + Math.cos(a) * len;
        const ny = y + Math.sin(a) * len;

        /* Толщина: сходит на нет к концу. Тонкие ветви почти невидимы
         * по отдельности, но их много — вместе они дают объём. */
        const width = Math.max(0.45, s.trunkWidth * 0.62 * Math.pow(p, 1.15));

        /* Цвет по удалённости от комля: тёмное дерево → раскалённая медь */
        const q = 1 - p;
        let hue;
        let sat;
        let light;
        if (isReflection) {
            hue = 16 + q * 16;
            sat = 14 + q * 16;
            light = 3 + Math.pow(q, 1.6) * 10;
        } else {
            hue = 10 + q * 32;
            sat = 24 + q * 46;
            /* Свет растёт нелинейно: светятся только тонкие ветви */
            light = 4 + Math.pow(q, 1.9) * 62;
        }

        ctx.strokeStyle = SS.hsl(hue, sat, light, isReflection ? 0.65 : 1);
        ctx.lineWidth = width;
        ctx.beginPath();
        ctx.moveTo(x, y);
        /* Ветвь не прямая: квадратичная кривая даёт естественный изгиб */
        const mx = (x + nx) * 0.5 - Math.sin(a) * len * 0.11;
        const my = (y + ny) * 0.5 + Math.cos(a) * len * 0.11;
        ctx.quadraticCurveTo(mx, my, nx, ny);
        ctx.stroke();

        /* Кончик: светящаяся точка. В отражении свечения нет —
         * в воде остаётся тусклое пятно. */
        if (depth <= 1) {
            if (isReflection) {
                ctx.fillStyle = 'rgba(255,170,110,0.18)';
                ctx.beginPath();
                ctx.arc(nx, ny, 1.5, 0, SS.TAU);
                ctx.fill();
            } else {
                const pulse = 0.55 + 0.45 * Math.sin(t * 1.6 + node.phase * 3.1);
                SS.glow(ctx, nx, ny, 7 + pulse * 4, 'rgba(255,190,120,1)', 0.16 + pulse * 0.16);
                ctx.fillStyle = 'rgba(255,242,210,' + (0.45 + pulse * 0.45).toFixed(3) + ')';
                ctx.beginPath();
                ctx.arc(nx, ny, 1.5 + pulse * 0.8, 0, SS.TAU);
                ctx.fill();
            }
            return;
        }

        const k = node.kids.length;
        for (let i = 0; i < k; i++) {
            const kid = node.kids[i];
            const side = k === 1 ? 1 : i - (k - 1) * 0.5;
            /* Дочерняя ветвь: к родительскому направлению добавляется
             * раскрытие. Тропизм мягкий — тянет к свету, но не выпрямляет
             * ветвь в спицу. */
            let childAng = a + side * node.spread + node.bias * side;
            const up = -Math.PI / 2;
            let dev = childAng - up;
            while (dev > Math.PI) dev -= SS.TAU;
            while (dev < -Math.PI) dev += SS.TAU;
            childAng = up + dev * 0.93;

            const childLen = len * node.ratio
                * (side < 0 ? kid.skew : 2 - kid.skew)
                * (0.97 + Math.sin(t * 0.7 + kid.phase) * 0.02);
            this.walk(s, kid, nx, ny, childAng, childLen, depth - 1,
                wind, t, isReflection, pBase);
        }
    },

    /** Круги на воде: расходятся от ствола, гаснут к берегу. */
    drawRings(s, dt) {
        const { ctx, w, h } = s;
        const waterY = s.rootY + Math.min(w, h) * 0.014;

        ctx.save();
        for (let i = 0; i < s.rings.length; i++) {
            const ring = s.rings[i];
            ring.r += ring.speed * Math.min(w, h) * dt;
            if (ring.r > ring.max) ring.r = 0;

            const p = ring.r / ring.max;
            const alpha = Math.sin(Math.PI * p) * 0.22;
            if (alpha < 0.01) continue;

            ctx.strokeStyle = 'rgba(255,205,165,' + alpha.toFixed(3) + ')';
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            /* Круг на воде в перспективе — эллипс */
            ctx.ellipse(s.rootX, waterY + Math.min(w, h) * 0.034 * p,
                ring.r, ring.r * 0.072, 0, 0, SS.TAU);
            ctx.stroke();
        }
        ctx.restore();
    },

    /** Споры: точки света, опускаются и мерцают. */
    drawSpores(s, t) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.spores.length; i++) {
            const sp = s.spores[i];
            const y = ((sp.y + t * sp.vy) % 1) * h;
            const x = sp.x * w + Math.sin(t * 0.4 + sp.phase) * w * 0.02;
            const a = 0.16 + 0.40 * (0.5 + 0.5 * Math.sin(t * sp.speed + sp.phase));

            ctx.fillStyle = 'rgba(255,208,150,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x, y, sp.size, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
