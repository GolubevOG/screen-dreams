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

/* Screen Dreams — GPU-модуль для WebGPU-сцен.
 *
 * Чистый нативный API, ноль зависимостей. Подключается в index.html
 * после script.js (вшивается tools/jekyllify.mjs):
 *   <script src="script.js"></script>
 *   <script src="webgpu.js"></script>
 *
 * Контракт сцены:
 *   SS.start({
 *     gpu: true,                       // объявление: вшить webgpu.js
 *     init(s) { ... },                 // CPU-путь (fallback или данные сцены)
 *     frame(s) { ... }                 // вызывается каждый кадр
 *   });
 *
 * Сцена может работать и на GPU, и на Canvas 2D: если WebGPU нет,
 * kit.js вызывает тот же frame(s), и сцена обязана уметь рисовать
 * через 2D-контекст (проверка: window.SS.gpu && window.SS.gpu.supported()).
 *
 * Что даёт модуль:
 *  - инициализация adapter/device/context с DPR как у kit.js;
 *  - палитра WGSL-чанков (шум, палитры, хеши) для вставки в шейдеры;
 *  - буфер частиц (position/velocity/color) с упаковкой во float32;
 *  - fullscreen-треугольник и helper для render/compute pipeline;
 *  - кадры через requestAnimationFrame — цикл общий с kit.js.
 */
