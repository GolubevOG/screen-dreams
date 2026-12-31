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
/* Gravity Wells — частицы в поле тяготения массивных тел.
 *
 * Слои (сзади вперёд):
 *   1. фон: глубокое космическое пространство, туманность и звёзды
 *   2. ореолы тел: растущие радиальные градиенты (гравитационная линза)
 *   3. след частиц на offscreen-слое половинного разрешения с затуханием
 *   4. тела: раскалённые ядра с короной и кольцом
 *   5. вспышки при рождении тела и клике
 *   6. виньетка
 *
 * Физика: у каждого тела масса и радиус гравитационного захвата. Частицы
 * движутся по полунеявному Эйлеру; при входе в радиус захвата получают
 * «орбитальный» импульс и дальше летают по спирали, пока не поглотятся.
 * При поглощении тело на мгновение вспыхивает и подрастает.
 *
 * Интерактив: клик/движение мыши добавляет тело в точке, клик по телу — толчок.
 */
SS.start({
    title: 'Gravity Wells',

    init(s) {
        s.random = SS.rng(60321);
        s.noise = SS.makeNoise(9182);

        // Слой следа: половинное разрешение, гасится с коэффициентом
        s.trailScale = 0.5;
        s.trail = document.createElement('canvas');
        s.trail.width = Math.max(2, Math.round(s.w * s.trailScale));
        s.trail.height = Math.max(2, Math.round(s.h * s.trailScale));
        s.trailCtx = s.trail.getContext('2d');

        // Слой свечения тел — чтобы ореолы складывались аддитивно без грязи
        s.bloom = document.createElement('canvas');
        s.bloom.width = Math.max(2, Math.round(s.w * 0.4));
        s.bloom.height = Math.max(2, Math.round(s.h * 0.4));
        s.bloomCtx = s.bloom.getContext('2d');

        // Фоновые звёзды
        s.stars = [];
        const starN = Math.round((s.w * s.h) / 4200);
        for (let i = 0; i < starN; i++) {
            s.stars.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.3 + s.random() * 1.5,
                phase: s.random() * SS.TAU,
                speed: 0.3 + s.random() * 1.6,
                warm: s.random() > 0.78
            });
        }

        // Тела
        s.bodies = [];
        s.pulses = [];
        const preset = [
            { nx: 0.30, ny: 0.42, r: 0.115, m: 1.0 },
            { nx: 0.70, ny: 0.60, r: 0.085, m: 0.72 },
            { nx: 0.50, ny: 0.20, r: 0.055, m: 0.40 }
        ];
        for (let i = 0; i < preset.length; i++) {
            const p = preset[i];
            s.bodies.push(this.makeBody(s, p.nx * s.w, p.ny * s.h, Math.min(s.w, s.h) * p.r, p.m, 0));
        }

        // Частицы: стартуют уже в движении
        s.particles = [];
        const count = Math.round(SS.clamp((s.w * s.h) / 950, 1400, 2600));
        for (let i = 0; i < count; i++) {
            s.particles.push(this.makeParticle(s, true));
        }

        // Прогрев: просчитываем секунду физики, чтобы след был уже нарисован
        for (let k = 0; k < 110; k++) {
            this.stepParticles(s, 1 / 60, true);
            this.paintTrail(s);
        }

        s.mouse = { x: s.w * 0.5, y: s.h * 0.5, active: false };
        s.addCooldown = 0;
        s.breathe = 0;
    },

    /** Новое тело: масса задаёт радиус захвата и цвет. */
    makeBody(s, x, y, r, mass, age) {
        return {
            x: x,
            y: y,
            r: r,
            mass: mass,
            age: age,
            tx: 0,
            ty: 0,
            phase: s.random() * SS.TAU,
            flash: 0,
            hue: 186 + s.random() * 76,
            vx: 0,
            vy: 0
        };
    },

    makeParticle(s, seeded) {
        // Спавн на кольце вокруг случайного тела: частица сразу на орбите.
        // Радиус в долях экрана, скорость — орбитальная от массы тела.
        if (s.bodies.length === 0) {
            return {
                x: s.random() * s.w,
                y: s.random() * s.h,
                vx: (s.random() - 0.5) * 60,
                vy: (s.random() - 0.5) * 60,
                life: 1,
                hue: 170 + s.random() * 100,
                size: 0.9 + s.random() * 1.7,
                bright: 0.45 + s.random() * 0.55
            };
        }

        const b = s.bodies[Math.floor(s.random() * s.bodies.length)];
        const minR = Math.max(b.r * 1.8, s.h * 0.13);
        const maxR = Math.max(minR + 1, Math.min(s.w, s.h) * (seeded ? 0.62 : 0.55));
        // Квадратный корень — равномерно по площади кольца
        const d = minR + (maxR - minR) * Math.sqrt(s.random());
        const ang = s.random() * SS.TAU;
        const x = b.x + Math.cos(ang) * d;
        const y = b.y + Math.sin(ang) * d;

        // Орбитальная скорость v = sqrt(G·m/d), с разбросом ±18 %
        const vOrb = Math.sqrt((b.mass * s.h * s.h * 18) / d) * (0.82 + s.random() * 0.36);
        const dir = s.random() < 0.5 ? 1 : -1;
        const tx = -Math.sin(ang) * dir;
        const ty = Math.cos(ang) * dir;

        return {
            x: x,
            y: y,
            vx: tx * vOrb,
            vy: ty * vOrb,
            life: 1,
            hue: seeded ? 166 + s.random() * 110 : 186 + s.random() * 74,
            size: 0.9 + s.random() * 1.7,
            bright: 0.45 + s.random() * 0.55
        };
    },

    onPointerDown(p, s) {
        // Клик по существующему телу — толчок, иначе новое тело
        let hit = null;
        for (let i = 0; i < s.bodies.length; i++) {
            const b = s.bodies[i];
            if (Math.hypot(p.x - b.x, p.y - b.y) < b.r * 1.35) {
                hit = b;
                break;
            }
        }

        if (hit) {
            hit.flash = 1;
            hit.mass *= 1.05;
            hit.r *= 1.03;
            // Отталкиваем частицы от тела — «взрыв»
            for (let i = 0; i < s.particles.length; i++) {
                const pt = s.particles[i];
                const dx = pt.x - hit.x;
                const dy = pt.y - hit.y;
                const d2 = dx * dx + dy * dy;
                if (d2 > (hit.r * 5) * (hit.r * 5)) continue;
                const inv = 1 / (Math.sqrt(d2) || 1);
                pt.vx += dx * inv * 220;
                pt.vy += dy * inv * 220;
                pt.orbit = null;
            }
            s.pulses.push({ x: hit.x, y: hit.y, r: hit.r, life: 1, hue: hit.hue });
        } else {
            // Ограничиваем число тел, чтобы поле не превращалось в кашу
            if (s.bodies.length >= 8) {
                const oldest = s.bodies.reduce((a, b) => (a.age > b.age ? a : b));
                oldest.dying = 1;
            }
            const size = Math.min(s.w, s.h) * (0.045 + s.random() * 0.035);
            const body = this.makeBody(s, p.x, p.y, size, 0.35 + size / (s.h * 0.09), 0);
            body.phase = s.t * 2;
            s.bodies.push(body);
            s.pulses.push({ x: p.x, y: p.y, r: size, life: 1, hue: body.hue });
        }
    },

    onPointerMove(p, s) {
        s.mouse.x = p.x;
        s.mouse.y = p.y;
        s.mouse.active = true;
    },

    frame(s) {
        // Количество шагов физики зависит от dt: одинаково на любом FPS
        const dt = Math.min(s.dt, 1 / 30);
        this.stepParticles(s, dt, false);
        this.updateBodies(s, dt);
        this.paintTrail(s);
        this.draw(s);
    },

    /* ---------------- физика ---------------- */

    stepParticles(s, dt, warm) {
        const bodies = s.bodies;
        const bn = bodies.length;
        const parts = s.particles;
        const w = s.w;
        const h = s.h;

        for (let i = 0; i < parts.length; i++) {
            const p = parts[i];
            p.life -= dt * 0.045;

            // Суммарное ускорение от всех тел
            let ax = 0;
            let ay = 0;
            let nearest = null;
            let nearestD2 = Infinity;

            for (let k = 0; k < bn; k++) {
                const b = bodies[k];
                const dx = b.x - p.x;
                const dy = b.y - p.y;
                const d2 = dx * dx + dy * dy;
                if (d2 > (s.w * 0.55) * (s.w * 0.55)) continue;
                const d = Math.sqrt(d2) + 1;
                // Мягкая сила: на малых расстояниях ограничена, чтобы не «выстреливало»
                const g = (b.mass * s.h * s.h * 18) / (d * d);
                const inv = 1 / d;
                ax += dx * inv * g;
                ay += dy * inv * g;
                if (d2 < nearestD2) {
                    nearestD2 = d2;
                    nearest = b;
                }
            }

            // Мягкое дыхание поля: лёгкая турбулентность, иначе картина мёртвая
            ax += Math.sin(p.y * 0.004 + s.t * 0.5) * 4;
            ay += Math.cos(p.x * 0.004 + s.t * 0.42) * 4;

            p.vx += ax * dt;
            p.vy += ay * dt;

            // Ограничение скорости: без него частицы у центра улетают на 4K
            const sp2 = p.vx * p.vx + p.vy * p.vy;
            const maxSp = h * 2.4;
            if (sp2 > maxSp * maxSp) {
                const k = maxSp / Math.sqrt(sp2);
                p.vx *= k;
                p.vy *= k;
            }

            p.x += p.vx * dt;
            p.y += p.vy * dt;

            // Поглощение телом — частица умирает и перерождается с края
            if (nearest) {
                const rr = nearest.r * 1.02;
                if (nearestD2 < rr * rr) {
                    nearest.flash = Math.min(1, nearest.flash + 0.05);
                    this.respawn(s, p);
                    continue;
                }
            }

            // За пределами экрана с запасом — перерождаемся
            const margin = s.w * 0.35;
            if (p.x < -margin || p.x > w + margin || p.y < -margin || p.y > h + margin || p.life <= 0) {
                this.respawn(s, p);
            }
        }
    },

    respawn(s, p) {
        const np = this.makeParticle(s, false);
        p.x = np.x;
        p.y = np.y;
        p.vx = np.vx;
        p.vy = np.vy;
        p.life = 1;
        p.hue = np.hue;
        p.size = np.size;
        p.bright = np.bright;
    },

    updateBodies(s, dt) {
        for (let i = s.bodies.length - 1; i >= 0; i--) {
            const b = s.bodies[i];
            b.age += dt;
            b.flash = Math.max(0, b.flash - dt * 2.4);
            b.r += (b.r * 0.0004) * (b.flash > 0 ? 1 : 0);
            b.phase += dt * 0.35;

            if (b.dying) {
                b.dying -= dt * 4;
                if (b.dying <= 0) {
                    s.bodies.splice(i, 1);
                    s.pulses.push({ x: b.x, y: b.y, r: b.r, life: 1, hue: b.hue, out: true });
                }
            }
        }
        // Если все тела ушли — возвращаем центральное
        if (s.bodies.length === 0) {
            s.bodies.push(this.makeBody(s, s.w * 0.5, s.h * 0.5, Math.min(s.w, s.h) * 0.10, 1, 0));
        }

        for (let i = s.pulses.length - 1; i >= 0; i--) {
            const p = s.pulses[i];
            p.life -= dt * 1.4;
            if (p.life <= 0) s.pulses.splice(i, 1);
        }
    },

    /** Рисуем частицы в слой следа с частичным затуханием. */
    paintTrail(s) {
        const g = s.trailCtx;
        const k = s.trailScale;

        const fade = 1 - Math.pow(0.955, s.dt * 60);
        g.globalCompositeOperation = 'destination-out';
        g.fillStyle = 'rgba(0,0,0,' + fade.toFixed(4) + ')';
        g.fillRect(0, 0, s.trail.width, s.trail.height);

        g.globalCompositeOperation = 'lighter';
        const parts = s.particles;
        for (let i = 0; i < parts.length; i++) {
            const p = parts[i];
            const a = p.bright * 0.30 * SS.clamp(p.life, 0, 1);
            if (a < 0.01) continue;
            g.fillStyle = SS.hsl(p.hue, 92, 62, a);
            g.beginPath();
            g.arc(p.x * k, p.y * k, p.size * k, 0, SS.TAU);
            g.fill();
        }
        g.globalCompositeOperation = 'source-over';
    },

    /* ---------------- отрисовка ---------------- */

    draw(s) {
        const { ctx, w, h, t } = s;

        // 1. Фон
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.42, 0, w * 0.5, h * 0.42, Math.max(w, h) * 0.85);
        bg.addColorStop(0, '#0a1730');
        bg.addColorStop(0.35, '#071020');
        bg.addColorStop(0.7, '#040a15');
        bg.addColorStop(1, '#01030a');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Дышащее свечение поля
        const breathe = 0.5 + 0.5 * Math.sin(t * 0.19);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.bodies.length; i++) {
            const b = s.bodies[i];
            const r = Math.max(s.w, s.h) * (0.24 + breathe * 0.07) * (0.6 + b.mass * 0.4);
            SS.glow(ctx, b.x, b.y, r, SS.hsl(b.hue, 90, 55), 0.035 + breathe * 0.02);
        }
        ctx.restore();

        // 2. Звёзды
        this.drawStars(s);

        // 3. След частиц
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.95;
        ctx.drawImage(s.trail, 0, 0, s.trail.width, s.trail.height, 0, 0, w, h);
        ctx.restore();

        // 4. Частицы поверх следа — яркие искры
        this.drawParticles(s);

        // 5. Тела
        this.drawBodies(s);

        // 6. Импульсы от кликов
        this.drawPulses(s);

        // 7. Курсор-прицел при активности мыши
        if (s.mouse.active) this.drawCursor(s);

        SS.vignette(ctx, w, h, 0.72);
    },

    drawStars(s) {
        const { ctx, t } = s;
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const tw = 0.4 + 0.6 * Math.sin(t * st.speed + st.phase);
            const a = tw * 0.8;
            if (a < 0.04) continue;
            ctx.fillStyle = st.warm
                ? 'rgba(255,225,190,' + a.toFixed(3) + ')'
                : 'rgba(190,215,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
        }
    },

    drawParticles(s) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const parts = s.particles;
        // Рисуем точками без свечения — след уже даёт мягкость
        for (let i = 0; i < parts.length; i++) {
            const p = parts[i];
            const a = p.bright * SS.clamp(p.life, 0, 1);
            ctx.fillStyle = SS.hsl(p.hue, 95, 70, a * 0.85);
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.size * 1.05, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawBodies(s) {
        const { ctx, t } = s;
        const bg = s.bloomCtx;
        const bk = 0.4;

        bg.clearRect(0, 0, s.bloom.width, s.bloom.height);
        bg.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.bodies.length; i++) {
            const b = s.bodies[i];
            const pulse = 0.9 + 0.1 * Math.sin(t * 1.1 + b.phase);
            const r = b.r * pulse;
            const g = bg.createRadialGradient(b.x * bk, b.y * bk, 0, b.x * bk, b.y * bk, r * bk * 5.5);
            g.addColorStop(0, SS.hsl(b.hue, 100, 92, 0.85));
            g.addColorStop(0.12, SS.hsl(b.hue, 100, 72, 0.50));
            g.addColorStop(0.4, SS.hsl(b.hue - 18, 95, 52, 0.16));
            g.addColorStop(1, SS.hsl(b.hue - 30, 90, 40, 0));
            bg.fillStyle = g;
            bg.beginPath();
            bg.arc(b.x * bk, b.y * bk, r * bk * 5.5, 0, SS.TAU);
            bg.fill();
        }

        // Растягиваем ореолы с размытием — мягкое гало
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(10 * s.quality) + 'px)';
        ctx.globalAlpha = 0.85;
        ctx.drawImage(s.bloom, 0, 0, s.bloom.width, s.bloom.height, 0, 0, s.w, s.h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        // Ядра тел
        for (let i = 0; i < s.bodies.length; i++) {
            const b = s.bodies[i];
            const pulse = 0.9 + 0.1 * Math.sin(t * 1.1 + b.phase);
            const r = b.r * pulse;
            const fade = b.dying ? SS.clamp(b.dying, 0, 1) : 1;

            ctx.save();
            ctx.globalAlpha = fade;

            // Аккреционный диск: сплюснутые кольца под углом, вращаются
            this.drawAccretion(s, b, r);

            // Тёмное тело: поглощает свет, а не излучает — так читается «дыра»
            const core = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, r);
            core.addColorStop(0, 'rgba(1,2,6,1)');
            core.addColorStop(0.72, 'rgba(3,5,12,0.98)');
            core.addColorStop(0.93, SS.hsl(b.hue, 90, 34, 0.72));
            core.addColorStop(1, SS.hsl(b.hue, 95, 58, 0.12));
            ctx.fillStyle = core;
            ctx.beginPath();
            ctx.arc(b.x, b.y, r, 0, SS.TAU);
            ctx.fill();

            // Фотонное кольцо — яркая тонкая окружность по краю
            ctx.globalCompositeOperation = 'lighter';
            ctx.strokeStyle = SS.hsl(b.hue + 8, 100, 88, 0.80 + b.flash * 0.20);
            ctx.lineWidth = Math.max(1.2, r * 0.026);
            ctx.beginPath();
            ctx.arc(b.x, b.y, r * 0.985, 0, SS.TAU);
            ctx.stroke();

            // Второе, сдержанное кольцо снаружи
            ctx.strokeStyle = SS.hsl(b.hue - 20, 95, 66, 0.26 + b.flash * 0.2);
            ctx.lineWidth = Math.max(1, r * 0.014);
            ctx.beginPath();
            ctx.arc(b.x, b.y, r * 1.22, 0, SS.TAU);
            ctx.stroke();

            ctx.restore();
        }
    },

    /** Аккреционный диск: сплюснутые кольца под наклоном, вращаются. */
    drawAccretion(s, b, r) {
        const ctx = s.ctx;
        const tilt = -0.30;
        const spin = b.phase * 0.7;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.translate(b.x, b.y);
        ctx.rotate(tilt);

        // Внешний газовый диск: широкий, сплюснутый, полупрозрачный
        ctx.save();
        ctx.scale(1, 0.26);
        const outer = ctx.createRadialGradient(0, 0, r * 0.85, 0, 0, r * 2.9);
        outer.addColorStop(0, SS.hsl(b.hue - 6, 95, 66, 0));
        outer.addColorStop(0.28, SS.hsl(b.hue - 14, 96, 62, 0.62));
        outer.addColorStop(0.56, SS.hsl(b.hue - 30, 94, 52, 0.34));
        outer.addColorStop(0.82, SS.hsl(b.hue - 44, 92, 44, 0.12));
        outer.addColorStop(1, SS.hsl(b.hue - 52, 90, 40, 0));
        ctx.fillStyle = outer;
        ctx.beginPath();
        ctx.arc(0, 0, r * 2.9, 0, SS.TAU);
        ctx.fill();
        ctx.restore();

        // Внутреннее горячее кольцо со сгустками — читается как вещество
        ctx.save();
        ctx.scale(1, 0.26);
        // Много мелких сгустков разных размеров — получается зернистая струя
        for (let k = 0; k < 160; k++) {
            const a = spin * (1 + (k % 3) * 0.12) + (k / 160) * SS.TAU * 1.0;
            const wobble = 0.5 + 0.5 * Math.sin(k * 1.73 + 0.6);
            const rr = r * (1.05 + 0.95 * wobble);
            const hot = 0.5 + 0.5 * Math.sin(k * 2.31 - s.t * 1.4);
            ctx.fillStyle = SS.hsl(b.hue + 14 - hot * 30, 100, 62 + hot * 30, 0.10 + hot * 0.32);
            ctx.beginPath();
            ctx.arc(Math.cos(a) * rr, Math.sin(a) * rr, r * (0.03 + hot * 0.05), 0, SS.TAU);
            ctx.fill();
        }
        // Яркий передний край диска (ближняя к зрителю сторона)
        const rim = ctx.createLinearGradient(-r * 2.2, 0, r * 2.2, 0);
        rim.addColorStop(0, SS.hsl(b.hue - 20, 95, 58, 0));
        rim.addColorStop(0.5, SS.hsl(b.hue + 16, 100, 88, 0.34));
        rim.addColorStop(1, SS.hsl(b.hue - 20, 95, 58, 0));
        ctx.fillStyle = rim;
        ctx.beginPath();
        ctx.ellipse(0, 0, r * 2.2, r * 0.26, 0, 0, SS.TAU);
        ctx.fill();
        ctx.restore();

        ctx.restore();
    },

    drawPulses(s) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.pulses.length; i++) {
            const p = s.pulses[i];
            const a = p.life * p.life;
            const grow = p.out ? 1 + (1 - p.life) * 2.2 : 1 + (1 - p.life) * 3.4;
            const rr = p.r * grow;
            ctx.strokeStyle = SS.hsl(p.hue, 95, 76, a * 0.55);
            ctx.lineWidth = Math.max(1, 2.4 * p.life);
            ctx.beginPath();
            ctx.arc(p.x, p.y, rr, 0, SS.TAU);
            ctx.stroke();
            SS.glow(ctx, p.x, p.y, rr * 1.6, SS.hsl(p.hue, 95, 65), a * 0.10);
        }
        ctx.restore();
    },

    drawCursor(s) {
        const { ctx } = s;
        const m = s.mouse;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const pulse = 0.6 + 0.4 * Math.sin(s.t * 2.6);
        ctx.strokeStyle = 'rgba(160,220,255,' + (0.18 + pulse * 0.12).toFixed(3) + ')';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(m.x, m.y, s.h * 0.03, 0, SS.TAU);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(m.x - s.h * 0.045, m.y);
        ctx.lineTo(m.x - s.h * 0.018, m.y);
        ctx.moveTo(m.x + s.h * 0.018, m.y);
        ctx.lineTo(m.x + s.h * 0.045, m.y);
        ctx.stroke();
        ctx.restore();
    }
});
