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
/* Lightning — гроза над полем.
 *
 * Кадр никогда не пустой: тучи всё время ползут и подсвечиваются изнутри,
 * между разрядами по облакам пробегают слабые «ползущие» вспышки,
 * дождь идёт стеной.
 *
 * Слои (сзади вперёд):
 *   1. небо: градиент от почти чёрного вверху к свинцовому у горизонта
 *   2. тучи: три пласта одной fbm-текстуры, разной скорости и масштаба;
 *      тёмные тела + аддитивная подсветка объёма
 *   3. внутренние разряды в облаках — аддитивные пятна
 *   4. молния: ствол с фрактальным дроблением и ветвями, в offscreen-слое
 *      половинного разрешения; гало, средний слой, чёткое ядро
 *   5. земля: дальняя гряда, поле, силуэты деревьев, свет вспышки по траве
 *   6. дождь: три пласта по глубине, косой
 *   7. виньетка и зерно
 */
SS.start({
    title: 'Lightning',

    init(s) {
        s.random = SS.rng(31415);
        s.horizon = Math.round(s.h * 0.745);
        s.scale = SS.clamp(Math.min(s.w, s.h) / 720, 0.55, 2);

        // Слой молнии — половина разрешения: дешевле и мягче при растяжении
        s.bolt = document.createElement('canvas');
        s.bolt.width = Math.max(2, Math.round(s.w * 0.5));
        s.bolt.height = Math.max(2, Math.round(s.h * 0.5));
        s.boltCtx = s.bolt.getContext('2d');
        s.boltK = s.bolt.width / s.w;
        s.boltCtx.setTransform(s.boltK, 0, 0, s.boltK, 0, 0);

        this.buildClouds(s);
        this.buildGrain(s);
        this.buildGround(s);
        this.buildRain(s);

        s.bolts = [];
        s.inner = [];
        s.flashLevel = 0;
        s.nextStrike = 0.9;
        s.nextInner = 0.2;

        // Первый кадр — уже с молнией
        this.strike(s, s.w * 0.46, 1.0);
        s.bolts[0].age = 0.05;
        for (let i = 0; i < 6; i++) this.innerFlash(s, true, true);
        s.flashLevel = 1.0;
    },

    /* ---------------------------------------------------------------- */
    /* Предрасчёт                                                        */
    /* ---------------------------------------------------------------- */

    /** Одна fbm-текстура туч; три пласта масштабируют её по-разному. */
    buildClouds(s) {
        const cw = 512;
        const ch = 320;
        const cv = document.createElement('canvas');
        cv.width = cw;
        cv.height = ch;
        const g = cv.getContext('2d');
        const img = g.createImageData(cw, ch);
        const d = img.data;
        const noise = SS.makeNoise(60607);

        for (let y = 0; y < ch; y++) {
            const ny = y / ch;
            const edgeY = SS.smoothstep(Math.min(ny, 1 - ny) * 4.2);
            for (let x = 0; x < cw; x++) {
                const nx = x / cw;
                const n = noise.fbm(nx * 3.0, ny * 2.3 + 3.1, 6, 2.14, 0.56);
                const n2 = noise.fbm(nx * 7.6 + 5.5, ny * 6.0, 4, 2.3, 0.5);
                const n3 = noise(nx * 19 + 11, ny * 15);
                let v = (n - 0.38) * 2.3 + (n2 - 0.5) * 0.6 + (n3 - 0.5) * 0.14;
                v = SS.clamp(v, 0, 1);
                v = Math.pow(v, 1.2) * edgeY * SS.smoothstep(Math.min(nx, 1 - nx) * 6.5);

                const idx = (y * cw + x) * 4;
                // Тёмное тело тучи: почти чёрное с синим подтоном
                const body = 4 + v * 16;
                d[idx] = body;
                d[idx + 1] = body + 2 + v * 4;
                d[idx + 2] = body + 8 + v * 12;
                d[idx + 3] = Math.min(255, v * 300);
            }
        }
        g.putImageData(img, 0, 0);
        s.cloudTex = cv;

        // Тот же рельеф светлым — для аддитивной подсветки объёма
        const lit = document.createElement('canvas');
        lit.width = cw;
        lit.height = ch;
        const lg = lit.getContext('2d');
        const limg = lg.createImageData(cw, ch);
        const ld = limg.data;
        for (let i = 0; i < d.length; i += 4) {
            const v = d[i + 3] / 255;
            ld[i] = 70 + v * 90;
            ld[i + 1] = 84 + v * 96;
            ld[i + 2] = 130 + v * 110;
            ld[i + 3] = d[i + 3];
        }
        lg.putImageData(limg, 0, 0);
        s.cloudLit = lit;
    },

    buildGrain(s) {
        const size = 256;
        const cv = document.createElement('canvas');
        cv.width = size;
        cv.height = size;
        const g = cv.getContext('2d');
        const img = g.createImageData(size, size);
        const d = img.data;
        const rnd = SS.rng(2718);
        for (let i = 0; i < d.length; i += 4) {
            d[i] = 128 + (rnd() - 0.5) * 120;
            d[i + 1] = 128 + (rnd() - 0.5) * 120;
            d[i + 2] = 128 + (rnd() - 0.5) * 110;
            d[i + 3] = 255;
        }
        g.putImageData(img, 0, 0);
        s.grain = cv;
    },

    buildGround(s) {
        const noise = SS.makeNoise(5150);
        s.noise = noise;
        const step = 5;
        s.far = [];
        s.near = [];
        for (let x = 0; x <= s.w + step; x += step) {
            const n = noise.fbm(x * 0.0011, 3.3, 4, 2.05, 0.55);
            s.far.push({ x: x, y: s.horizon - Math.pow(n, 1.4) * s.h * 0.085 });
            const n2 = noise.fbm(x * 0.0030 + 7.7, 11.1, 4, 2.2, 0.5);
            s.near.push({ x: x, y: s.horizon + 3 - Math.pow(n2, 1.6) * s.h * 0.055 });
        }

        // Одинокие деревья на дальнем плане — дают точку опоры для глаза
        s.trees = [];
        const rnd = s.random;
        for (let i = 0; i < 9; i++) {
            s.trees.push({
                x: s.w * (0.04 + rnd() * 0.92),
                y: s.horizon + rnd() * s.h * 0.02,
                h: s.h * (0.06 + rnd() * 0.10),
                spread: 0.35 + rnd() * 0.35,
                lean: (rnd() - 0.5) * 0.25
            });
        }

        // Травинки на ближнем плане — их подсвечивает вспышка
        s.grass = [];
        for (let i = 0; i < 420; i++) {
            const gy = s.h * (0.80 + rnd() * 0.22);
            s.grass.push({
                x: rnd() * s.w,
                y: gy,
                h: (6 + rnd() * 26) * s.scale * (0.5 + (gy / s.h) * 0.8),
                bend: (rnd() - 0.5) * 0.7,
                phase: rnd() * SS.TAU
            });
        }
    },

    buildRain(s) {
        const rnd = s.random;
        // Три пласта: дальний мелкий, средний, ближний крупный и быстрый
        s.rainLayers = [
            { n: 300, len: 11, speed: 950, alpha: 0.10, width: 0.8 },
            { n: 170, len: 24, speed: 1600, alpha: 0.13, width: 1.1 },
            { n: 70, len: 44, speed: 2300, alpha: 0.15, width: 1.7 }
        ];
        for (let l = 0; l < s.rainLayers.length; l++) {
            const layer = s.rainLayers[l];
            layer.drops = [];
            for (let i = 0; i < layer.n; i++) {
                layer.drops.push({
                    x: rnd() * s.w * 1.25 - s.w * 0.12,
                    y: rnd() * s.h,
                    k: 0.7 + rnd() * 0.6
                });
            }
        }
    },

    /* ---------------------------------------------------------------- */
    /* События                                                           */
    /* ---------------------------------------------------------------- */

    /** Строит дерево молнии и кладёт отрезки в s.bolts. */
    strike(s, x, power) {
        const rnd = s.random;
        const segs = [];
        const startY = s.horizon * (0.03 + rnd() * 0.10);
        const endX = x + (rnd() - 0.5) * s.w * 0.18;
        const endY = s.horizon - rnd() * s.h * 0.02;

        // Ствол: ломаная с фрактальным смещением середины
        const chain = [{ x: x, y: startY }];
        this.subdivide(chain, x, startY, endX, endY, 0, 6, 8, rnd);

        for (let i = 0; i < chain.length - 1; i++) {
            segs.push({
                x1: chain[i].x, y1: chain[i].y,
                x2: chain[i + 1].x, y2: chain[i + 1].y,
                w: 1, a: 1
            });
        }

        // Ветви от середины ствола
        const branches = 3 + Math.floor(rnd() * 4);
        for (let b = 0; b < branches; b++) {
            const src = chain[Math.floor(chain.length * (0.15 + rnd() * 0.55))];
            const dir = rnd() > 0.5 ? 1 : -1;
            const blen = (0.12 + rnd() * 0.26) * s.h;
            const bx = src.x + dir * blen * (0.4 + rnd() * 0.7);
            const by = src.y + blen * (0.4 + rnd() * 0.8);
            const sub = [{ x: src.x, y: src.y }];
            this.subdivide(sub, src.x, src.y, bx, by, 0, 5, 6, rnd);
            for (let i = 0; i < sub.length - 1; i++) {
                segs.push({
                    x1: sub[i].x, y1: sub[i].y,
                    x2: sub[i + 1].x, y2: sub[i + 1].y,
                    w: 0.6, a: 0.75
                });
            }
            // Ветвь второго порядка
            if (rnd() > 0.45) {
                const s2 = sub[Math.floor(sub.length * 0.5)];
                const tx = s2.x + dir * blen * 0.55;
                const ty = s2.y + blen * 0.55;
                const sub2 = [{ x: s2.x, y: s2.y }];
                this.subdivide(sub2, s2.x, s2.y, tx, ty, 0, 4, 5, rnd);
                for (let i = 0; i < sub2.length - 1; i++) {
                    segs.push({
                        x1: sub2[i].x, y1: sub2[i].y,
                        x2: sub2[i + 1].x, y2: sub2[i + 1].y,
                        w: 0.4, a: 0.55
                    });
                }
            }
        }

        s.bolts.push({
            segs: segs,
            age: 0,
            life: 1,
            x: endX,
            y: endY,
            power: power
        });
        s.flashLevel = Math.min(1.5, s.flashLevel + 0.9 * power);
    },

    /** Рекурсивное дробление отрезка со случайным смещением середины. */
    subdivide(out, x1, y1, x2, y2, depth, maxDepth, rough, rnd) {
        if (depth >= maxDepth) {
            out.push({ x: x2, y: y2 });
            return;
        }
        const dx = x2 - x1;
        const dy = y2 - y1;
        // Смещение перпендикулярно отрезку; вместе с rough гаснет с глубиной
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        const jitter = (rnd() - 0.5) * len * 0.26 * (rough / 8);
        const mx = (x1 + x2) * 0.5 + nx * jitter;
        const my = (y1 + y2) * 0.5 + ny * jitter;
        this.subdivide(out, x1, y1, mx, my, depth + 1, maxDepth, rough * 0.74, rnd);
        this.subdivide(out, mx, my, x2, y2, depth + 1, maxDepth, rough * 0.74, rnd);
    },

    /** Слабая вспышка внутри туч — «ползущий» разряд. */
    innerFlash(s, instant, wide) {
        const rnd = s.random;
        s.inner.push({
            x: s.w * (0.05 + rnd() * 0.90),
            y: s.horizon * (0.02 + rnd() * 0.46),
            r: s.w * (wide ? 0.16 + rnd() * 0.26 : 0.07 + rnd() * 0.17),
            life: 1,
            life0: instant ? 0.9 + rnd() * 1.1 : 0.7 + rnd() * 0.8,
            hue: 232 + rnd() * 46
        });
    },

    /* ---------------------------------------------------------------- */
    /* Кадр                                                              */
    /* ---------------------------------------------------------------- */

    frame(s) {
        const { ctx, w, h, t } = s;
        const horizon = s.horizon;
        const breath = 0.5 + 0.5 * Math.sin(t * 0.21);

        this.update(s);

        /* 1. Небо */
        const sky = ctx.createLinearGradient(0, 0, 0, horizon);
        sky.addColorStop(0, '#06070e');
        sky.addColorStop(0.20, '#0a0d19');
        sky.addColorStop(0.45, '#121a2c');
        sky.addColorStop(0.70, '#1d2740');
        sky.addColorStop(0.88, '#2a3452');
        sky.addColorStop(1, '#3a4462');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, horizon + 1);

        /* 2. Тучи */
        this.drawClouds(s, t, breath);

        /* 3. Внутренние разряды */
        this.drawInner(s, t);

        /* 4. Молнии в offscreen */
        this.renderBolts(s);

        /* 5. Молнии на экран: гало → свечение → ядро */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(20 * s.quality) + 'px)';
        ctx.globalAlpha = 0.85;
        ctx.drawImage(s.bolt, 0, 0, s.bolt.width, s.bolt.height, 0, 0, w, h);
        ctx.filter = 'blur(' + Math.round(6 * s.quality) + 'px)';
        ctx.globalAlpha = 0.9;
        ctx.drawImage(s.bolt, 0, 0, s.bolt.width, s.bolt.height, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.drawImage(s.bolt, 0, 0, s.bolt.width, s.bolt.height, 0, 0, w, h);
        ctx.restore();

        /* 6. Земля */
        this.drawGround(s, t, breath);

        /* 7. Дождь */
        this.drawRain(s);

        /* 8. Общий свет вспышки на весь кадр */
        if (s.flashLevel > 0.01) {
            const f = Math.min(1, s.flashLevel);
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            const lit = ctx.createLinearGradient(0, 0, 0, h);
            lit.addColorStop(0, 'rgba(140,160,225,' + (f * 0.13).toFixed(3) + ')');
            lit.addColorStop(0.55, 'rgba(110,135,200,' + (f * 0.08).toFixed(3) + ')');
            lit.addColorStop(1, 'rgba(80,100,160,' + (f * 0.03).toFixed(3) + ')');
            ctx.fillStyle = lit;
            ctx.fillRect(0, 0, w, h);
            ctx.restore();
        }

        SS.vignette(ctx, w, h, 0.82);
        this.drawGrain(s, t);
    },

    update(s) {
        const dt = s.dt;

        // Молнии часто: каждые 1.2–2.6 с
        s.nextStrike -= dt;
        if (s.nextStrike <= 0) {
            s.nextStrike = 1.2 + s.random() * 1.4;
            const x = s.w * (0.08 + s.random() * 0.84);
            this.strike(s, x, 0.7 + s.random() * 0.5);
            // Иногда второй разряд рядом — «перестук»
            if (s.random() > 0.5) {
                this.strike(s, x + (s.random() - 0.5) * s.w * 0.28, 0.45 + s.random() * 0.3);
            }
        }

        // Ползущие разряды между молниями
        s.nextInner -= dt;
        if (s.nextInner <= 0) {
            s.nextInner = 0.28 + s.random() * 0.8;
            this.innerFlash(s, false, false);
        }

        for (let i = s.bolts.length - 1; i >= 0; i--) {
            const b = s.bolts[i];
            b.age += dt;
            // Импульс: ярко 70 мс, спад, второй всполох, послесвечение до 1 с
            const a = b.age;
            if (a < 0.07) b.life = 1;
            else if (a < 0.18) b.life = 0.30;
            else if (a < 0.26) b.life = 0.85;
            else b.life = Math.max(0, 0.62 * (1 - (a - 0.26) / 0.62));
            if (b.life <= 0.005) s.bolts.splice(i, 1);
        }

        for (let i = s.inner.length - 1; i >= 0; i--) {
            s.inner[i].life -= dt;
            if (s.inner[i].life <= 0) s.inner.splice(i, 1);
        }

        // Общий уровень света гаснет плавно, но не мгновенно
        s.flashLevel *= Math.exp(-dt * 5.2);
    },

    drawClouds(s, t, breath) {
        const { ctx, w, horizon } = s;
        const lit = Math.min(1, s.flashLevel * 0.75 + 0.10);

        const layers = [
            { y: -horizon * 0.16, hh: horizon * 0.86, speed: 4, span: w * 2.6, a: 0.92, litA: 0.26 },
            { y: -horizon * 0.04, hh: horizon * 0.76, speed: 9, span: w * 2.0, a: 0.80, litA: 0.34 },
            { y: horizon * 0.14, hh: horizon * 0.56, speed: 16, span: w * 1.7, a: 0.62, litA: 0.40 },
            { y: horizon * 0.30, hh: horizon * 0.40, speed: 26, span: w * 1.4, a: 0.45, litA: 0.46 }
        ];

        // Тёмные тела туч — обычный режим, чтобы силуэт был темнее неба
        for (let i = 0; i < layers.length; i++) {
            const L = layers[i];
            const drift = (t * L.speed * s.scale + i * 211) % L.span;
            ctx.globalAlpha = L.a;
            ctx.drawImage(s.cloudTex, -drift, L.y, L.span, L.hh);
            ctx.drawImage(s.cloudTex, L.span - drift, L.y, L.span, L.hh);
        }
        ctx.globalAlpha = 1;

        // Объём: тот же рельеф светлым, аддитивно
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < layers.length; i++) {
            const L = layers[i];
            const drift = (t * L.speed * s.scale + i * 211) % L.span;
            ctx.globalAlpha = L.litA * (0.35 + 0.65 * lit);
            ctx.drawImage(s.cloudLit, -drift, L.y, L.span, L.hh);
            ctx.drawImage(s.cloudLit, L.span - drift, L.y, L.span, L.hh);
        }
        ctx.globalAlpha = 1;

        // Зарево у горизонта — отсвет далёких разрядов
        const halo = ctx.createLinearGradient(0, horizon * 0.62, 0, horizon);
        halo.addColorStop(0, 'rgba(50,70,120,0)');
        halo.addColorStop(1, 'rgba(96,118,175,' + (0.16 + 0.06 * breath).toFixed(3) + ')');
        ctx.fillStyle = halo;
        ctx.fillRect(0, horizon * 0.62, w, horizon * 0.38);
        ctx.restore();
    },

    drawInner(s, t) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.inner.length; i++) {
            const f = s.inner[i];
            const a = SS.clamp(f.life / f.life0, 0, 1);
            // Ползущий разряд мерцает — он живой, а не просто пятно
            const flick = 0.7 + 0.3 * Math.sin(t * 15 + i * 3.3);
            SS.glow(ctx, f.x, f.y, f.r, SS.hsl(f.hue, 68, 60, 0.55), 0.22 * a * a * flick);
            SS.glow(ctx, f.x, f.y, f.r * 0.42, SS.hsl(f.hue + 18, 74, 76, 0.5), 0.18 * a * flick);
        }
        ctx.restore();
    },

    renderBolts(s) {
        const fx = s.boltCtx;
        fx.clearRect(0, 0, s.w, s.h);
        if (!s.bolts.length) return;

        fx.globalCompositeOperation = 'lighter';
        fx.lineCap = 'round';
        fx.lineJoin = 'round';

        for (let b = 0; b < s.bolts.length; b++) {
            const bolt = s.bolts[b];
            const k = bolt.life;
            if (k <= 0.01) continue;

            // Три прохода: фиолетовое гало, голубое свечение, белое ядро
            const passes = [
                { wide: 9, alpha: 0.16, color: 'rgba(120,140,255,' },
                { wide: 4.0, alpha: 0.42, color: 'rgba(185,205,255,' },
                { wide: 1.5, alpha: 1.00, color: 'rgba(250,252,255,' }
            ];
            for (let p = 0; p < passes.length; p++) {
                const ps = passes[p];
                for (let i = 0; i < bolt.segs.length; i++) {
                    const sg = bolt.segs[i];
                    const a = ps.alpha * sg.a * k;
                    if (a < 0.012) continue;
                    fx.strokeStyle = ps.color + a.toFixed(3) + ')';
                    fx.lineWidth = ps.wide * sg.w * (1 + 0.35 * s.scale);
                    fx.beginPath();
                    fx.moveTo(sg.x1, sg.y1);
                    fx.lineTo(sg.x2, sg.y2);
                    fx.stroke();
                }
            }

            // Точка удара — небольшой яркий ореол
            const halo = 0.5 * k;
            if (halo > 0.03) {
                const g = fx.createRadialGradient(bolt.x, bolt.y, 0, bolt.x, bolt.y, 70 * s.scale);
                g.addColorStop(0, 'rgba(220,232,255,' + halo.toFixed(3) + ')');
                g.addColorStop(0.4, 'rgba(130,160,255,' + (halo * 0.4).toFixed(3) + ')');
                g.addColorStop(1, 'rgba(90,110,220,0)');
                fx.fillStyle = g;
                fx.beginPath();
                fx.arc(bolt.x, bolt.y, 70 * s.scale, 0, SS.TAU);
                fx.fill();
            }
        }

        fx.globalCompositeOperation = 'source-over';
    },

    drawGround(s, t, breath) {
        const { ctx, w, h, horizon } = s;
        const f = Math.min(1, s.flashLevel);

        // Дальняя гряда
        ctx.beginPath();
        ctx.moveTo(0, horizon + 2);
        for (let i = 0; i < s.far.length; i++) ctx.lineTo(s.far[i].x, s.far[i].y);
        ctx.lineTo(w, horizon + 2);
        ctx.closePath();
        const farG = ctx.createLinearGradient(0, horizon - s.h * 0.10, 0, horizon + 2);
        farG.addColorStop(0, '#131b2a');
        farG.addColorStop(1, '#080c15');
        ctx.fillStyle = farG;
        ctx.fill();

        // Кромка гряды ловит свет
        ctx.strokeStyle = 'rgba(120,145,205,' + (0.10 + f * 0.35).toFixed(3) + ')';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        for (let i = 0; i < s.far.length; i++) {
            if (i === 0) ctx.moveTo(s.far[i].x, s.far[i].y);
            else ctx.lineTo(s.far[i].x, s.far[i].y);
        }
        ctx.stroke();

        // Поле
        const ground = ctx.createLinearGradient(0, horizon, 0, h);
        ground.addColorStop(0, '#0a1019');
        ground.addColorStop(0.30, '#060a12');
        ground.addColorStop(1, '#010308');
        ctx.fillStyle = ground;
        ctx.fillRect(0, horizon, w, h - horizon);

        // Деревья: тёмные силуэты с подсвеченной кромкой
        for (let i = 0; i < s.trees.length; i++) {
            const tr = s.trees[i];
            this.drawTree(s, tr, f);
        }

        // Ближний гребень с травой
        ctx.beginPath();
        ctx.moveTo(0, horizon + s.h * 0.02);
        for (let i = 0; i < s.near.length; i++) ctx.lineTo(s.near[i].x, s.near[i].y);
        ctx.lineTo(w, s.h);
        ctx.lineTo(0, s.h);
        ctx.closePath();
        const nearG = ctx.createLinearGradient(0, horizon, 0, h);
        nearG.addColorStop(0, '#05080f');
        nearG.addColorStop(1, '#000205');
        ctx.fillStyle = nearG;
        ctx.fill();

        // Трава: медленно качается, вспышка её подсвечивает
        ctx.save();
        ctx.lineCap = 'round';
        const sway = Math.sin(t * 0.9) * 0.35 + Math.sin(t * 2.7) * 0.12;
        for (let i = 0; i < s.grass.length; i++) {
            const gr = s.grass[i];
            const tilt = gr.bend * 0.5 + sway * 0.5;
            const a = 0.10 + f * (0.30 + 0.2 * (gr.y / h));
            ctx.strokeStyle = 'rgba(112,150,175,' + a.toFixed(3) + ')';
            ctx.lineWidth = 1.0;
            ctx.beginPath();
            ctx.moveTo(gr.x, gr.y);
            ctx.quadraticCurveTo(
                gr.x + tilt * gr.h * 0.6, gr.y - gr.h * 0.6,
                gr.x + tilt * gr.h, gr.y - gr.h
            );
            ctx.stroke();
        }
        ctx.restore();

        // Свет вспышки по земле
        if (f > 0.02) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            const lit = ctx.createLinearGradient(0, horizon, 0, h);
            lit.addColorStop(0, 'rgba(100,125,180,' + (f * 0.16).toFixed(3) + ')');
            lit.addColorStop(0.3, 'rgba(64,84,135,' + (f * 0.06).toFixed(3) + ')');
            lit.addColorStop(1, 'rgba(40,60,110,0)');
            ctx.fillStyle = lit;
            ctx.fillRect(0, horizon, w, h - horizon);
            ctx.restore();
        }

        // Туман над полем
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const fog = ctx.createLinearGradient(0, horizon - 4, 0, horizon + h * 0.11);
        fog.addColorStop(0, 'rgba(64,84,132,' + (0.18 + 0.05 * breath).toFixed(3) + ')');
        fog.addColorStop(1, 'rgba(40,55,95,0)');
        ctx.fillStyle = fog;
        ctx.fillRect(0, horizon - 4, w, h * 0.11);
        ctx.restore();
    },

    drawTree(s, tr, f) {
        const { ctx } = s;
        const topY = tr.y - tr.h;
        ctx.save();
        // Ствол
        ctx.strokeStyle = 'rgba(3,6,11,0.98)';
        ctx.lineWidth = Math.max(1.2, tr.h * 0.055);
        ctx.beginPath();
        ctx.moveTo(tr.x, tr.y);
        ctx.quadraticCurveTo(tr.x + tr.lean * tr.h * 0.3, tr.y - tr.h * 0.6, tr.x + tr.lean * tr.h * 0.6, topY);
        ctx.stroke();

        // Крона: несколько округлых сгустков
        ctx.fillStyle = 'rgba(2,5,10,0.97)';
        for (let i = 0; i < 5; i++) {
            const a = (i / 5) * SS.TAU + tr.x * 0.01;
            const cx = tr.x + tr.lean * tr.h * 0.5 + Math.cos(a) * tr.h * tr.spread * 0.6;
            const cy = topY + tr.h * 0.18 + Math.sin(a) * tr.h * tr.spread * 0.45;
            const r = tr.h * (0.22 + (i % 3) * 0.07);
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, SS.TAU);
            ctx.fill();
        }

        // Кромка кроны отвечает на вспышку
        if (f > 0.03) {
            ctx.globalCompositeOperation = 'lighter';
            ctx.strokeStyle = 'rgba(120,155,205,' + (f * 0.30).toFixed(3) + ')';
            ctx.lineWidth = 1.1;
            for (let i = 0; i < 5; i++) {
                const a = (i / 5) * SS.TAU + tr.x * 0.01;
                const cx = tr.x + tr.lean * tr.h * 0.5 + Math.cos(a) * tr.h * tr.spread * 0.6;
                const cy = topY + tr.h * 0.18 + Math.sin(a) * tr.h * tr.spread * 0.45;
                const r = tr.h * (0.22 + (i % 3) * 0.07);
                ctx.beginPath();
                ctx.arc(cx, cy, r, -Math.PI * 0.9, -Math.PI * 0.1);
                ctx.stroke();
            }
        }
        ctx.restore();
    },

    drawRain(s) {
        const { ctx, w, h } = s;
        const slant = 0.30;   // наклон: дождь косой
        const lit = 0.6 + Math.min(0.8, s.flashLevel * 0.7);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';

        for (let l = 0; l < s.rainLayers.length; l++) {
            const layer = s.rainLayers[l];
            ctx.strokeStyle = 'rgba(175,195,240,' + (layer.alpha * lit).toFixed(3) + ')';
            ctx.lineWidth = layer.width;
            ctx.beginPath();
            for (let i = 0; i < layer.drops.length; i++) {
                const d = layer.drops[i];
                d.y += layer.speed * d.k * s.dt;
                d.x -= layer.speed * d.k * slant * s.dt;
                if (d.y > h + 20) {
                    d.y = -20 - s.random() * h * 0.3;
                    d.x = s.random() * w * 1.25 - w * 0.12;
                }
                if (d.x < -20) d.x += w * 1.2;
                const len = layer.len * d.k;
                ctx.moveTo(d.x, d.y);
                ctx.lineTo(d.x - len * slant, d.y - len);
            }
            ctx.stroke();
        }
        ctx.restore();
    },

    drawGrain(s, t) {
        const { ctx, w, h } = s;
        const g = s.grain;
        const size = g.width;
        // Сдвиг тайла каждый кадр — статичное зерно читается как грязь
        const ox = (Math.sin(t * 91.7) * 0.5 + 0.5) * size;
        const oy = (Math.cos(t * 63.1) * 0.5 + 0.5) * size;
        ctx.save();
        ctx.globalCompositeOperation = 'overlay';
        ctx.globalAlpha = 0.75;
        ctx.translate(-ox, -oy);
        ctx.fillStyle = ctx.createPattern(g, 'repeat');
        ctx.fillRect(0, 0, w + size, h + size);
        ctx.restore();
    }
});