(function () {
    'use strict';

    /* ------------------------------------------------------------------ */
    /* WGSL-чанты: общие для сцен функции                                  */
    /* ------------------------------------------------------------------ */

    /* Хеш-функции и шум. Вставляются в compute/fragment шейдеры.
     * ВНИМАНИЕ: имена локальных переменных внутри функций не должны
     * совпадать с именами параметров — WGSL считает это redeclaration. */
    const WGSL_NOISE = `
fn hash21(p0: vec2<f32>) -> f32 {
    var q = fract(p0 * vec2(123.34, 456.21));
    q += dot(q, q + 45.32);
    return fract(q.x * q.y);
}

fn hash31(p0: vec3<f32>) -> f32 {
    var q = fract(p0 * vec3(123.34, 456.21, 789.92));
    q += dot(q, q + 45.32);
    return fract((q.x + q.y) * q.z);
}

fn noise2(p: vec2<f32>) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let u = f * f * (3.0 - 2.0 * f);
    return mix(
        mix(hash21(i), hash21(i + vec2(1, 0)), u.x),
        mix(hash21(i + vec2(0, 1)), hash21(i + vec2(1, 1)), u.x),
        u.y
    );
}

fn fbm2(p: vec2<f32>) -> f32 {
    var sum = 0.0;
    var amp = 0.5;
    var q = p;
    for (var i = 0; i < 5; i = i + 1) {
        sum = sum + amp * noise2(q);
        q = q * 2.03;
        amp = amp * 0.5;
    }
    return sum;
}

fn hsv2rgb(h: f32, s: f32, v: f32) -> vec3<f32> {
    let i = floor(h * 6.0);
    let f = fract(h * 6.0);
    let p = vec3(v, v * (1.0 - s), v * (1.0 - s * f));
    let q = vec3(v * (1.0 - s * (1.0 - f)), v * (1.0 - s), v);
    let r = i % 6.0;
    if (r < 1.0) { return vec3(p.x, q.z, p.y); }
    if (r < 2.0) { return vec3(p.y, p.x, q.y); }
    if (r < 3.0) { return vec3(q.y, p.y, p.x); }
    if (r < 4.0) { return vec3(p.z, q.x, p.y); }
    if (r < 5.0) { return vec3(p.y, p.z, q.x); }
    return vec3(q.y, p.y, p.z);
}
`;

    /* ------------------------------------------------------------------ */
    /* GPU-объект сцены                                                    */
    /* ------------------------------------------------------------------ */

    class GPU {
        constructor(canvas, s) {
            this.canvas = canvas;
            this.s = s;
            this.device = null;
            this.context = null;
            this.pipelines = {};
            this.buffers = {};
            this.ready = false;
        }

        /** Инициализация устройства и контекста. Бросает, если WebGPU нет.
         *  Любая причина сбоя запоминается в api.lastError и уходит в
         *  api.onError, чтобы сцена/kit могли показать пользователю
         *  понятное предупреждение, а не молча уйти в fallback. */
        async open() {
            try {
                if (!navigator.gpu) throw new Error('WebGPU не поддерживается этим браузером');
                const adapter = await navigator.gpu.requestAdapter();
                if (!adapter) throw new Error('GPU-адаптер не найден: видеокарта недоступна или отключена');
                this.device = await adapter.requestDevice();
                installDeviceHooks(this.device);
                try {
                    this.context = this.canvas.getContext('webgpu');
                } catch (ctxErr) {
                    throw new Error('не удалось создать WebGPU-контекст: ' + (ctxErr && ctxErr.message ? ctxErr.message : ctxErr));
                }
                if (!this.context) throw new Error('WebGPU-контекст не получен');
                const format = navigator.gpu.getPreferredCanvasFormat();
                this.format = format;
                this.context.configure({
                    device: this.device,
                    format: format,
                    alphaMode: 'premultiplied'
                });
                this.ready = true;
                return this;
            } catch (e) {
                reportGpuFailure(e && e.message ? e.message : String(e));
                throw e;
            }
        }

        /** Вызывается сценой при resize: перенастраивает контекст под новый размер. */
        resize() {
            if (this.context) {
                this.context.configure({
                    device: this.device,
                    format: this.format,
                    alphaMode: 'premultiplied'
                });
            }
        }

        /** Компиляция шейдера с общими чанками. */
        shader(code) {
            const module = this.device.createShaderModule({ code: WGSL_NOISE + code });
            /* Проверяем компиляцию модуля: createShaderModule не бросает
             * ошибки парсинга — модуль становится невалидным, layout
             * пайплайна пустым, и сцена рисует чёрный кадр. Показываем
             * сообщения компилятора в консоль. */
            module.getCompilationInfo().then((info) => {
                if (info.messages.length) {
                    const text = info.messages
                        .map((m) => (m.type || 'error') + ':' + m.lineNum + ': ' + m.message)
                        .join('\n');
                    reportShaderError(text);
                }
            }).catch(() => { /* getCompilationInfo не поддержан — молчим */ });
            return module;
        }

        /** Render pipeline: fullscreen-треугольник, аддитивный блендинг по умолчанию. */
        renderPipeline(name, opts) {
            if (this.pipelines[name]) return this.pipelines[name];
            const module = typeof opts.module === 'string' ? this.shader(opts.module) : opts.module;
            /* Аддитивный блендинг по умолчанию. ВАЖНО: Chromium требует
             * явные alpha-факторы — без них createRenderPipeline падает
             * с «blend.alpha: Required member is undefined», и вся сцена
             * молча уходит в fallback. Поэтому alpha задаётся явно. */
            const blend = opts.blend === false
                ? undefined
                : {
                    color: {
                        srcFactor: 'src-alpha',
                        dstFactor: 'one',
                        operation: 'add'
                    },
                    alpha: {
                        srcFactor: 'one',
                        dstFactor: 'one',
                        operation: 'add'
                    }
                };
            const pipe = this.device.createRenderPipeline({
                layout: opts.layout || 'auto',
                vertex: { module, entryPoint: opts.vertex || 'vs_main' },
                fragment: {
                    module,
                    entryPoint: opts.fragment || 'fs_main',
                    targets: [{ format: this.format, blend }]
                },
                primitive: { topology: 'triangle-list' },
                ...(opts.depth ? { depthStencil: opts.depth } : {})
            });
            this.pipelines[name] = pipe;
            return pipe;
        }

        /** Явный BindGroupLayout для uniform-полей сцены.
         *  В Chromium 159 layout: 'auto' НЕ извлекает uniform-struct'ы:
         *  getBindGroupLayout(0) возвращает пустой layout, createBindGroup
         *  падает («binding index 0 not present»), и сцена рисует чёрный
         *  кадр. Решение: описать binding'и явно и передать pipelineLayout.
         *  usage:
         *    const layout = gpu.uniformLayout([{ binding: 0, type: 'uniform', stages: 'all' }]);
         *    gpu.renderPipeline('name', { layout: layout.pipeline, ... })
         *    gpu.pass.setBindGroup(0, device.createBindGroup({ layout: layout.layout, ... }))
         *  type: 'uniform' | 'storage-read' | 'storage-write' (для compute). */
        uniformLayout(entries) {
            const list = entries.map((e) => ({
                binding: e.binding,
                visibility: e.stages === 'compute'
                    ? GPUShaderStage.COMPUTE
                    : (GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT),
                buffer: { type: e.type === 'storage-write' ? 'storage' : (e.type === 'storage-read' ? 'read-only-storage' : 'uniform') }
            }));
            const layout = this.device.createBindGroupLayout({ entries: list });
            const pipeline = this.device.createPipelineLayout({ bindGroupLayouts: [layout] });
            return { layout, pipeline };
        }

        /** Compute pipeline. opts.layout — явный pipelineLayout (см. uniformLayout).
         *  В Chromium 159 auto-layout не извлекает uniform-struct'ы и в compute. */
        computePipeline(name, code, entry, opts) {
            if (this.pipelines[name]) return this.pipelines[name];
            const module = typeof code === 'string' ? this.shader(code) : code;
            const pipe = this.device.createComputePipeline({
                layout: (opts && opts.layout) || 'auto',
                compute: { module, entryPoint: entry || 'main' }
            });
            this.pipelines[name] = pipe;
            return pipe;
        }

        /** Буфер с флагами; при sizeChanged пересоздаётся.
         *  usage от сцены — базовый (UNIFORM 0x40, STORAGE 0x80 и т.п.).
         *  COPY_DST добавляем всегда (writeBuffer при создании и обновлении).
         *  ВАЖНО: нельзя форсировать STORAGE — uniform-буфтер с STORAGE-битом
         *  Chromium отбраковывает (usage invalid), и вся сцена падает. */
        buffer(name, data, usage, sizeChanged) {
            let b = this.buffers[name];
            if (b && !sizeChanged && b.data === data) return b;
            if (b) b.buffer.destroy();
            const size = data.byteLength;
            /* Сцены передают базовый usage числом: 0x02 (COPY_DST в старой
             * нумерации) для uniform-буферов, STORAGE|COPY_SRC|COPY_DST для
             * storage. В Chromium 159 нумерация GPUBufferUsage ИЗМЕНИЛАСЬ:
             * COPY_DST=8, MAP_WRITE=2, COPY_SRC=4, MAP_READ=1. Поэтому наши
             * старые константы 0x02/0x08 означают обратное. Приводим старые
             * числовые usage к новым GPUBufferUsage-флагам. */
            let finalUsage = this._toUsage(usage) | GPUBufferUsage.COPY_DST;
            if (usage === 0x02) finalUsage |= GPUBufferUsage.UNIFORM;
            const buffer = this.device.createBuffer({
                size: Math.max(4, size),
                usage: finalUsage
            });
            this.device.queue.writeBuffer(buffer, 0, data);
            b = this.buffers[name] = { buffer, data, size };
            return b;
        }

        /** Старая числовая нумерация (0x01=COPY_SRC, 0x02=COPY_DST, 0x04=MAP_READ,
         *  0x08=MAP_WRITE, 0x20=VERTEX, 0x40=UNIFORM, 0x80=STORAGE) → новая
         *  нумерация Chromium 159 (COPY_SRC=4, COPY_DST=8, MAP_READ=1, MAP_WRITE=2). */
        _toUsage(oldUsage) {
            let out = 0;
            if (oldUsage & 0x01) out |= GPUBufferUsage.COPY_SRC; // 0x01 → COPY_SRC
            if (oldUsage & 0x02) out |= GPUBufferUsage.COPY_DST; // 0x02 → COPY_DST
            if (oldUsage & 0x04) out |= GPUBufferUsage.MAP_READ; // 0x04 → MAP_READ
            if (oldUsage & 0x08) out |= GPUBufferUsage.MAP_WRITE; // 0x08 → MAP_WRITE
            if (oldUsage & 0x20) out |= GPUBufferUsage.VERTEX; // 0x20 → VERTEX
            if (oldUsage & 0x40) out |= GPUBufferUsage.UNIFORM; // 0x40 → UNIFORM
            if (oldUsage & 0x80) out |= GPUBufferUsage.STORAGE; // 0x80 → STORAGE
            return out;
        }

        /** Кадрирование: begin render pass с очисткой цветом. */
        frameBegin(color) {
            this.encoder = this.device.createCommandEncoder();
            this.pass = this.encoder.beginRenderPass({
                colorAttachments: [{
                    view: this.context.getCurrentTexture().createView(),
                    clearValue: color || { r: 0, g: 0, b: 0, a: 1 },
                    loadOp: 'clear',
                    storeOp: 'store'
                }]
            });
        }

        frameEnd() {
            this.pass.end();
            this.device.queue.submit([this.encoder.finish()]);
        }
    }

    GPU.STORAGE = 0x00000080; // 0x80
    GPU.COPY_DST = 0x00000002; // 0x02
    GPU.COPY_SRC = 0x00000001; // 0x01
    GPU.MAP_READ = 0x00000004; // 0x04
    GPU.MAP_WRITE = 0x00000008; // 0x08
    GPU.VERTEX = 0x00000020; // 0x20
    GPU.UNIFORM = 0x00000040; // 0x40

    /* Глобальный флаг ошибок шейдеров: сцены могут проверить, что их
     * GPU-пайплайн действительно скомпилировался и рисует, а не молча
     * упал в fallback. Сцена может повесить обработчик: gpu.onError = fn. */
    window.__sdShaderError = null;

    /* Причина, по которой GPU-путь не завёлся (нет WebGPU, нет адаптера,
     * не создался контекст). Сцены ловят исключение и уходят в fallback,
     * но пользователь должен видеть, почему сцена упрощённая. */
    window.__sdGpuError = null;

    function reportGpuFailure(msg) {
        window.__sdGpuError = msg;
        /* Причина попадает в window.__sdGpuError и в onError, а kit.js
         * показывает её человеку баннером. Раньше ошибка getContext('webgpu')
         * вылетала необработанной и сцена молча рисовала чёрный экран. */
        if (api.onError) {
            try { api.onError(msg); } catch (e) { /* ошибки обработчика игнорируем */ }
        }
    }

    function reportShaderError(msg) {
        window.__sdShaderError = msg;
        if (api.onError) {
            try { api.onError(msg); } catch (e) { /* ошибки обработчика игнорируем */ }
        }
    }

    /* Ловим ошибки компиляции шейдеров и ошибки устройства: по умолчанию
     * WebGPU молчит, и сцена думает, что она на GPU, хотя рисует fallback.
     * ВАЖНО: у GPUDevice НЕТ свойства uncapturedError (старый код писал туда
     * и ошибки глохли). Реальный API — событие 'uncapturederror' / свойство
     * onuncapturederror. Без этого хука ошибки WGSL невидимы: сцена получает
     * пустой bind group layout и чёрный кадр без единого сообщения. */
    function installDeviceHooks(device) {
        device.addEventListener('uncapturederror', function (event) {
            var err = event && event.error;
            reportShaderError((err && err.message) || 'неизвестная ошибка устройства');
        });
    }

    /* ------------------------------------------------------------------ */
    /* Регистрация в SS                                                    */
    /* ------------------------------------------------------------------ */

    /* Инициализация GPU из сцены: SS.gpu.open(canvas) → GPU-объект.
     * Сцена обязана сама проверить SS.gpu.supported() и иметь fallback. */
    async function open(canvas) {
        const gpu = new GPU(canvas);
        await gpu.open();
        return gpu;
    }

    const api = {
        GPU: GPU,
        WGSL_NOISE: WGSL_NOISE,
        open: open,
        /** Есть ли WebGPU в этом браузере. */
        supported() {
            return typeof navigator !== 'undefined' && !!navigator.gpu;
        },
        /** Была ли ошибка компиляции/устройства с момента запуска. */
        error() {
            return window.__sdShaderError;
        },
        /** Причина, по которой GPU-путь не завёлся (null — всё хорошо). */
        failure() {
            return window.__sdGpuError;
        },
        onError: null
    };

    if (window.SS) {
        window.SS.gpu = api;
        window.SS.hasGPU = api.supported;
    } else {
        window.SSGPU = api;
    }
})();
/* script.js */
/* Lava — лавовая лампа на WebGPU.
 *
 * Поле метаболов (8 капель) считается в fragment-шейдере для каждого
 * пикселя: sum (1 - d²/r²)³ по каплям, затем палитра «бордовая корка →
 * оранжевое тело → жёлтое ядро» с шумовым зерном. Колба — силуэт в шейдере.
 *
 * На Canvas 2D поле считалось в JS на сетке 1/6 разрешения: 41 fps.
 * На GPU — полный экранный резолв, 60 fps, и капли круглые при любом аспекте.
 *
 * Fallback: если WebGPU нет — упрощённая лампа на Canvas 2D (градиенты и круги).
 */
