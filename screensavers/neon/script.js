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
/* Neon — киберпанк-вывеска в ночном переулке.
 *
 * Композиция: над мокрой бетонной стеной видны дальние крыши с огнями окон,
 * на стене — неоновая вывеска из трубок. Буквы собраны из отрезков (без
 * шрифтов), каждая трубка рисуется тремя слоями: широкое гало → среднее
 * свечение → почти белое ядро. Одна буква «умирает» с заиканием дросселя.
 * Внизу — лужа, в которой вывеска отражается с рябью.
 *
 * Слои: небо → крыши с окнами → мокрая стена с потёками → засветка стены →
 * вывеска (offscreen-слой) → капли → лужа с отражением → дождевая дымка.
 */

/** Отрезки букв в единичном квадрате: [x1, y1, x2, y2]. */
const GLYPH_STROKES = {
    N: [[0, 1, 0, 0], [0, 0, 1, 1], [1, 1, 1, 0]],
    E: [[1, 0, 0, 0], [0, 0, 0, 1], [0, 0.5, 0.72, 0.5], [0, 1, 1, 1]],
    O: [[0, 0.18, 0, 0.82], [0, 0.82, 0.5, 1], [0.5, 1, 1, 0.82],
        [1, 0.82, 1, 0.18], [1, 0.18, 0.5, 0], [0.5, 0, 0, 0.18]],
    X: [[0, 0, 1, 1], [1, 0, 0, 1]],
    T: [[0, 0, 1, 0], [0.5, 0, 0.5, 1]],
    R: [[0, 1, 0, 0], [0, 0, 0.80, 0.05], [0.80, 0.05, 0.86, 0.44],
        [0.86, 0.44, 0, 0.50], [0.34, 0.50, 1, 1]],
    M: [[0, 1, 0, 0], [0, 0, 0.5, 0.50], [0.5, 0.50, 1, 0], [1, 0, 1, 1]],
    I: [[0.5, 0, 0.5, 1]]
};

