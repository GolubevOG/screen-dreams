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
/* Jellyfish — медузы в толще воды.
 *
 * Слои (сзади вперёд):
 *   1. вода: вертикальный градиент + далёкая дымка у горизонта
 *   2. столбы света сверху (god rays) — offscreen-слой половинного разрешения
 *   3. дальний план: мелкие размытые медузы, еле читаемые силуэты
 *   4. биолюминесцентный планктон в толще
 *   5. средний план: медузы со щупальцами, полупрозрачные купола
 *   6. ближний план: крупная медуза, щупальца уходят за кадр
 *   7. муть и виньетка
 *
 * Свет: сверху, от поверхности. Купала преломляют его в голубой ореол,
 * ропалии и кончики щупалец светятся розово-сиреневым.
 */
SS.start({
    title: 'Jellyfish',

    init(s) {
        s.noise = SS.makeNoise(3131);
        s.random = SS.rng(9081);

        s.gw = Math.max(2, Math.round(s.w / 2));
        s.gh = Math.max(2, Math.round(s.h / 2));

        // Слой света — столбы и крупные ореолы
        s.lightCv = document.createElement('canvas');
        s.lightCv.width = s.gw;
        s.lightCv.height = s.gh;
        s.lightCtx = s.lightCv.getContext('2d');

        // Сгустки биолюминесценции в толще воды: цветные мягкие пятна
        s.blobs = [];
        for (let i = 0; i < 22; i++) {
            s.blobs.push({
                x: s.random(),
                y: s.random(),
                r: 0.10 + s.random() * 0.30,
                hue: 168 + s.random() * 130,
                phase: s.random() * SS.TAU,
                speed: 0.10 + s.random() * 0.25,
                drift: (s.random() - 0.5) * 0.05
            });
        }

        // Медузы. depth: 0 — дальний план, 1 — ближний.
        s.jellies = [];
        const defs = [
            { x: 0.30, y: 0.36, r: 0.062, depth: 0.30, phase: 0.0, hue: 190 },
            { x: 0.68, y: 0.24, r: 0.040, depth: 0.22, phase: 1.9, hue: 205 },
            { x: 0.86, y: 0.58, r: 0.048, depth: 0.34, phase: 3.4, hue: 300 },
            { x: 0.13, y: 0.68, r: 0.052, depth: 0.38, phase: 5.1, hue: 196 },
            { x: 0.50, y: 0.14, r: 0.028, depth: 0.18, phase: 2.6, hue: 208 },
            { x: 0.24, y: 0.22, r: 0.024, depth: 0.16, phase: 4.4, hue: 172 },
            { x: 0.78, y: 0.34, r: 0.022, depth: 0.14, phase: 0.7, hue: 318 },
            { x: 0.40, y: 0.62, r: 0.030, depth: 0.26, phase: 3.9, hue: 286 },
            { x: 0.60, y: 0.70, r: 0.026, depth: 0.24, phase: 1.2, hue: 200 }
        ];
        for (let i = 0; i < defs.length; i++) {
            const d = defs[i];
            s.jellies.push({
                x0: d.x,
                y0: d.y,
                r0: d.r,
                depth: d.depth,
                phase: d.phase,
                hue: d.hue,
                // Период пульсации: крупные медленнее
                period: 6.5 + (1 - d.depth) * 9 + s.random() * 3,
                drift: 0.06 + s.random() * 0.10,
                tentacles: 6 + Math.floor(s.random() * 5),
                seed: s.random() * 100
            });
        }

        // Отдельная крупная медуза на переднем плане — главный объект
        s.hero = {
            x0: 0.5,
            y0: 0.78,
            r0: 0.185,
            phase: 2.2,
            hue: 192,
            period: 11.5,
            depth: 1,
            tentacles: 11,
            seed: 7.3
        };

        // Планктон
        s.plankton = [];
        const pn = Math.round((s.w * s.h) / 3400);
        for (let i = 0; i < pn; i++) {
            const hv = s.random();
            s.plankton.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.5 + s.random() * 2.2,
                vy: -3 - s.random() * 12,
                vx: (s.random() - 0.5) * 6,
                phase: s.random() * SS.TAU,
                rate: 0.5 + s.random() * 1.8,
                // 0 — бирюза, 1 — сирень, 2 — розовый, 3 — зелёный
                tint: hv < 0.42 ? 0 : hv < 0.72 ? 1 : hv < 0.90 ? 2 : 3
            });
        }

        // Крупные пузырьки
        s.bubbles = [];
        for (let i = 0; i < 46; i++) {
            s.bubbles.push({
                x: s.random() * s.w,
                y: s.random() * (s.h + 120),
                r: 1.2 + s.random() * 4.5,
                vy: -14 - s.random() * 34,
                phase: s.random() * SS.TAU
            });
        }
    },

    frame(s) {
        const { ctx, w, h } = s;

        this.drawWater(s);
        this.drawBlobs(s);
        this.buildLight(s);
        this.blitLight(s);
        this.drawJellies(s, 'far');
        this.drawPlankton(s);
        this.drawJellies(s, 'near');
        this.drawHero(s);
        this.drawBubbles(s);
        this.drawSurface(s);
        SS.vignette(ctx, w, h, 0.9);
    },

    drawWater(s) {
        const { ctx, w, h } = s;
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, '#0d4358');
        g.addColorStop(0.10, '#0b3549');
        g.addColorStop(0.28, '#082741');
        g.addColorStop(0.50, '#071d33');
        g.addColorStop(0.72, '#051324');
        g.addColorStop(0.88, '#040c16');
        g.addColorStop(1, '#02060c');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);

        // Объём воды: холодный синий слева, тёплый бирюзовый справа от света,
        // сиреневая примесь внизу — там биолюминесценция
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const left = ctx.createRadialGradient(w * 0.14, h * 0.32, 0, w * 0.14, h * 0.32, w * 0.62);
        left.addColorStop(0, 'rgba(26,74,164,0.20)');
        left.addColorStop(0.5, 'rgba(18,52,120,0.08)');
        left.addColorStop(1, 'rgba(10,24,60,0)');
        ctx.fillStyle = left;
        ctx.fillRect(0, 0, w, h);

        const right = ctx.createRadialGradient(w * 0.82, h * 0.14, 0, w * 0.82, h * 0.14, w * 0.55);
        right.addColorStop(0, 'rgba(40,158,164,0.16)');
        right.addColorStop(0.5, 'rgba(24,96,110,0.06)');
        right.addColorStop(1, 'rgba(10,40,50,0)');
        ctx.fillStyle = right;
        ctx.fillRect(0, 0, w, h);

        const low = ctx.createRadialGradient(w * 0.46, h * 1.02, 0, w * 0.46, h * 1.02, w * 0.75);
        low.addColorStop(0, 'rgba(80,44,120,0.20)');
        low.addColorStop(0.45, 'rgba(46,26,86,0.09)');
        low.addColorStop(1, 'rgba(16,10,30,0)');
        ctx.fillStyle = low;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
    },

    /** Мягкие цветные сгустки в воде: дают цветовое разнообразие и объём. */
    drawBlobs(s) {
        const { ctx, w, h, t } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.blobs.length; i++) {
            const b = s.blobs[i];
            const pulse = 0.5 + 0.5 * Math.sin(t * b.speed + b.phase);
            const x = (b.x + Math.sin(t * b.speed * 0.5 + b.phase) * b.drift) * w;
            const y = (b.y + Math.cos(t * b.speed * 0.4 + b.phase) * b.drift * 1.5) * h;
            const r = b.r * Math.min(w, h) * (0.85 + pulse * 0.3);
            const a = 0.09 + pulse * 0.13;
            const g = ctx.createRadialGradient(x, y, 0, x, y, r);
            g.addColorStop(0, SS.hsl(b.hue, 86, 66, a));
            g.addColorStop(0.35, SS.hsl(b.hue + 24, 80, 56, a * 0.55));
            g.addColorStop(0.7, SS.hsl(b.hue + 52, 74, 46, a * 0.22));
            g.addColorStop(1, SS.hsl(b.hue + 70, 68, 40, 0));
            ctx.fillStyle = g;
            ctx.fillRect(x - r, y - r, r * 2, r * 2);
        }
        ctx.restore();
    },

    /** Столбы света: набор вертикальных клиньев, дрожащих по фазе. */
    buildLight(s) {
        const { lightCtx, gw, gh, w, h, t } = s;
        const kx = gw / w;
        const ky = gh / h;
        const breathe = 0.60 + 0.40 * (0.5 + 0.5 * Math.sin(t * 0.19));

        lightCtx.clearRect(0, 0, gw, gh);
        lightCtx.globalCompositeOperation = 'lighter';

        // Общее пятно света у поверхности
        const top = lightCtx.createRadialGradient(gw * 0.56, 0, 0, gw * 0.56, 0, gw * 0.85);
        top.addColorStop(0, 'rgba(120,240,235,' + (0.20 * breathe).toFixed(3) + ')');
        top.addColorStop(0.4, 'rgba(60,170,190,' + (0.08 * breathe).toFixed(3) + ')');
        top.addColorStop(1, 'rgba(20,70,90,0)');
        lightCtx.fillStyle = top;
        lightCtx.fillRect(0, 0, gw, gh);

        // Клинья света
        const rays = 15;
        for (let i = 0; i < rays; i++) {
            const u = (i + 0.5) / rays;
            const n = s.noise(u * 4.2, t * 0.09 + i * 1.7);
            const n2 = s.noise(u * 13.1, t * 0.16 + i * 3.3);
            const x = u * gw + (n - 0.5) * gw * 0.05;
            const topX = x + (n2 - 0.5) * gw * 0.03;
            const width = gw * (0.012 + n * 0.045);
            const len = gh * (0.55 + n2 * 0.45);
            const a = 0.05 + Math.pow(n, 1.6) * 0.16;

            const g = lightCtx.createLinearGradient(x, 0, x, len);
            g.addColorStop(0, 'rgba(160,250,245,' + (a * breathe).toFixed(3) + ')');
            g.addColorStop(0.35, 'rgba(110,220,225,' + (a * 0.55 * breathe).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(40,120,150,0)');
            lightCtx.fillStyle = g;
            lightCtx.beginPath();
            lightCtx.moveTo(topX - width * 0.35, 0);
            lightCtx.lineTo(topX + width * 0.35, 0);
            lightCtx.lineTo(x + width * 1.5, len);
            lightCtx.lineTo(x - width * 1.5, len);
            lightCtx.closePath();
            lightCtx.fill();
        }

        lightCtx.globalCompositeOperation = 'source-over';
    },

    blitLight(s) {
        const { ctx, w, h, gw, gh } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(20 * s.quality) + 'px)';
        ctx.globalAlpha = 0.50;
        ctx.drawImage(s.lightCv, 0, 0, gw, gh, 0, 0, w, h);
        ctx.filter = 'blur(' + Math.round(5 * s.quality) + 'px)';
        ctx.globalAlpha = 0.40;
        ctx.drawImage(s.lightCv, 0, 0, gw, gh, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Пульсация купола: 0 — сжат, 1 — раскрыт. */
    pulse(j, t) {
        const c = Math.sin((t / j.period) * SS.TAU + j.phase);
        return 0.5 + 0.5 * c;
    },

    /** Рисует медуз выбранного слоя: far — далёкие размытые, near — средний план. */
    drawJellies(s, layer) {
        const { t } = s;
        const far = layer === 'far';
        for (let i = 0; i < s.jellies.length; i++) {
            const j = s.jellies[i];
            if (far ? j.depth >= 0.20 : j.depth < 0.20) continue;

            const p = this.pulse(j, t);
            const r = j.r0 * s.h * (0.88 + p * 0.24);
            const bob = Math.sin(t * 0.23 + j.phase) * s.h * j.drift * 0.10;
            const x = j.x0 * s.w + Math.sin(t * 0.11 + j.phase * 1.4) * s.w * j.drift * 0.4;
            let y = j.y0 * s.h - p * s.h * 0.022 + bob;
            // При сжатии купол выталкивает себя вверх — «толчок» медузы
            y -= Math.pow(1 - p, 3) * s.h * 0.012;

            this.drawJelly(s, x, y, r, j, p, far);
        }
    },

    drawJelly(s, x, y, r, j, p, far) {
        const { ctx, t } = s;
        const alpha = far ? 0.40 : 0.9;
        const blur = far ? 3.5 : 0;
        const hue = j.hue;

        ctx.save();
        if (blur > 0) ctx.filter = 'blur(' + (blur * s.quality).toFixed(1) + 'px)';

        /* --- Щупальца-ленты --- */
        const tentLen = r * (5.0 + j.depth * 3.5);
        const spread = r * (0.55 + p * 0.30);
        for (let k = 0; k < j.tentacles; k++) {
            const u = j.tentacles === 1 ? 0.5 : k / (j.tentacles - 1);
            const bx = x + (u - 0.5) * r * 1.55;
            const sway = Math.sin(t * 0.55 + j.seed + k * 0.9) * r * 0.5;
            const sway2 = Math.sin(t * 0.33 + j.seed * 1.7 + k * 1.4) * r * 0.7;
            const len = tentLen * (0.65 + 0.35 * Math.sin(k * 2.1 + j.seed));

            // Тонкая лента: голубовато-сиреневая у корня, почти невидимая в конце
            const g = ctx.createLinearGradient(bx, y, bx + sway2, y + len);
            g.addColorStop(0, SS.hsl(hue + 30, 82, 88, 0.34 * alpha));
            g.addColorStop(0.22, SS.hsl(hue + 70, 74, 78, 0.22 * alpha));
            g.addColorStop(0.60, SS.hsl(hue + 130, 68, 72, 0.10 * alpha));
            g.addColorStop(1, SS.hsl(hue + 170, 80, 78, 0));

            ctx.strokeStyle = g;
            ctx.lineWidth = Math.max(0.6, r * 0.030);
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(bx, y + r * 0.15);
            ctx.bezierCurveTo(
                bx + sway * 0.4, y + len * 0.35,
                bx + sway2 + (u - 0.5) * spread, y + len * 0.70,
                bx + sway2 * 1.5 + (u - 0.5) * spread * 1.6, y + len
            );
            ctx.stroke();
        }

        /* --- Ротовые лопасти: короткие полупрозрачные ленты по центру --- */
        for (let k = 0; k < 4; k++) {
            const u = k / 3;
            const bx = x + (u - 0.5) * r * 0.7;
            const len = r * (1.7 + k * 0.30);
            const sway = Math.sin(t * 0.7 + j.seed + k) * r * 0.34;
            const g = ctx.createLinearGradient(bx, y, bx + sway, y + len);
            g.addColorStop(0, SS.hsl(hue + 40, 70, 90, 0.30 * alpha));
            g.addColorStop(0.45, SS.hsl(hue + 70, 65, 80, 0.17 * alpha));
            g.addColorStop(1, SS.hsl(hue + 110, 70, 86, 0));
            ctx.strokeStyle = g;
            ctx.lineWidth = r * 0.075;
            ctx.beginPath();
            ctx.moveTo(bx, y + r * 0.10);
            ctx.bezierCurveTo(bx + sway, y + len * 0.4, bx - sway * 0.6, y + len * 0.75, bx + sway * 0.5, y + len);
            ctx.stroke();
        }

        /* --- Купол --- */
        const cw = r * (1.02 + p * 0.10);
        const ch = r * (0.82 - p * 0.16);

        // Тело: мягкая заливка от макушки к нижней кромке
        const body = ctx.createLinearGradient(x, y - ch, x, y + ch * 0.5);
        body.addColorStop(0, SS.hsl(hue + 10, 82, 82, 0.34 * alpha));
        body.addColorStop(0.30, SS.hsl(hue + 25, 78, 68, 0.24 * alpha));
        body.addColorStop(0.70, SS.hsl(hue + 60, 72, 56, 0.14 * alpha));
        body.addColorStop(1, SS.hsl(hue + 90, 70, 52, 0.05 * alpha));
        ctx.fillStyle = body;
        ctx.beginPath();
        ctx.ellipse(x, y, cw, ch, 0, Math.PI, SS.TAU);
        // Нижняя кромка — волной с фестонами
        const lobes = 5;
        for (let k = 0; k <= lobes; k++) {
            const u = k / lobes;
            const px = x + cw - u * cw * 2;
            const dip = Math.sin(u * Math.PI) * ch * 0.30;
            ctx.quadraticCurveTo(px + cw / lobes, y + dip * 0.4, px, y + dip);
        }
        ctx.closePath();
        ctx.fill();

        // Кромка: тонкая линия + мягкое свечение под ней
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = SS.hsl(hue + 5, 92, 90, 0.34 * alpha);
        ctx.lineWidth = Math.max(0.7, r * 0.016);
        ctx.stroke();
        ctx.filter = 'blur(' + Math.round(3 * s.quality) + 'px)';
        ctx.strokeStyle = SS.hsl(hue + 2, 95, 82, 0.30 * alpha);
        ctx.lineWidth = Math.max(1.2, r * 0.055);
        ctx.stroke();
        ctx.filter = 'none';
        ctx.restore();

        // Внутренние радиальные каналы
        ctx.save();
        ctx.clip();
        for (let k = 0; k < 11; k++) {
            const u = (k + 0.5) / 11;
            const gx = x - cw + u * cw * 2;
            const gg = ctx.createLinearGradient(x, y - ch, gx, y);
            gg.addColorStop(0, SS.hsl(hue + 15, 90, 90, 0.16 * alpha));
            gg.addColorStop(1, SS.hsl(hue + 40, 80, 70, 0));
            ctx.strokeStyle = gg;
            ctx.lineWidth = r * 0.032;
            ctx.beginPath();
            ctx.moveTo(x + (u - 0.5) * r * 0.30, y - ch * 0.88);
            ctx.quadraticCurveTo(x + (u - 0.5) * cw * 1.5, y - ch * 0.35, gx, y + ch * 0.16);
            ctx.stroke();
        }

        // Тёмный ореол у основания — объём под куполом
        const under = ctx.createRadialGradient(x, y + ch * 0.05, 0, x, y + ch * 0.05, cw * 0.9);
        under.addColorStop(0, SS.hsl(hue + 190, 60, 12, 0.30 * alpha));
        under.addColorStop(0.6, SS.hsl(hue + 190, 60, 14, 0.10 * alpha));
        under.addColorStop(1, SS.hsl(hue + 190, 60, 16, 0));
        ctx.fillStyle = under;
        ctx.fillRect(x - cw, y - ch, cw * 2, ch * 1.5);
        ctx.restore();

        // Блик на макушке — свет сверху
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const hl = ctx.createRadialGradient(x - cw * 0.22, y - ch * 0.62, 0, x - cw * 0.22, y - ch * 0.62, cw * 0.85);
        hl.addColorStop(0, 'rgba(200,255,255,' + (0.34 * alpha).toFixed(3) + ')');
        hl.addColorStop(0.4, 'rgba(120,225,240,' + (0.14 * alpha).toFixed(3) + ')');
        hl.addColorStop(1, 'rgba(60,140,180,0)');
        ctx.fillStyle = hl;
        ctx.beginPath();
        ctx.ellipse(x - cw * 0.22, y - ch * 0.50, cw * 0.72, ch * 0.62, 0, 0, SS.TAU);
        ctx.fill();
        ctx.restore();

        ctx.restore();
    },

    drawHero(s) {
        const { ctx, t } = s;
        const j = s.hero;
        const p = this.pulse(j, t);
        const r = j.r0 * s.h * (0.90 + p * 0.20);
        const bob = Math.sin(t * 0.17) * s.h * 0.028;
        const x = s.w * (0.5 + Math.sin(t * 0.067) * 0.045);
        const y = s.h * j.y0 - p * s.h * 0.03 + bob;

        // Свечение-ореол вокруг купола до отрисовки тела
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const breathe = 0.65 + 0.35 * p;
        SS.glow(ctx, x, y - r * 0.15, r * 2.6, 'rgba(70,200,225,0.55)', 0.16 * breathe);
        SS.glow(ctx, x, y - r * 0.30, r * 1.35, 'rgba(150,240,250,0.55)', 0.16 * breathe);
        ctx.restore();

        this.drawJelly(s, x, y, r, j, p, false);

        // Светящиеся точки-ропалии по кромке купола
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let k = 0; k < 8; k++) {
            const u = k / 7;
            const ang = Math.PI + u * Math.PI;
            const px = x + Math.cos(ang) * r * 1.02;
            const py = y + Math.sin(ang) * r * 0.84;
            const tw = 0.45 + 0.55 * Math.sin(t * 1.6 + k * 0.9);
            SS.glow(ctx, px, py, r * 0.20, 'rgba(220,180,255,0.8)', 0.30 * tw);
            ctx.fillStyle = 'rgba(255,240,255,' + (0.55 * tw).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(px, py, Math.max(0.9, r * 0.018), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawPlankton(s) {
        const { ctx, w, h, t } = s;
        const TINTS = [
            'rgba(120,235,230,',
            'rgba(196,148,255,',
            'rgba(255,168,220,',
            'rgba(150,255,190,'
        ];
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.plankton.length; i++) {
            const p = s.plankton[i];
            p.y += p.vy * s.dt;
            p.x += (p.vx + Math.sin(t * 0.4 + p.phase) * 4) * s.dt;
            if (p.y < -8) { p.y = h + 8; p.x = s.random() * w; }
            if (p.x < -8) p.x = w + 8;
            if (p.x > w + 8) p.x = -8;

            const tw = 0.25 + 0.75 * Math.pow(0.5 + 0.5 * Math.sin(t * p.rate + p.phase), 2);
            const a = tw * 0.62;
            if (a < 0.03) continue;
            const col = TINTS[p.tint];
            ctx.fillStyle = col + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, SS.TAU);
            ctx.fill();
            if (p.r > 1.7) {
                SS.glow(ctx, p.x, p.y, p.r * 5.5, col + '0.55)', a * 0.34);
            }
        }
        ctx.restore();
    },

    drawBubbles(s) {
        const { ctx, w, h, t } = s;
        ctx.save();
        for (let i = 0; i < s.bubbles.length; i++) {
            const b = s.bubbles[i];
            b.y += b.vy * s.dt;
            b.x += Math.sin(t * 1.1 + b.phase) * 8 * s.dt;
            if (b.y < -20) { b.y = h + 20; b.x = s.random() * w; }
            const a = 0.10 + 0.14 * (0.5 + 0.5 * Math.sin(t * 2 + b.phase));
            ctx.strokeStyle = 'rgba(170,235,245,' + a.toFixed(3) + ')';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(b.x, b.y, b.r, 0, SS.TAU);
            ctx.stroke();
            ctx.fillStyle = 'rgba(210,250,255,' + (a * 0.5).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(b.x - b.r * 0.3, b.y - b.r * 0.3, Math.max(0.4, b.r * 0.32), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /** Поверхность воды вверху кадра: блики и рябь. */
    drawSurface(s) {
        const { ctx, w, h, t } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 26; i++) {
            const u = i / 25;
            const y = h * (0.01 + u * 0.10);
            const a = (0.10 - u * 0.09) * (0.5 + 0.5 * Math.sin(t * 0.8 + i * 1.3));
            if (a <= 0.004) continue;
            const ww = w * (0.2 + s.noise(i * 2.1, t * 0.2) * 0.7);
            const x = s.noise(i * 3.7, t * 0.15 + 2) * (w - ww);
            ctx.fillStyle = 'rgba(190,255,250,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.ellipse(x + ww * 0.5, y, ww * 0.5, h * 0.006, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