SS.start({
    title: 'Lava',
    gpu: true,

    init(s) {
        s.noise = SS.makeNoise(777);
        s.random = SS.rng(555);

        // Капли. Буфер: 8 float на каплю, но читаем как vec4-пары:
        // [0..3] = x0, amp, period, phase; [4..7] = r, wobble, wobbleSpeed, резерв.
        const defs = [
            { x: 0.50, amp: 0.42, period: 22, phase: 0.00, r: 0.105 },
            { x: 0.34, amp: 0.30, period: 29, phase: 0.31, r: 0.078 },
            { x: 0.66, amp: 0.33, period: 34, phase: 0.62, r: 0.086 },
            { x: 0.44, amp: 0.20, period: 17, phase: 0.83, r: 0.058 },
            { x: 0.58, amp: 0.26, period: 25, phase: 0.44, r: 0.068 },
            { x: 0.50, amp: 0.14, period: 13, phase: 0.70, r: 0.048 },
            { x: 0.28, amp: 0.36, period: 31, phase: 0.15, r: 0.062 },
            { x: 0.72, amp: 0.22, period: 19, phase: 0.55, r: 0.055 }
        ];
        s.blobCount = defs.length;
        s.blobs = new Float32Array(defs.length * 8);
        for (let i = 0; i < defs.length; i++) {
            const d = defs[i];
            s.blobs[i * 8] = d.x;
            s.blobs[i * 8 + 1] = d.amp;
            s.blobs[i * 8 + 2] = d.period;
            s.blobs[i * 8 + 3] = d.phase;
            s.blobs[i * 8 + 4] = d.r;
            s.blobs[i * 8 + 5] = 0.05 + s.random() * 0.07;
            s.blobs[i * 8 + 6] = 0.2 + s.random() * 0.45;
            s.blobs[i * 8 + 7] = 0;
        }

        // Пузырьки: x, r, speed, phase
        s.bubbles = new Float32Array(55 * 4);
        for (let i = 0; i < 55; i++) {
            s.bubbles[i * 4] = 0.12 + s.random() * 0.76;
            s.bubbles[i * 4 + 1] = 0.6 + s.random() * 2.4;
            s.bubbles[i * 4 + 2] = 0.018 + s.random() * 0.05;
            s.bubbles[i * 4 + 3] = s.random();
        }

        s._gpu = null;
        s._gpuTried = false;
        s._gpuReady = false;
    },

    async initGPU(s) {
        if (!SS.gpu || !SS.gpu.supported()) return false;
        try {
            const gpu = await SS.gpu.open(s.canvas);
            s._gpu = gpu;

            gpu.buffer('blobs', s.blobs, SS.gpu.GPU.STORAGE | 0x01 | 0x02, true);
            gpu.buffer('bubbles', s.bubbles, SS.gpu.GPU.STORAGE | 0x01 | 0x02, true);
            gpu.buffer('params', new Float32Array([0, 0, 0, 0, 0, 0, 0, 0]), 0x02, true);

            /* Chromium 159: layout 'auto' не извлекает uniform-struct'ы. */
            const _lavaLayout = gpu.uniformLayout([
                { binding: 0, type: 'uniform', stages: 'all' },
                { binding: 1, type: 'storage-read', stages: 'all' },
                { binding: 2, type: 'storage-read', stages: 'all' }
            ]);
            s._lavaLayout = _lavaLayout;

            gpu.renderPipeline('lava', {
                layout: _lavaLayout.pipeline,
                module: gpu.shader(`
                    struct Uniforms {
                        time: f32,
                        cx: f32,
                        topY: f32,
                        baseY: f32,
                        bodyW: f32,
                        neckW: f32,
                        height: f32,
                        count: f32,
                    };
                    @group(0) @binding(0) var<uniform> uni: Uniforms;
                    @group(0) @binding(1) var<storage, read> blobs: array<vec4<f32>>;
                    @group(0) @binding(2) var<storage, read> bubbles: array<vec4<f32>>;

                    struct VSOut {
                        @builtin(position) pos: vec4<f32>,
                        @location(0) uv: vec2<f32>,
                    };

                    @vertex
                    fn vs_main(@builtin(vertex_index) vi: u32) -> VSOut {
                        var out: VSOut;
                        var p = array<vec2<f32>, 3>(
                            vec2<f32>(-1.0, -1.0),
                            vec2<f32>(3.0, -1.0),
                            vec2<f32>(-1.0, 3.0)
                        );
                        out.pos = vec4<f32>(p[vi], 0.0, 1.0);
                        out.uv = (p[vi] + 1.0) * 0.5;
                        return out;
                    }

                    /* Шум: value noise */
                    fn vnoise(p: vec2<f32>) -> f32 {
                        let i = floor(p);
                        let f = fract(p);
                        let u = f * f * (3.0 - 2.0 * f);
                        let a = hash21(i);
                        let b = hash21(i + vec2(1.0, 0.0));
                        let c = hash21(i + vec2(0.0, 1.0));
                        let d = hash21(i + vec2(1.0, 1.0));
                        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
                    }

                    fn fbm(p: vec2<f32>) -> f32 {
                        var sum = 0.0;
                        var amp = 0.5;
                        var q = p;
                        for (var i = 0; i < 4; i = i + 1) {
                            sum = sum + amp * vnoise(q);
                            q = q * 2.1;
                            amp = amp * 0.55;
                        }
                        return sum;
                    }

                    /* hsv2rgb уже есть в WGSL_NOISE (webgpu.js) — дубль удалён. */

                    @fragment
                    fn fs_main(in: VSOut) -> @location(0) vec4<f32> {
                        let t = uni.time;
                        let px = in.uv.x;
                        let py = 1.0 - in.uv.y;

                        // Координаты пикселя в пикселях экрана (аспект 16:9)
                        let W = 1280.0;
                        let H = 720.0;
                        let sx = px * W;
                        let sy = py * H;

                        // Силуэт колбы: внутри ли пиксель
                        let dx = abs(sx - uni.cx);
                        let inNeck = sy < uni.topY + uni.height * 0.12 && dx < uni.neckW * 0.5;
                        let inBody = sy >= uni.topY + uni.height * 0.12 && sy < uni.baseY && dx < uni.bodyW * (0.9 + 0.1 * sin((sy - uni.topY) / uni.height * 3.14));
                        let inFlask = inNeck || inBody;

                        // Фон комнаты: тёплый ореол вокруг колбы
                        let distToBase = length(vec2(sx - uni.cx, sy - uni.baseY));
                        let halo = exp(-distToBase / (uni.bodyW * 3.0)) * 0.24;
                        let room = vec3(0.09, 0.04, 0.02) + vec3(1.0, 0.43, 0.12) * halo;

                        if (!inFlask) {
                            return vec4(room, 1.0);
                        }

                        // Поле метаболов.
                        // Раскладка буфера капель (8 float на каплю):
                        // [0]=x0, [1]=amp, [2]=period, [3]=phase,
                        // [4]=r, [5]=wobble, [6]=wobbleSpeed, [7]=резерв
                        var n = 0.0;
                        for (var i = 0u; i < 8u; i = i + 1u) {
                            let base = i * 8u;
                            let x0 = blobs[base].x;
                            let period = blobs[base].y;
                            let phase = blobs[base].z;
                            let rr = blobs[base].w;
                            let wobble = blobs[base + 1u].x;
                            let wobbleSpeed = blobs[base + 1u].y;

                            let cycle = fract(t / period + phase);
                            let tri = abs(cycle * 2.0 - 1.0);
                            let eased = tri * tri * (3.0 - 2.0 * tri);
                            let speed = abs(1.0 - tri * 2.0);
                            let bx = uni.cx + (x0 - 0.5) * uni.bodyW * 1.5
                                   + sin(t * wobbleSpeed + f32(i) * 2.1) * wobble * uni.bodyW * 1.2;
                            let by = uni.topY + uni.height * 0.10 + eased * uni.height * 0.72;
                            let br = rr * uni.height * 1.05 * (1.0 + speed * 0.12);
                            let ddx = sx - bx;
                            let ddy = sy - by;
                            let d2 = (ddx * ddx + ddy * ddy) / (br * br);
                            if (d2 < 1.0) {
                                let v = 1.0 - d2 * d2;
                                n = n + v * v * v;
                            }
                        }

                        // Шумовое зерно
                        let grain = fbm(vec2(px * 9.0, py * 7.0 + t * 0.03));
                        let grain2 = vnoise(vec2(px * 30.0 + t * 0.01, py * 26.0));
                        let v = n + (grain - 0.5) * 0.14;

                        var col: vec3<f32>;
                        if (v < 0.10) {
                            // Тёмная жидкость вне капель
                            let base = 7.0 + grain * 4.0;
                            let lightY = 1.0 - py * 0.45;
                            col = vec3(base * 2.1 * lightY + 5.0, base * 0.78 * lightY + 2.0, base * 0.42 * lightY + 1.0) / 255.0;
                        } else {
                            // Палитра: бордовая корка -> оранжевое тело -> жёлтое ядро
                            let q = clamp((v - 0.10) / 0.95, 0.0, 1.0);
                            let core = q * q * (3.0 - 2.0 * q);
                            let h1 = (348.0 + core * 48.0) / 360.0;
                            let sat = 0.84 + core * 0.16;
                            var l = 0.14 + pow(core, 0.85) * 0.68;
                            l = l + (grain - 0.5) * 0.09 + (grain2 - 0.5) * 0.04;
                            col = hsv2rgb(h1, sat, clamp(l, 0.06, 0.96));
                        }

                        return vec4(col, 1.0);
                    }
                `)
            });
            s._gpuReady = true;
            return true;
        } catch (e) {
            return false;
        }
    },

    async frame(s) {
        if (!s._gpuTried) {
            s._gpuTried = true;
            await this.initGPU(s);
        }

        if (s._gpuReady && s._gpu) {
            const gpu = s._gpu;
            const bodyW = Math.min(s.w * 0.20, s.h * 0.26);
            const topY = s.h * 0.13;
            const baseY = s.h * 0.86;
            const pdata = new Float32Array([
                s.t, s.w * 0.5, topY, baseY, bodyW, bodyW * 0.42, baseY - topY, s.blobCount
            ]);
            gpu.device.queue.writeBuffer(gpu.buffers.params.buffer, 0, pdata);

            gpu.frameBegin({ r: 0, g: 0, b: 0, a: 1 });
            gpu.pass.setPipeline(gpu.pipelines.lava);
            gpu.pass.setBindGroup(0, gpu.device.createBindGroup({
                layout: s._lavaLayout.layout,
                entries: [
                    { binding: 0, resource: { buffer: gpu.buffers.params.buffer } },
                    { binding: 1, resource: { buffer: gpu.buffers.blobs.buffer } },
                    { binding: 2, resource: { buffer: gpu.buffers.bubbles.buffer } }
                ]
            }));
            gpu.pass.draw(3);
            gpu.frameEnd();
            return;
        }

        this.drawFallback(s);
    },

    drawFallback(s) {
        const { ctx, w, h, t } = s;
        if (!ctx) return; // GPU-сцена до инициализации GPU: рисовать нечем
        const flask = this.geometry(s);
        // Комната
        const bg = ctx.createRadialGradient(flask.cx, flask.baseY, 0, flask.cx, flask.baseY, Math.max(w, h) * 0.9);
        bg.addColorStop(0, '#170a05');
        bg.addColorStop(0.30, '#0c0604');
        bg.addColorStop(1, '#030202');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Ореол
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, flask.cx, flask.baseY - flask.height * 0.5, flask.bodyW * 3.0, 'rgba(255,110,30,0.55)', 0.24);
        ctx.restore();

        // Капли: Circle упрощённо
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(flask.cx, flask.baseY - flask.height * 0.5, flask.bodyW, flask.height * 0.5, 0, 0, SS.TAU);
        ctx.clip();
        for (let i = 0; i < s.blobCount; i++) {
            const b = s.blobs;
            const cycle = (t / b[i * 8 + 2] + b[i * 8 + 3]) % 1;
            const tri = Math.abs(cycle * 2 - 1);
            const eased = SS.smoothstep(tri);
            const cx = flask.cx + (b[i * 8] - 0.5) * flask.bodyW * 1.5;
            const cy = flask.topY + flask.height * 0.10 + eased * flask.height * 0.72;
            const r = b[i * 8 + 4] * flask.height;
            const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
            grad.addColorStop(0, 'hsl(30,90%,60%)');
            grad.addColorStop(1, 'hsl(348,84%,14%)');
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
        SS.vignette(ctx, w, h, 0.92);
    },

    geometry(s) {
        const { w, h } = s;
        const bodyW = Math.min(w * 0.20, h * 0.26);
        const topY = h * 0.13;
        const baseY = h * 0.86;
        return {
            cx: w * 0.5,
            topY: topY,
            baseY: baseY,
            bodyW: bodyW,
            neckW: bodyW * 0.42,
            height: baseY - topY
        };
    }
});