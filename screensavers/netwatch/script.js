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
/* Netwatch — панель наблюдения за сетью. Сюжет: кто-то сидит на трафике
 * и смотрит, как чужие соединения проходят сквозь его узел.
 *
 * Что на экране: слева колонка живых потоков с объёмом, справа — большой
 * график скорости с водопадом последних секунд, снизу — карта узлов, по
 * которой бегут пакеты. Всё шевелится само, без участия зрителя.
 *
 * Как рисуется. График — не перерисовка всех точек заново, а сдвиг уже
 * нарисованного полотна влево на один столбец. Это O(1) на кадр вместо
 * O(ширины). Новый столбец считается одной формулой из суммы синусов.
 *
 * Слои: фон → сетка → график (полотно) → водопад → потоки → узлы → рамки.
 */

const HOSTS = [
    'baikal-edge-01', 'sibir-relay-04', 'perm-core-02', 'tula-hop-11',
    'kamchatka-sea-09', 'murmansk-arctic', 'sochi-black-sea', 'kaliningrad-west',
    'yakutsk-north', 'vladivostok-port', 'kazan-volga-03', 'tomsk-forest'
];

const SERVICES = [
    'ssh', 'tls1.3', 'quic', 'smtp', 'dns', 'wireguard', 'sftp', 'mqtt',
    'ldaps', 'https', 'rdp', 'smb', 'nfs', 'ntp', 'irc'
];

const COUNTRIES = ['RU', 'DE', 'NL', 'FR', 'US', 'JP', 'BR', 'IN', 'SE', 'FI', 'KZ', 'BY'];

