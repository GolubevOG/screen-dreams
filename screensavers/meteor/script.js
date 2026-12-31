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
/* Meteor — метеорный поток над ночным лесом.
 *
 * Небо держится на трёх опорах. Первое — Млечный Путь: полоса плотного
 * звёздного тумана по диагонали. Второе — слои звёзд разной яркости:
 * тысячи слабых точек, сотни средних, десяток ярких с перекрестьем.
 * Третье — сами метеоры: они не «летят точка с хвостом», а вспыхивают
 * при входе в атмосферу, ярче всего в середине пути, и гаснут.
 *
 * Метеор живёт по параметру prog 0..1: голова движется по прямой с
 * ускорением, хвост — затухающий след из прошлых позиций. Яркость
 * считается по кривой вспышки, поэтому метеор не просто «едет», а
 * именно сгорает.
 *
 * Слои: градиент неба → Млечный Путь → звёзды → метеоры → силуэт леса →
 * виньетка.
 */
SS.start({
    title: 'Meteor',

    init(s) {
        s.random = SS.rng(20320);
        s.noise = SS.makeNoise(451);

        s.stars = [];
        s.brightStars = [];
        s.meteors = [];
        s.spawnTimer = 0.4;

        s._w = 0;
        s._h = 0;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.stars.length) return;
        s._w = w;
        s._h = h;

        const r = s.random;

        /* Млечный Путь: полоса по диагонали. Плотность звёзд резко
         * возрастает у её центральной линии. */
        s.milky = {
            ax: -w * 0.15, ay: h * 0.92,
            bx: w * 1.15, by: h * 0.06,
            width: Math.min(w, h) * 0.30
        };

        /* Слабые звёзды: много, они дают фактуру неба */
        s.stars = [];
        const faintCount = Math.round((w * h) / 2200);
        for (let i = 0; i < faintCount; i++) {
            const x = r() * w;
            const y = r() * h * 0.96;
            /* Насколько точка близка к оси Млечного Пути (0..1) */
            const d = this.milkyDist(s, x, y);
            const inBand = Math.exp(-d * d * 3.2);
            /* В полосе звёзд больше, вне её — реже */
            if (r() > 0.24 + inBand * 0.76) continue;
            s.stars.push({
                x: x,
                y: y,
                r: 0.4 + r() * 0.8,
                base: 0.18 + r() * 0.45 + inBand * 0.22,
                phase: r() * SS.TAU,
                speed: 0.25 + r() * 1.1,
                hue: 205 + r() * 40
            });
        }

        /* Яркие звёзды: их немного, каждая с перекрестьем */
        s.brightStars = [];
        for (let i = 0; i < 26; i++) {
            const x = r() * w;
            const y = r() * h * 0.92;
            s.brightStars.push({
                x: x,
                y: y,
                r: 0.9 + r() * 1.5,
                base: 0.55 + r() * 0.4,
                phase: r() * SS.TAU,
                speed: 0.4 + r() * 0.9,
                hue: 200 + r() * 45
            });
        }

        /* Лес: два ряда елей. Дальний — мелкий и светлее, ближний —
         * крупный и чёрный. Два ряда дают глубину. */
        s.trees = [];
        const rows = [
            { yOff: 0.030, scale: 0.55, seed: 0.60 },
            { yOff: 0.0, scale: 1.0, seed: 0.35 }
        ];
        for (let ri = 0; ri < rows.length; ri++) {
            const row = rows[ri];
            let x = -w * 0.03;
            while (x < w * 1.03) {
                const baseH = h * (ri === 0 ? 0.085 : 0.15);
                const treeH = baseH * (0.72 + r() * 0.62);
                s.trees.push({
                    x: x,
                    h: treeH,
                    w: treeH * (0.30 + r() * 0.20),
                    tiers: 3 + Math.floor(r() * 2),
                    lean: (r() - 0.5) * 0.09,
                    row: ri,
                    yOff: h * row.yOff
                });
                x += treeH * (ri === 0 ? 0.26 + r() * 0.20 : 0.20 + r() * 0.22);
            }
        }

        /* Кэш неба: Млечный Путь рисуем один раз в offscreen и только
         * переносим. Раньше полоса собиралась из линий за кадр и её края
         * резались в прямоугольник. */
        s.skyLayer = null;
        this.buildSky(s);
    },

    /** Мягкая полоса Млечного Пути: пятна в низком разрешении + растяжка. */
    buildSky(s) {
        const { w, h } = s;
        const m = s.milky;

        /* Рисуем в уменьшенном масштабе, затем растягиваем на полный.
         * Двумерная интерполяция при растяжении размывает градиенты и
         * убирает сетку ступенек, которая появлялась при наложении
         * сотен полупрозрачных пятен в полном разрешении. */
        const small = document.createElement('canvas');
        small.width = Math.max(2, Math.round(w * 0.34));
        small.height = Math.max(2, Math.round(h * 0.34));
        const g = small.getContext('2d');
        const sc = small.width / w;
        g.scale(sc, sc);

        const cv = document.createElement('canvas');
        cv.width = Math.max(2, Math.round(w));
        cv.height = Math.max(2, Math.round(h));
        const out = cv.getContext('2d');

        const r = s.random;
        const dx = m.bx - m.ax;
        const dy = m.by - m.ay;
        const ang = Math.atan2(dy, dx);

        g.save();
        g.globalCompositeOperation = 'lighter';

        /* Пятна вдоль оси: каждое — мягкий эллипс, растянутый вдоль
         * полосы. Сумма сотни пятен даёт клочковатую, неровную полосу
         * без видимых границ. */
        const blobs = 240;
        for (let i = 0; i < blobs; i++) {
            const tt = r();
            const cx = m.ax + dx * tt + (r() - 0.5) * m.width * 0.9;
            const cy = m.ay + dy * tt + (r() - 0.5) * m.width * 0.9;

            /* Ближе к оси — плотнее */
            const dist = this.milkyDist(s, cx, cy);
            const wgt = Math.exp(-dist * dist * 2.6);

            const radius = m.width * (0.22 + r() * 0.45);
            const a = (0.012 + r() * 0.020) * (0.25 + wgt);

            const grad = g.createRadialGradient(cx, cy, 0, cx, cy, radius);
            grad.addColorStop(0, 'rgba(150,180,235,' + a.toFixed(4) + ')');
            grad.addColorStop(0.45, 'rgba(120,150,215,' + (a * 0.55).toFixed(4) + ')');
            grad.addColorStop(1, 'rgba(90,120,190,0)');
            g.fillStyle = grad;
            g.beginPath();
            g.ellipse(cx, cy, radius * 1.6, radius * 0.8, ang, 0, SS.TAU);
            g.fill();
        }

        /* Тёмные пылевые прожилки — короткие штрихи с растушёвкой.
         * Толстые чёрные палки выглядели как доски, поэтому здесь
         * мягкие вытянутые пятна с малой альфой. */
        g.globalCompositeOperation = 'source-over';
        for (let i = 0; i < 90; i++) {
            const tt = r();
            const perp = ang + Math.PI * 0.5;
            const off = (r() - 0.5) * m.width * 1.1;
            const cx = m.ax + dx * tt + Math.cos(perp) * off;
            const cy = m.ay + dy * tt + Math.sin(perp) * off;
            const rad = m.width * (0.05 + r() * 0.12);
            const a = 0.05 + r() * 0.10;

            const grad = g.createRadialGradient(cx, cy, 0, cx, cy, rad);
            grad.addColorStop(0, 'rgba(4,7,15,' + a.toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(4,7,15,0)');
            g.fillStyle = grad;
            g.beginPath();
            g.ellipse(cx, cy, rad * 2.4, rad * 0.5, ang, 0, SS.TAU);
            g.fill();
        }

        g.restore();

        /* Растягиваем в два приёма с размытием: первый проход гасит
         * блочность от низкого разрешения, второй — остаточные ступеньки
         * квантования. Один filter на кадр — не в горячем цикле. */
        const mid = document.createElement('canvas');
        mid.width = Math.max(2, Math.round(w * 0.7));
        mid.height = Math.max(2, Math.round(h * 0.7));
        const mg = mid.getContext('2d');
        mg.imageSmoothingEnabled = true;
        mg.imageSmoothingQuality = 'high';
        mg.filter = 'blur(' + Math.max(1, Math.round(w * 0.004)) + 'px)';
        mg.drawImage(small, 0, 0, mid.width, mid.height);

        out.imageSmoothingEnabled = true;
        out.imageSmoothingQuality = 'high';
        out.filter = 'blur(' + Math.max(1, Math.round(w * 0.003)) + 'px)';
        out.drawImage(mid, 0, 0, w, h);
        out.filter = 'none';

        /* Зерно поверх: canvas в 8 битах, и без шума на плавных
         * градиентах видны полосы. Шум на два-три уровня их рвёт. */
        const img = out.getImageData(0, 0, cv.width, cv.height);
        const data = img.data;
        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 3] === 0) continue;
            const n = (r() - 0.5) * 7;
            data[i] = Math.max(0, Math.min(255, data[i] + n));
            data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + n));
            data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + n));
        }
        out.putImageData(img, 0, 0);

        s.skyLayer = cv;
    },

    /** Нормированное расстояние от точки до оси полосы Млечного Пути. */
    milkyDist(s, x, y) {
        const m = s.milky;
        const dx = m.bx - m.ax;
        const dy = m.by - m.ay;
        const len2 = dx * dx + dy * dy;
        const t = SS.clamp(((x - m.ax) * dx + (y - m.ay) * dy) / len2, 0, 1);
        const px = m.ax + dx * t;
        const py = m.ay + dy * t;
        return Math.hypot(x - px, y - py) / m.width;
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        /* --- Небо --- */
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#050914');
        sky.addColorStop(0.45, '#07101f');
        sky.addColorStop(0.78, '#0b1526');
        sky.addColorStop(1, '#04070d');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* --- Млечный Путь: свечение вдоль полосы --- */
        this.drawMilkyWay(s, t);

        /* --- Звёзды --- */
        this.drawStars(s, t);

        /* --- Метеоры --- */
        this.updateMeteors(s, dt);
        this.drawMeteors(s);

        /* --- Лес --- */
        this.drawForest(s);

        SS.vignette(ctx, w, h, 0.82);
    },

    drawMilkyWay(s, t) {
        const { ctx, w, h } = s;

        if (!s.skyLayer) return;

        /* Слой уже нарисован: только переносим с лёгким дыханием яркости */
        const breathe = 0.92 + 0.08 * Math.sin(t * 0.13);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = breathe;
        ctx.drawImage(s.skyLayer, 0, 0, w, h);
        ctx.restore();
    },

    drawStars(s, t) {
        const { ctx } = s;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Слабые */
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const tw = 0.75 + 0.25 * Math.sin(t * st.speed + st.phase);
            const a = st.base * tw;
            if (a < 0.03) continue;
            ctx.fillStyle = SS.hsl(st.hue, 30, 92, a);
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
        }

        /* Яркие: точка, ореол, перекрестье */
        for (let i = 0; i < s.brightStars.length; i++) {
            const st = s.brightStars[i];
            const tw = 0.7 + 0.3 * Math.sin(t * st.speed + st.phase);
            const a = st.base * tw;

            SS.glow(ctx, st.x, st.y, st.r * 9, SS.hsl(st.hue, 45, 85, 0.9), a * 0.35);
            ctx.fillStyle = SS.hsl(st.hue, 30, 97, a);
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();

            /* Перекрестье — только у самых ярких моментов */
            if (a > 0.7) {
                const len = st.r * 5.5 * (a - 0.7) / 0.3;
                ctx.strokeStyle = SS.hsl(st.hue, 40, 92, a * 0.35);
                ctx.lineWidth = 0.8;
                ctx.beginPath();
                ctx.moveTo(st.x - len, st.y);
                ctx.lineTo(st.x + len, st.y);
                ctx.moveTo(st.x, st.y - len);
                ctx.lineTo(st.x, st.y + len);
                ctx.stroke();
            }
        }

        ctx.restore();
    },

    spawn(s) {
        const { w, h } = s;
        const r = s.random;

        /* Метеоры влетают сверху-слева и сверху-справа, летят вниз.
         * Угол в пределах 55°..80° от горизонтали — круто, как настоящие. */
        const fromLeft = r() < 0.55;
        const ang = (fromLeft ? 1 : Math.PI - 1) + (r() - 0.5) * 0.55;
        const speed = Math.min(w, h) * (0.55 + r() * 0.55);

        s.meteors.push({
            x: fromLeft ? r() * w * 0.65 - w * 0.1 : w * 0.35 + r() * w * 0.75,
            y: -h * 0.08,
            vx: Math.cos(ang) * speed,
            vy: Math.sin(ang) * speed,
            /* Яркость: у больших метеоров длинный хвост */
            mag: 0.35 + Math.pow(r(), 2.2) * 1.9,
            hue: r() < 0.6 ? 32 : 200,
            prog: 0,
            /* Доживает до низа кадра, но гаснет раньше */
            life: 0.55 + r() * 0.4,
            trail: []
        });
    },

    updateMeteors(s, dt) {
        const { h } = s;

        /* Спавн: пауза между метеорами случайна, иногда двойной залп */
        s.spawnTimer -= dt;
        if (s.spawnTimer <= 0) {
            this.spawn(s);
            if (s.random() < 0.18) this.spawn(s);
            s.spawnTimer = 0.55 + s.random() * 1.9;
        }

        for (let i = s.meteors.length - 1; i >= 0; i--) {
            const m = s.meteors[i];
            m.prog += dt * 0.55;
            m.x += m.vx * dt;
            m.y += m.vy * dt;

            /* След: храним позиции с шагом по времени */
            m.trail.push({ x: m.x, y: m.y });
            const maxTrail = 22;
            if (m.trail.length > maxTrail) m.trail.shift();

            if (m.prog > 1 || m.y > h * 1.05 || m.x < -s.w * 0.2 || m.x > s.w * 1.2) {
                s.meteors.splice(i, 1);
            }
        }
    },

    drawMeteors(s) {
        const { ctx, w } = s;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';

        for (let i = 0; i < s.meteors.length; i++) {
            const m = s.meteors[i];

            /* Кривая вспышки: разгорается к prog=0.25, гаснет к life */
            const p = m.prog;
            let flash;
            if (p < 0.18) flash = p / 0.18;
            else flash = Math.max(0, 1 - (p - 0.18) / (m.life - 0.18));

            if (flash <= 0.01) continue;

            const hue = m.hue;
            const headA = Math.min(1, flash) * 0.95;

            /* Хвост: ломаная с затуханием по длине */
            const tr = m.trail;
            if (tr.length >= 2) {
                for (let k = 1; k < tr.length; k++) {
                    const f = k / tr.length;
                    const a = flash * f * f * 0.55 * Math.min(1, m.mag);
                    if (a < 0.01) continue;
                    ctx.strokeStyle = SS.hsl(hue + (1 - f) * 20, 90, 60 + f * 25, a);
                    ctx.lineWidth = Math.max(0.8, m.mag * 2.6 * f);
                    ctx.beginPath();
                    ctx.moveTo(tr[k - 1].x, tr[k - 1].y);
                    ctx.lineTo(tr[k].x, tr[k].y);
                    ctx.stroke();
                }
            }

            /* Голова: ореол + ядро */
            const rHead = Math.max(1.6, m.mag * 3.0 * flash);
            SS.glow(ctx, m.x, m.y, rHead * 7, SS.hsl(hue, 95, 65, 0.9), headA * 0.55);
            ctx.fillStyle = SS.hsl(hue + 12, 55, 96, headA);
            ctx.beginPath();
            ctx.arc(m.x, m.y, rHead, 0, SS.TAU);
            ctx.fill();

            /* Искры по бокам головы — метеор крошится */
            if (flash > 0.35) {
                for (let k = 0; k < 3; k++) {
                    const ang = s.noise(i * 7 + k, 3) * SS.TAU;
                    const dist = rHead * (2 + s.noise(i * 3 + k, 11) * 6);
                    const sx = m.x + Math.cos(ang) * dist;
                    const sy = m.y + Math.sin(ang) * dist;
                    const sa = flash * 0.30 * (1 - dist / (rHead * 8));
                    if (sa > 0.02) {
                        ctx.fillStyle = SS.hsl(hue + 20, 70, 80, sa);
                        ctx.beginPath();
                        ctx.arc(sx, sy, Math.max(0.6, rHead * 0.35), 0, SS.TAU);
                        ctx.fill();
                    }
                }
            }
        }

        ctx.restore();
    },

    /** Силуэт елового леса по нижнему краю: два ряда для глубины. */
    drawForest(s) {
        const { ctx, w, h } = s;

        for (let row = 0; row < 2; row++) {
            ctx.save();
            ctx.fillStyle = row === 0 ? '#050a12' : '#010306';
            ctx.beginPath();
            ctx.moveTo(-2, h + 2);

            for (let i = 0; i < s.trees.length; i++) {
                const tr = s.trees[i];
                if (tr.row !== row) continue;

                const baseY = h + 2 - tr.yOff;
                const halfW = tr.w * 0.5;

                /* Каждая ель — три-четыре яруса треугольников, от широкого
                 * нижнего к узкому верхнему. Так силуэт читается как хвойный. */
                const tiers = tr.tiers;
                for (let k = 0; k < tiers; k++) {
                    const f = k / tiers;
                    const tierY = baseY - tr.h * (0.20 + f * 0.78);
                    const tierW = halfW * (1 - f * 0.72);
                    const tierH = tr.h * (0.34 - f * 0.10);
                    const lean = tr.lean * tr.h * f;

                    ctx.lineTo(tr.x + lean + tierW, tierY + tierH);
                    ctx.lineTo(tr.x + lean, tierY);
                    ctx.lineTo(tr.x + lean - tierW, tierY + tierH);
                }
                ctx.lineTo(tr.x, baseY - tr.h);
            }

            ctx.lineTo(w + 2, h + 2);
            ctx.closePath();

            if (row === 1) {
                const grad = ctx.createLinearGradient(0, h * 0.80, 0, h);
                grad.addColorStop(0, '#04080f');
                grad.addColorStop(0.55, '#02050a');
                grad.addColorStop(1, '#000102');
                ctx.fillStyle = grad;
            }
            ctx.fill();
            ctx.restore();
        }
    }
});