SS.start({
    title: 'Neon',

    init(s) {
        s.random = SS.rng(88112);
        s.noise = SS.makeNoise(2024);

        // Вывеска: слово из букв-трубок и тёплая мелкая строка под ним
        s.sign = [];
        const word = 'NEON';
        for (let i = 0; i < word.length; i++) {
            s.sign.push({
                glyph: GLYPH_STROKES[word[i]] || GLYPH_STROKES.O,
                // Чётные — маджента, нечётные — циан
                hue: i % 2 === 0 ? 320 : 188,
                flick: 1
            });
        }
        s.subSign = [];
        const sub = 'XTRM';
        for (let i = 0; i < sub.length; i++) {
            s.subSign.push({ glyph: GLYPH_STROKES[sub[i]] || GLYPH_STROKES.I });
        }

        // Буква-«дефект»: гаснет рывками
        s.deadIndex = 1;
        s.deadOn = true;
        s.deadTimer = 1.2 + s.random() * 2.5;

        // Слой вывески — на нём рисуем трубки, потом масштабируем в отражение
        s.signLayer = document.createElement('canvas');
        s.signLayer.width = Math.max(2, Math.round(s.w * 0.5));
        s.signLayer.height = Math.max(2, Math.round(s.h * 0.5));
        s.signCtx = s.signLayer.getContext('2d');

        // Мокрый бетон: вертикальные потёки
        s.streaks = [];
        for (let i = 0; i < 80; i++) {
            s.streaks.push({
                x: s.random(),
                w: 0.001 + s.random() * 0.009,
                a: 0.02 + s.random() * 0.09,
                len: 0.28 + s.random() * 0.72,
                y0: s.random() * 0.5
            });
        }

        // Капли, стекающие по стене
        s.drops = [];
        for (let i = 0; i < 24; i++) {
            s.drops.push({
                x: 0.04 + s.random() * 0.92,
                y: s.random(),
                speed: 0.02 + s.random() * 0.08,
                size: 0.7 + s.random() * 2.0,
                wobble: s.random() * SS.TAU
            });
        }

        // Дальние крыши над стеной
        s.skyline = [];
        let sx = -0.05;
        while (sx < 1.05) {
            const bw = 0.035 + s.random() * 0.075;
            s.skyline.push({
                x: sx,
                w: bw,
                h: 0.09 + s.random() * 0.26,
                hue: s.random() > 0.55 ? 188 : 320,
                winSeed: s.random()
            });
            sx += bw * (0.88 + s.random() * 0.45);
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        // Ключевые линии композиции
        const roofsY = h * 0.32;      // линия крыш — верх стены
        const waterY = h * 0.80;      // кромка лужи
        const signCY = h * 0.50;
        const signW = Math.min(w * 0.62, h * 1.20);
        const signX = (w - signW) * 0.5;
        const signH = signW * 0.24;

        /* ---- 1. Небо ---- */
        const sky = ctx.createLinearGradient(0, 0, 0, roofsY + 10);
        sky.addColorStop(0, '#060410');
        sky.addColorStop(0.45, '#12081e');
        sky.addColorStop(0.80, '#251033');
        sky.addColorStop(1, '#3a1533');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, roofsY + 10);

        // Засветка города у линии крыш
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const haze = ctx.createRadialGradient(w * 0.5, roofsY, 0, w * 0.5, roofsY, Math.max(w, h) * 0.68);
        haze.addColorStop(0, 'rgba(170,36,100,0.34)');
        haze.addColorStop(0.4, 'rgba(80,20,80,0.16)');
        haze.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = haze;
        ctx.fillRect(0, 0, w, roofsY + 10);
        ctx.restore();

        /* ---- 2. Крыши с огнями окон ---- */
        for (let i = 0; i < s.skyline.length; i++) {
            const b = s.skyline[i];
            const bx = b.x * w;
            const bw = b.w * w;
            const bh = b.h * h;
            ctx.fillStyle = '#080311';
            ctx.fillRect(bx, roofsY - bh, bw, bh + 4);

            // Окна: детерминированно «включённые» ячейки
            const cols = Math.max(1, Math.floor(bw / 10));
            const rows = Math.max(1, Math.floor(bh / 13));
            for (let r = 0; r < rows; r++) {
                for (let c = 0; c < cols; c++) {
                    const v = Math.sin(b.winSeed * 93.1 + r * 17.3 + c * 7.7) * 0.5 + 0.5;
                    if (v < 0.46) continue;
                    const flick = 0.6 + 0.4 * Math.sin(t * 0.5 + r * 2.1 + b.winSeed * 9);
                    ctx.fillStyle = SS.hsl(b.hue, 85, 62, 0.30 * flick);
                    ctx.fillRect(bx + c * 10 + 3, roofsY - bh + r * 13 + 4, 3, 4);
                }
            }
        }

        /* ---- 3. Мокрая стена ---- */
        const wall = ctx.createLinearGradient(0, roofsY, 0, h);
        wall.addColorStop(0, '#14101f');
        wall.addColorStop(0.35, '#191228');
        wall.addColorStop(0.75, '#1d1230');
        wall.addColorStop(1, '#100a1a');
        ctx.fillStyle = wall;
        ctx.fillRect(0, roofsY, w, h - roofsY);

        // Кладка: блоки со сдвигом по рядам, швы темнее тела стены
        const blockH = Math.max(16, h * 0.038);
        const blockW = Math.max(46, w * 0.072);
        ctx.strokeStyle = 'rgba(0,0,0,0.30)';
        ctx.lineWidth = 1;
        for (let row = 0, y = roofsY; y < waterY; row++, y += blockH) {
            const offset = (row % 2) * blockW * 0.5;
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
            for (let x = -offset; x < w; x += blockW) {
                ctx.beginPath();
                ctx.moveTo(x, y);
                ctx.lineTo(x, Math.min(y + blockH, waterY));
                ctx.stroke();
            }
        }

        // Потёки по бетону
        for (let i = 0; i < s.streaks.length; i++) {
            const st = s.streaks[i];
            const sx = st.x * w;
            const sy = roofsY + st.y0 * (waterY - roofsY);
            const sh = Math.max(20, st.len * (waterY - roofsY) * 0.8);
            const g = ctx.createLinearGradient(0, sy, 0, sy + sh);
            g.addColorStop(0, 'rgba(120,85,175,0)');
            g.addColorStop(0.35, 'rgba(125,95,185,' + (st.a * 1.5).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(90,55,140,0)');
            ctx.fillStyle = g;
            ctx.fillRect(sx, sy, Math.max(1, st.w * w), sh);
        }

        // Горизонтальные швы плит
        ctx.strokeStyle = 'rgba(0,0,0,0.34)';
        ctx.lineWidth = 1;
        for (let i = 1; i < 5; i++) {
            const y = roofsY + (waterY - roofsY) * (i / 5);
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
        }

        // Мокрые блики: короткие светлые штрихи — стена отражает вывеску
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 130; i++) {
            const hx = ((i * 197.3) % (w + 40)) - 20;
            const hy = roofsY + ((i * 71.7) % (waterY - roofsY));
            const near = 1 - Math.min(1, Math.abs(hx - w * 0.5) / (w * 0.62));
            const a = (0.012 + 0.05 * near) * (0.6 + 0.4 * Math.sin(t * 0.8 + i * 0.7));
            if (a <= 0) continue;
            ctx.fillStyle = 'rgba(210,150,240,' + a.toFixed(4) + ')';
            ctx.fillRect(hx, hy, 3 + (i % 5) * 4, 1);
        }
        ctx.restore();

        /* ---- 4. Засветка стены от вывески ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const spill = ctx.createRadialGradient(w * 0.5, signCY, 0, w * 0.5, signCY, signW * 1.05);
        spill.addColorStop(0, 'rgba(200,40,140,0.22)');
        spill.addColorStop(0.32, 'rgba(140,30,120,0.11)');
        spill.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = spill;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();

        /* ---- 5. Вывеска: рисуем в offscreen, затем композит ---- */
        this.updateSign(s, t);

        const sc = s.signCtx;
        const half = s.signLayer.width / w;
        sc.clearRect(0, 0, s.signLayer.width, s.signLayer.height);
        sc.save();
        sc.scale(half, half);

        // Направляющие концы трубок — «монтаж» вывески
        sc.save();
        sc.globalCompositeOperation = 'lighter';
        sc.strokeStyle = 'rgba(90,50,120,0.40)';
        sc.lineWidth = 2;
        sc.beginPath();
        sc.moveTo(signX - signW * 0.09, signCY);
        sc.lineTo(signX - signW * 0.02, signCY);
        sc.moveTo(signX + signW * 1.02, signCY);
        sc.lineTo(signX + signW * 1.09, signCY);
        sc.stroke();
        sc.restore();

        this.renderWord(s, sc, signX, signCY, signW, signH, t);
        this.renderSub(s, sc, signX, signCY + signH * 0.80, signW * 0.56, signH * 0.30, t);

        sc.restore();

        /* ---- 6. Отражение вывески в луже ---- */
        this.drawPuddle(s, waterY, t);

        // Отражение: берём область вывески из слоя и растягиваем полосами
        // вниз по луже. Чем ниже полоса — тем сильнее рябь и слабее яркость.
        const reflTop = waterY + 2;
        const reflH = Math.min(h - reflTop - 3, h * 0.20);
        const bands = 48;
        // Область источника: строка вывески целиком, с запасом на гало
        const srcX = (signX - signW * 0.06) * half;
        const srcW = signW * 1.12 * half;
        const srcTop = (signCY - signH * 1.05) * half;
        const srcH = signH * 2.15 * half;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(1.6 * s.quality) + 'px)';
        for (let i = 0; i < bands; i++) {
            const p = i / (bands - 1);
            const dy = reflTop + p * reflH;
            const bandH = reflH / bands + 2.4;
            const wob = Math.sin(t * 1.5 + i * 0.5) * (1 + p * 7);
            const grow = 1 + p * 0.09;
            // Источник идёт снизу вверх — отражение перевёрнуто
            const srcY = srcTop + srcH * (1 - p) * 0.99;
            const srcBH = Math.max(1, srcH / bands);

            ctx.globalAlpha = 0.46 * Math.pow(1 - p, 1.4);
            ctx.drawImage(
                s.signLayer,
                srcX, srcY, srcW, srcBH,
                signX - signW * (grow - 1) * 0.5 + wob, dy, signW * grow, bandH
            );
        }
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        /* ---- 7. Сама вывеска поверх отражения ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.drawImage(s.signLayer, 0, 0, w, h);
        ctx.restore();

        /* ---- 8. Капли по стене ---- */
        this.drawDrops(s, t, roofsY, waterY);

        /* ---- 9. Дождевая дымка ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 80; i++) {
            const px = ((i * 137.5 + t * 24) % (w + 120)) - 60;
            const py = ((i * 91.7 + t * 205) % (h + 110)) - 55;
            ctx.fillStyle = 'rgba(180,200,255,0.05)';
            ctx.fillRect(px, py, 1.1, 9 + (i % 5) * 3);
        }
        ctx.restore();

        SS.vignette(ctx, w, h, 0.90);
    },

    /** Мерцание: одна буква «умирает» рывками, остальные чуть дышат. */
    updateSign(s, t) {
        s.deadTimer -= s.dt;
        if (s.deadTimer <= 0) {
            s.deadOn = !s.deadOn;
            const r = s.random();
            // Погасла — держим темноту коротко, зажглась — долго
            s.deadTimer = s.deadOn ? 0.5 + r * 2.6 : 0.05 + r * 0.38;
        }
        for (let i = 0; i < s.sign.length; i++) {
            const g = s.sign[i];
            g.flick = i === s.deadIndex
                ? (s.deadOn ? 1 : 0.05)
                : 0.82 + 0.18 * Math.sin(t * 1.7 + i * 1.9);
        }
    },

    /** Основное слово: буквы в ряд по центру вывески. */
    renderWord(s, c, x0, cy, width, height, t) {
        const n = s.sign.length;
        const letterW = height * 0.60;
        const gap = (width - letterW * n) / (n + 1);

        for (let i = 0; i < n; i++) {
            const g = s.sign[i];
            const lx = x0 + gap + i * (letterW + gap);
            const ly = cy - height * 0.5;
            const a = g.flick;

            // Гало, свечение, ядро — три слоя
            this.strokeGlyph(s, c, g.glyph, lx, ly, letterW, height, g.hue, a * 0.80, 0);
            this.strokeGlyph(s, c, g.glyph, lx, ly, letterW, height, g.hue, a, 1);
            if (a > 0.85) {
                this.strokeGlyph(s, c, g.glyph, lx, ly, letterW, height, g.hue, 0.95, 2);
            }

            // Электрод крепления слева от буквы
            c.save();
            c.globalCompositeOperation = 'lighter';
            c.fillStyle = SS.hsl(g.hue, 100, 76, 0.5 * a);
            c.beginPath();
            c.arc(lx - gap * 0.45, cy, 1.8, 0, SS.TAU);
            c.fill();
            c.restore();
        }
    },

    /** Тёплая мелкая строка под вывеской. */
    renderSub(s, c, x0, cy, width, height, t) {
        const n = s.subSign.length;
        const letterW = height * 0.52;
        const gap = (width - letterW * n) / (n - 1);
        const choral = 0.70 + 0.30 * Math.sin(t * 3.1);
        for (let i = 0; i < n; i++) {
            const lx = x0 + i * (letterW + gap);
            this.strokeGlyph(s, c, s.subSign[i].glyph, lx, cy - height * 0.5, letterW, height, 42, choral * 0.8, 0);
            this.strokeGlyph(s, c, s.subSign[i].glyph, lx, cy - height * 0.5, letterW, height, 42, choral, 2);
        }
    },

    /** Одна буква из отрезков. layer: 0 — гало, 1 — свечение, 2 — ядро. */
    strokeGlyph(s, c, glyph, x, y, w, h, hue, alpha, layer) {
        if (alpha <= 0.01) return;
        const prevOp = c.globalCompositeOperation;
        c.globalCompositeOperation = 'lighter';

        if (layer === 0) {
            c.filter = 'blur(' + Math.round(10 * s.quality) + 'px)';
            c.strokeStyle = SS.hsl(hue, 100, 54, alpha * 0.9);
            c.lineWidth = h * 0.17;
        } else if (layer === 1) {
            c.filter = 'blur(' + Math.round(3.5 * s.quality) + 'px)';
            c.strokeStyle = SS.hsl(hue, 100, 64, alpha);
            c.lineWidth = h * 0.085;
        } else {
            c.filter = 'none';
            c.strokeStyle = SS.hsl(hue, 100, 93, alpha);
            c.lineWidth = Math.max(1.5, h * 0.038);
        }

        c.lineCap = 'round';
        c.lineJoin = 'round';
        c.beginPath();
        for (let i = 0; i < glyph.length; i++) {
            const seg = glyph[i];
            c.moveTo(x + seg[0] * w, y + seg[1] * h);
            c.lineTo(x + seg[2] * w, y + seg[3] * h);
        }
        c.stroke();

        c.filter = 'none';
        c.globalCompositeOperation = prevOp;
    },

    drawDrops(s, t, roofsY, waterY) {
        const { ctx, w } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.drops.length; i++) {
            const d = s.drops[i];
            d.y += d.speed * s.dt;
            if (d.y > 1) {
                d.y = -0.02;
                d.x = 0.04 + s.random() * 0.92;
            }
            const x = (d.x + Math.sin(t * 0.7 + d.wobble) * 0.004) * w;
            const y = roofsY + d.y * (waterY - roofsY);

            // Тёмное тело капли и яркий блик — «мокрый» вид
            ctx.fillStyle = 'rgba(8,5,15,0.55)';
            ctx.beginPath();
            ctx.ellipse(x, y, d.size, d.size * 1.9, 0, 0, SS.TAU);
            ctx.fill();

            ctx.fillStyle = 'rgba(205,155,245,' + (0.18 + 0.14 * Math.sin(t * 2 + d.wobble)).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x - d.size * 0.28, y - d.size * 0.5, d.size * 0.42, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawPuddle(s, waterY, t) {
        const { ctx, w, h } = s;

        // Асфальт
        const road = ctx.createLinearGradient(0, waterY, 0, h);
        road.addColorStop(0, '#0e091a');
        road.addColorStop(0.45, '#080510');
        road.addColorStop(1, '#040208');
        ctx.fillStyle = road;
        ctx.fillRect(0, waterY, w, h - waterY);

        // Светлая кромка воды
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const rim = ctx.createLinearGradient(0, waterY - 5, 0, waterY + 7);
        rim.addColorStop(0, 'rgba(190,90,200,0)');
        rim.addColorStop(0.5, 'rgba(205,115,215,0.18)');
        rim.addColorStop(1, 'rgba(150,70,180,0)');
        ctx.fillStyle = rim;
        ctx.fillRect(0, waterY - 5, w, 12);
        ctx.restore();

        // Мокрые блики на асфальте
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 34; i++) {
            const px = (i * 173.3) % w;
            const py = waterY + 6 + ((i * 47.9) % Math.max(1, h - waterY - 8));
            const a = 0.05 + 0.05 * Math.sin(t * 1.6 + i);
            ctx.fillStyle = 'rgba(185,155,235,' + Math.max(0, a).toFixed(3) + ')';
            ctx.fillRect(px, py, 12 + (i % 7) * 9, 1.2);
        }
        ctx.restore();
    }
});