SS.start({
    title: 'Netwatch',

    init(s) {
        s.rnd = SS.rng(0x5eed);
        s.hosts = this.makeHosts(s, 11);
        s.history = new Float32Array(220);   // заполним в layout по ширине
        s.histLen = 0;
        s.packets = [];
        this.reseed(s, 40);
        this.layout(s);
    },

    makeHosts(s, n) {
        const list = [];
        for (let i = 0; i < n; i++) {
            list.push({
                name: HOSTS[(s.rnd() * HOSTS.length) | 0],
                ip: '10.' + ((s.rnd() * 250) | 0) + '.' + ((s.rnd() * 250) | 0) + '.' + ((s.rnd() * 250) | 0),
                svc: SERVICES[(s.rnd() * SERVICES.length) | 0],
                geo: COUNTRIES[(s.rnd() * COUNTRIES.length) | 0],
                /* Объём и скорость — плавно гуляют около своего уровня */
                level: 0.15 + s.rnd() * 0.8,
                phase: s.rnd() * SS.TAU,
                speedPhase: s.rnd() * SS.TAU,
                /* Пакеты: карта узла, откуда и куда ползёт точка */
                nodeX: s.rnd(),
                nodeY: s.rnd(),
                p: s.rnd(),
                dir: s.rnd() > 0.5 ? 1 : -1
            });
        }
        return list;
    },

    reseed(s, n) {
        for (let i = 0; i < n; i++) {
            s.packets.push({
                from: (s.rnd() * 11) | 0,
                to: (s.rnd() * 11) | 0,
                p: 0,
                speed: 0.25 + s.rnd() * 0.7,
                hue: s.rnd() > 0.8 ? 30 : 165,
                w: 1 + s.rnd() * 1.6
            });
        }
    },

    layout(s) {
        const { w, h } = s;
        s.pad = Math.round(Math.min(w, h) * 0.045);
        s.font = Math.max(10, Math.round(Math.min(w, h) * 0.0175));
        s.small = Math.max(9, Math.round(s.font * 0.86));
        s.lineH = Math.round(s.font * 1.62);

        /* Раскладка в две колонки: слева список потоков, справа графики */
        s.leftW = Math.round(w * 0.40);
        s.rightX = s.pad + s.leftW + s.pad * 0.6;
        s.rightW = w - s.rightX - s.pad;

        s.top = s.pad + s.font * 4.6;
        s.chartH = Math.round((h - s.top - s.pad) * 0.50);
        s.mapY = s.top + s.chartH + s.pad * 0.75;
        s.mapH = h - s.mapY - s.pad;

        /* Полотно графика: тонкая полоса шириной в график. Каждый кадр
         * сдвигаем её на пиксель и рисуем один новый столбец. */
        if (!s.chart || s.chart.width !== Math.round(s.rightW)) {
            s.chart = document.createElement('canvas');
            s.chart.width = Math.max(2, Math.round(s.rightW));
            s.chart.height = Math.max(2, s.chartH);
            s.cctx = s.chart.getContext('2d');
            s.cctx.fillStyle = '#04100b';
            s.cctx.fillRect(0, 0, s.chart.width, s.chart.height);
            s.history = new Float32Array(Math.max(8, s.chart.width));
            s.histLen = 0;
            if (!s.scratch) {
                s.scratch = document.createElement('canvas');
                s.sctx = s.scratch.getContext('2d');
            }
            s.scratch.width = s.chart.width;
            s.scratch.height = s.chart.height;
            /* Предзаполнение графика: иначе первые секунды панель пустует.
             * Столбцы считаются от текущего времени назад, чтобы кривая на
             * старте совпадала с той, что продолжится дальше. */
            const cw = s.chart.width;
            s.cctx.clearRect(0, 0, cw, s.chart.height);
            const chh = s.chart.height;
            for (let x = 0; x < cw; x++) {
                const back = (cw - x) / 60;
                const v = this.speedAt(s, s.t - back);
                const top = chh - Math.min(1, v / 48) * (chh - 6) - 3;
                const grad = s.cctx.createLinearGradient(0, top, 0, chh);
                grad.addColorStop(0, 'rgba(120,255,190,0.9)');
                grad.addColorStop(0.35, 'rgba(46,180,130,0.42)');
                grad.addColorStop(1, 'rgba(20,80,60,0.05)');
                s.cctx.fillStyle = grad;
                s.cctx.fillRect(x, top, 1, chh - top);
                s.cctx.fillStyle = 'rgba(200,255,225,0.95)';
                s.cctx.fillRect(x, top, 1, 1.5);
                s.cctx.fillStyle = 'rgba(70,220,160,0.10)';
                s.cctx.fillRect(x, top + 2, 1, chh - top);
            }
        }
    },

    /* Мгновенная скорость, Мбит/с: сумма нескольких несовпадающих синусов
     * с всплесками. Никакой случайности в кадре — так кривая не рвётся. */
    speedAt(s, t) {
        const a = 18 + 7.5 * Math.sin(t * 0.61) + 4.2 * Math.sin(t * 1.73 + 1.1);
        const b = 3.6 * Math.sin(t * 0.17 + 2.4) + 2.1 * Math.sin(t * 2.9 + 0.3);
        const spike = Math.pow(Math.max(0, Math.sin(t * 0.23 + 0.9)), 12) * 22;
        return Math.max(0.4, a + b + spike);
    },

    /* Новый столбец графика: пришёл справа, всё остальное уехало влево */
    pushColumn(s, value, t) {
        const cw = s.chart.width;
        const ch = s.chart.height;
        s.sctx.clearRect(0, 0, cw, ch);
        s.sctx.drawImage(s.chart, 0, 0);
        s.cctx.clearRect(0, 0, cw, ch);
        s.cctx.drawImage(s.scratch, -1, 0);

        /* Столбец: вертикальная линия нужной высоты с яркой точкой наверху */
        const top = ch - Math.min(1, value / 48) * (ch - 6) - 3;
        const grad = s.cctx.createLinearGradient(0, top, 0, ch);
        grad.addColorStop(0, 'rgba(120,255,190,0.9)');
        grad.addColorStop(0.35, 'rgba(46,180,130,0.42)');
        grad.addColorStop(1, 'rgba(20,80,60,0.05)');
        s.cctx.fillStyle = grad;
        s.cctx.fillRect(cw - 1, top, 1, ch - top);
        s.cctx.fillStyle = 'rgba(200,255,225,0.95)';
        s.cctx.fillRect(cw - 1, top, 1, 1.5);

        /* Водопад под линией — полупрозрачная заливка до низа */
        s.cctx.fillStyle = 'rgba(70,220,160,0.10)';
        s.cctx.fillRect(cw - 1, top + 2, 1, ch - top);
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        if (s._w !== w || s._h !== h) {
            s._w = w;
            s._h = h;
            this.layout(s);
        }

        const speed = this.speedAt(s, t);
        const cols = Math.max(1, Math.round(dt * 60));
        for (let i = 0; i < cols; i++) this.pushColumn(s, this.speedAt(s, t - (cols - i) / 60), t);

        /* --- фон --- */
        ctx.fillStyle = '#03080a';
        ctx.fillRect(0, 0, w, h);
        this.drawGrid(ctx, s);

        /* Заголовок панели */
        ctx.font = 'bold ' + Math.round(s.font * 1.5) + 'px ui-monospace, monospace';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#8ef5c0';
        ctx.fillText('NETWATCH', s.pad, s.pad + s.font * 1.2);
        ctx.font = s.small + 'px ui-monospace, monospace';
        ctx.fillStyle = '#2f7a63';
        ctx.fillText('live traffic · ' + s.hosts.length + ' hosts · uptime ' + this.uptime(t), s.pad, s.pad + s.font * 2.9);


        /* --- график --- */
        ctx.save();
        this.roundRect(ctx, s.rightX, s.top, s.rightW, s.chartH, 4);
        ctx.clip();
        ctx.drawImage(s.chart, s.rightX, s.top, s.rightW, s.chartH);
        /* Сетка поверх графика: горизонтальные линии уровней */
        ctx.strokeStyle = 'rgba(80,220,160,0.10)';
        ctx.lineWidth = 1;
        for (let i = 1; i < 4; i++) {
            const y = s.top + (s.chartH / 4) * i;
            ctx.beginPath();
            ctx.moveTo(s.rightX, y);
            ctx.lineTo(s.rightX + s.rightW, y);
            ctx.stroke();
        }
        ctx.restore();

        /* Подписи уровней слева от графика */
        ctx.font = s.small + 'px ui-monospace, monospace';
        ctx.fillStyle = '#2f7a63';
        ctx.fillText('48 Mb/s', s.rightX + 4, s.top + s.font * 0.9);
        ctx.fillText('24', s.rightX + 4, s.top + s.chartH * 0.5 + 4);
        ctx.fillText('0', s.rightX + 4, s.top + s.chartH - 5);

        /* Текущее значение крупно справа сверху */
        ctx.font = 'bold ' + Math.round(s.font * 2.0) + 'px ui-monospace, monospace';
        ctx.fillStyle = '#c8ffe0';
        ctx.textAlign = 'right';
        ctx.fillText(speed.toFixed(1), s.rightX + s.rightW - 8, s.top + s.font * 2.0);
        ctx.font = s.small + 'px ui-monospace, monospace';
        ctx.fillStyle = '#2f7a63';
        ctx.fillText('Mb/s', s.rightX + s.rightW - 8, s.top + s.font * 3.1);
        ctx.textAlign = 'left';

        /* --- колонка потоков --- */
        this.drawHosts(ctx, s, t);

        /* --- карта узлов с пакетами --- */
        this.drawMap(ctx, s, t, dt);

        /* --- рамка панели --- */
        ctx.strokeStyle = 'rgba(80,220,160,0.16)';
        ctx.lineWidth = 1;
        this.roundRect(ctx, s.pad * 0.5, s.pad * 0.5, w - s.pad, h - s.pad, 6);
        ctx.stroke();

        SS.vignette(ctx, w, h, 0.80);
    },

    drawGrid(ctx, s) {
        ctx.strokeStyle = 'rgba(40,120,95,0.055)';
        ctx.lineWidth = 1;
        for (let x = 0; x < s.w; x += 48) {
            ctx.beginPath();
            ctx.moveTo(x + 0.5, 0);
            ctx.lineTo(x + 0.5, s.h);
            ctx.stroke();
        }
        for (let y = 0; y < s.h; y += 48) {
            ctx.beginPath();
            ctx.moveTo(0, y + 0.5);
            ctx.lineTo(s.w, y + 0.5);
            ctx.stroke();
        }
    },

    drawHosts(ctx, s, t) {
        const x = s.pad;
        const rowH = Math.min(s.lineH * 1.5, (s.mapY - s.top - s.font * 2) / s.hosts.length);
        let y = s.top + s.font * 1.4;
        ctx.font = s.small + 'px ui-monospace, monospace';

        ctx.fillStyle = '#2f7a63';
        ctx.fillText('HOST / SERVICE / GEO', x, y - s.font * 1.2);

        for (let i = 0; i < s.hosts.length; i++) {
            const hs = s.hosts[i];
            /* Нагрузка гуляет: у каждого свой период и фаза */
            const load = SS.clamp(
                0.5 + 0.5 * Math.sin(t * (0.21 + i * 0.017) + hs.phase),
                0, 1
            ) * hs.level;

            /* Строка: имя, служба, страна */
            ctx.fillStyle = load > 0.62 ? '#ffd479' : '#8ef5c0';
            ctx.fillText(hs.name.slice(0, 15).padEnd(16, ' '), x, y);
            ctx.fillStyle = '#4a9a7c';
            ctx.fillText(hs.svc.padEnd(10, ' '), x + s.leftW * 0.50, y);
            ctx.fillStyle = '#2f7a63';
            ctx.fillText(hs.geo, x + s.leftW * 0.80, y);

            /* Полоска загрузки под строкой: две точки, светящаяся часть */
            const barY = y + s.font * 0.45;
            const barW = s.leftW * 0.86;
            ctx.fillStyle = 'rgba(60,160,125,0.16)';
            ctx.fillRect(x, barY, barW, 2);
            ctx.fillStyle = load > 0.62 ? 'rgba(255,212,121,0.85)' : 'rgba(120,255,190,0.72)';
            ctx.fillRect(x, barY, barW * load, 2);

            y += rowH;
            if (y > s.mapY - s.lineH) break;
        }
    },

    drawMap(ctx, s, t, dt) {
        const { w } = s;
        const x0 = s.rightX;
        const y0 = s.mapY;
        const mw = s.rightW;
        const mh = Math.max(40, s.mapH);

        /* Рамка области */
        ctx.strokeStyle = 'rgba(80,220,160,0.12)';
        ctx.strokeRect(x0, y0, mw, mh);

        /* Узлы: точки в карте. Положение фиксировано, светятся по очереди. */
        const nodes = [];
        for (let i = 0; i < s.hosts.length; i++) {
            const hs = s.hosts[i];
            const nx = x0 + hs.nodeX * mw;
            const ny = y0 + hs.nodeY * mh;
            nodes.push({ x: nx, y: ny, hs });
        }

        /* Пакеты: точка летит по прямой между двумя узлами.
         * Когда p > 1 — пересоздаём на новую пару. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.packets.length; i++) {
            const p = s.packets[i];
            p.p += dt * p.speed;
            if (p.p >= 1) {
                p.p = 0;
                p.from = (s.rnd() * s.hosts.length) | 0;
                p.to = (s.rnd() * s.hosts.length) | 0;
                p.speed = 0.25 + s.rnd() * 0.7;
                p.hue = s.rnd() > 0.8 ? 30 : 165;
            }
            if (p.from === p.to) continue;
            const a = nodes[p.from];
            const b = nodes[p.to];
            if (!a || !b) continue;
            const px = a.x + (b.x - a.x) * p.p;
            const py = a.y + (b.y - a.y) * p.p;

            /* След пакета: короткий отрезок позади точки */
            const q = Math.max(0, p.p - 0.08);
            const qx = a.x + (b.x - a.x) * q;
            const qy = a.y + (b.y - a.y) * q;
            const grad = ctx.createLinearGradient(qx, qy, px, py);
            grad.addColorStop(0, 'hsla(' + p.hue + ',90%,60%,0)');
            grad.addColorStop(1, 'hsla(' + p.hue + ',90%,65%,0.55)');
            ctx.strokeStyle = grad;
            ctx.lineWidth = p.w;
            ctx.beginPath();
            ctx.moveTo(qx, qy);
            ctx.lineTo(px, py);
            ctx.stroke();

            ctx.fillStyle = 'hsla(' + p.hue + ',95%,72%,0.9)';
            ctx.beginPath();
            ctx.arc(px, py, p.w * 0.9, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* Сами узлы и подписи */
        ctx.font = Math.round(s.font * 0.78) + 'px ui-monospace, monospace';
        for (let i = 0; i < nodes.length; i++) {
            const n = nodes[i];
            const pulse = 0.5 + 0.5 * Math.sin(t * 1.3 + i * 1.7);
            ctx.fillStyle = 'rgba(120,255,190,' + (0.25 + pulse * 0.5).toFixed(2) + ')';
            ctx.beginPath();
            ctx.arc(n.x, n.y, 2.2 + pulse * 1.2, 0, SS.TAU);
            ctx.fill();
            ctx.fillStyle = 'rgba(80,180,145,0.55)';
            ctx.fillText(n.hs.geo, n.x + 5, n.y - 4);
        }
    },

    roundRect(ctx, x, y, w, h, r) {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + w - r, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + r);
        ctx.lineTo(x + w, y + h - r);
        ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
        ctx.lineTo(x + r, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - r);
        ctx.lineTo(x, y + r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.closePath();
    },

    uptime(t) {
        const total = 6 * 86400 + 11 * 3600 + Math.floor(t);
        const d = Math.floor(total / 86400);
        const hh = String(Math.floor(total / 3600) % 24).padStart(2, '0');
        const mm = String(Math.floor(total / 60) % 60).padStart(2, '0');
        return d + 'd ' + hh + ':' + mm;
    }
});
