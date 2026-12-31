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
/* Pac-Man — лабиринт, точки, Пакман и призрак-преследователь.
 *
 * Лабиринт генерируется один раз на старте (и при resize): обход в глубину по
 * нечётной сетке, затем ~14 % стен выбивается, чтобы появились петли — иначе
 * аркада выглядит как обычный лабиринт, а не как Pac-Man.
 *
 * Слои (сзади вперёд):
 *   1. ночное поле: градиент, «дыхание» подсветки, цветное зерно
 *   2. стены: offscreen-слой один раз; кладётся дважды — размытый ореол + резкий контур
 *   3. точки и энергетики (крупные, пульсируют)
 *   4. Пакман: круг с вырезанным клином рта, направление — по вектору движения
 *   5. призрак: купол, волнистый низ, глаза с зрачком в сторону погони
 *   6. скан-линии из offscreen-слоя и виньетка
 */
SS.start({
    title: 'Pac-Man',

    init(s) {
        s.seed = (s.seed || 1993) + 7;
        s.random = SS.rng(s.seed);

        // Сетка лабиринта: GW×GH ячеек, разметка — (2GW+1)×(2GH+1) символов
        s.GW = 17;
        s.GH = 9;
        s.mw = s.GW * 2 + 1;
        s.mh = s.GH * 2 + 1;

        const cs = Math.min((s.w * 0.90) / s.mw, (s.h * 0.82) / s.mh);
        s.cs = cs;
        s.ox = (s.w - s.mw * cs) * 0.5;
        s.oy = (s.h - s.mh * cs) * 0.5;

        // Скан-линии — один раз в offscreen
        s.scan = document.createElement('canvas');
        s.scan.width = 8;
        s.scan.height = Math.max(3, Math.round(s.h));
        const sc = s.scan.getContext('2d');
        sc.fillStyle = 'rgba(0,0,0,0.26)';
        for (let y = 0; y < s.scan.height; y += 3) sc.fillRect(0, y, 8, 1);
        s.scanPattern = null;

        // Цветное зерно
        s.grain = document.createElement('canvas');
        s.grain.width = 180;
        s.grain.height = 180;
        const gr = s.grain.getContext('2d');
        const img = gr.createImageData(180, 180);
        for (let i = 0; i < img.data.length; i += 4) {
            const a = s.random();
            const b = s.random();
            const c = s.random();
            img.data[i] = 8 + a * 150;
            img.data[i + 1] = 10 + b * 170;
            img.data[i + 2] = 30 + c * 220;
            img.data[i + 3] = 255;
        }
        gr.putImageData(img, 0, 0);
        s.grainPattern = null;

        this.buildMaze(s);
        this.paintWalls(s);
        this.spawnActors(s);
    },

    /* ---------------- лабиринт ---------------- */

    buildMaze(s) {
        const mw = s.mw;
        const mh = s.mh;
        const grid = new Uint8Array(mw * mh).fill(1);
        const at = (x, y) => y * mw + x;
        const rnd = s.random;

        // Обход в глубину по ячейкам с шагом 2
        const stack = [[1, 1]];
        grid[at(1, 1)] = 0;
        while (stack.length) {
            const [cx, cy] = stack[stack.length - 1];
            const dirs = [[2, 0], [-2, 0], [0, 2], [0, -2]];
            // Перемешиваем направления сидом
            for (let i = dirs.length - 1; i > 0; i--) {
                const j = (rnd() * (i + 1)) | 0;
                const tmp = dirs[i];
                dirs[i] = dirs[j];
                dirs[j] = tmp;
            }

            let moved = false;
            for (let i = 0; i < dirs.length; i++) {
                const nx = cx + dirs[i][0];
                const ny = cy + dirs[i][1];
                if (nx <= 0 || ny <= 0 || nx >= mw - 1 || ny >= mh - 1) continue;
                if (grid[at(nx, ny)] === 0) continue;
                grid[at(cx + dirs[i][0] / 2, cy + dirs[i][1] / 2)] = 0;
                grid[at(nx, ny)] = 0;
                stack.push([nx, ny]);
                moved = true;
                break;
            }
            if (!moved) stack.pop();
        }

        // Петли: выбиваем часть стен между двумя открытыми клетками
        for (let y = 1; y < mh - 1; y++) {
            for (let x = 1; x < mw - 1; x++) {
                if (grid[at(x, y)] === 0) continue;
                const hOpen = grid[at(x - 1, y)] === 0 && grid[at(x + 1, y)] === 0;
                const vOpen = grid[at(x, y - 1)] === 0 && grid[at(x, y + 1)] === 0;
                if ((hOpen || vOpen) && rnd() < 0.14) grid[at(x, y)] = 0;
            }
        }

        s.grid = grid;
        s.open = [];
        for (let y = 1; y < mh - 1; y++) {
            for (let x = 1; x < mw - 1; x++) {
                if (grid[at(x, y)] === 0) s.open.push({ x: x, y: y });
            }
        }
    },

    /** Стены в offscreen-слой: тёмная заливка + светлая кромка по границе с коридором. */
    paintWalls(s) {
        const cs = s.cs;
        const mw = s.mw;
        const mh = s.mh;
        const pad = Math.ceil(cs * 0.5);
        const layer = document.createElement('canvas');
        layer.width = Math.ceil(mw * cs + pad * 2);
        layer.height = Math.ceil(mh * cs + pad * 2);
        const c = layer.getContext('2d');
        c.translate(pad, pad);

        const at = (x, y) => y * mw + x;
        const solid = (x, y) => x < 0 || y < 0 || x >= mw || y >= mh || s.grid[at(x, y)] === 1;

        // Тело стен: блок чуть шире клетки — коридоры сужаются, стены массивнее
        const e = cs * 0.08;
        for (let y = 0; y < mh; y++) {
            for (let x = 0; x < mw; x++) {
                if (!solid(x, y)) continue;
                c.fillStyle = '#070d2b';
                c.fillRect(x * cs - e, y * cs - e, cs + e * 2, cs + e * 2);
            }
        }

        // Кромки: только там, где стена граничит с коридором. Это и есть рисунок стен.
        c.lineCap = 'round';
        c.lineJoin = 'round';
        c.lineWidth = Math.max(1.6, cs * 0.09);

        // Сначала тусклый широкий контур
        c.strokeStyle = 'rgba(46,86,230,0.55)';
        c.beginPath();
        this.traceWallEdges(c, s, solid, cs, mw, mh);
        c.stroke();

        // Затем тонкая яркая линия поверх — неоновый кант
        c.lineWidth = Math.max(0.9, cs * 0.04);
        c.strokeStyle = '#8db6ff';
        c.beginPath();
        this.traceWallEdges(c, s, solid, cs, mw, mh);
        c.stroke();

        s.wallLayer = layer;
        s.wallPad = pad;
    },

    /** Общий путь по граням стен, обращённым к коридору. */
    traceWallEdges(c, s, solid, cs, mw, mh) {
        for (let y = 0; y < mh; y++) {
            for (let x = 0; x < mw; x++) {
                if (!solid(x, y)) continue;
                const x0 = x * cs;
                const y0 = y * cs;
                const x1 = x0 + cs;
                const y1 = y0 + cs;
                // Только внешние грани: сосед — коридор или край поля
                if (!solid(x, y - 1)) { c.moveTo(x0, y0); c.lineTo(x1, y0); }
                if (!solid(x, y + 1)) { c.moveTo(x0, y1); c.lineTo(x1, y1); }
                if (!solid(x - 1, y)) { c.moveTo(x0, y0); c.lineTo(x0, y1); }
                if (!solid(x + 1, y)) { c.moveTo(x1, y0); c.lineTo(x1, y1); }
            }
        }
    },

    /* ---------------- персонажи и точки ---------------- */

    spawnActors(s) {
        const rnd = s.random;

        // Точки: все открытые клетки, кроме стартовой позиции Пакмана
        const start = s.open[(rnd() * s.open.length) | 0];
        s.dots = new Map();
        for (let i = 0; i < s.open.length; i++) {
            const cell = s.open[i];
            if (cell.x === start.x && cell.y === start.y) continue;
            s.dots.set(cell.y * s.mw + cell.x, 1);
        }

        // Четыре энергетика — самые дальние от центра клетки
        const corners = [
            { x: 1, y: 1 },
            { x: s.mw - 2, y: 1 },
            { x: 1, y: s.mh - 2 },
            { x: s.mw - 2, y: s.mh - 2 }
        ];
        for (let i = 0; i < corners.length; i++) {
            const cell = this.nearestOpen(s, corners[i].x, corners[i].y);
            if (cell) s.dots.set(cell.y * s.mw + cell.x, 2);
        }

        s.pac = { cx: start.x, cy: start.y, x: start.x, y: start.y, dir: { x: 1, y: 0 }, prog: 0, mouth: 0 };
        const gstart = this.nearestOpen(s, start.x, start.y + 4) || start;
        s.ghost = { cx: gstart.x, cy: gstart.y, x: gstart.x, y: gstart.y, dir: { x: 0, y: 1 }, prog: 0 };
        s.trail = [];
        s.flash = 0;
    },

    nearestOpen(s, x, y) {
        let best = null;
        let bestD = 1e9;
        for (let i = 0; i < s.open.length; i++) {
            const c = s.open[i];
            const d = (c.x - x) * (c.x - x) + (c.y - y) * (c.y - y);
            if (d < bestD) {
                bestD = d;
                best = c;
            }
        }
        return best;
    },

    isOpen(s, x, y) {
        if (x < 0 || y < 0 || x >= s.mw || y >= s.mh) return false;
        return s.grid[y * s.mw + x] === 0;
    },

    /** Волна расстояний от клетки по коридорам (BFS). */
    bfs(s, sx, sy) {
        const mw = s.mw;
        const dist = new Int16Array(mw * s.mh).fill(-1);
        const queue = new Int32Array(mw * s.mh);
        let head = 0;
        let tail = 0;
        dist[sy * mw + sx] = 0;
        queue[tail++] = sy * mw + sx;

        while (head < tail) {
            const cur = queue[head++];
            const cx = cur % mw;
            const cy = (cur / mw) | 0;
            const d = dist[cur] + 1;
            if (this.isOpen(s, cx + 1, cy) && dist[cur + 1] < 0) { dist[cur + 1] = d; queue[tail++] = cur + 1; }
            if (this.isOpen(s, cx - 1, cy) && dist[cur - 1] < 0) { dist[cur - 1] = d; queue[tail++] = cur - 1; }
            if (this.isOpen(s, cx, cy + 1) && dist[cur + mw] < 0) { dist[cur + mw] = d; queue[tail++] = cur + mw; }
            if (this.isOpen(s, cx, cy - 1) && dist[cur - mw] < 0) { dist[cur - mw] = d; queue[tail++] = cur - mw; }
        }
        return dist;
    },

    /* ---------------- шаг ---------------- */

    frame(s) {
        this.update(s);
        this.draw(s);
    },

    update(s) {
        const dt = s.dt;
        const pacSpeed = 4.2;
        const ghostSpeed = 4.35;

        this.stepPac(s, pacSpeed * dt);
        this.stepGhost(s, ghostSpeed * dt);
        s.flash = Math.max(0, s.flash - dt * 1.6);
    },

    stepPac(s, amount) {
        const p = s.pac;
        p.mouth += amount * 2.4;
        if (p.mouth > 1) p.mouth -= 1;

        p.prog += amount;
        if (p.prog < 1) {
            p.x = p.cx + p.dir.x * p.prog;
            p.y = p.cy + p.dir.y * p.prog;
            return;
        }

        // Дошли до центра следующей клетки
        p.cx += p.dir.x;
        p.cy += p.dir.y;
        p.x = p.cx;
        p.y = p.cy;
        p.prog = 0;

        // Съедаем точку
        const key = p.cy * s.mw + p.cx;
        if (s.dots.has(key)) {
            s.dots.delete(key);
            if (s.dots.size === 0) {
                // Лабиринт очищен — заново раскладываем точки и мигаем
                for (let i = 0; i < s.open.length; i++) {
                    const cell = s.open[i];
                    if (cell.x === p.cx && cell.y === p.cy) continue;
                    s.dots.set(cell.y * s.mw + cell.x, 1);
                }
                s.flash = 1;
            }
        }

        s.trail.push({ x: p.cx, y: p.cy });
        if (s.trail.length > 40) s.trail.shift();

        const next = this.pickPacDir(s);
        if (next) p.dir = next;
    },

    pickPacDir(s) {
        const p = s.pac;
        const dist = this.bfs(s, p.cx, p.cy);

        // Ближайшая точка
        let bestD = 1e9;
        for (const [key, kind] of s.dots) {
            const d = dist[key];
            if (d < 0) continue;
            // Крупные энергетики притягивают сильнее на той же дистанции
            const score = kind === 2 ? d - 6 : d;
            if (score < bestD) bestD = score;
        }
        if (bestD > 1e8) bestD = 0;

        const dirs = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }];
        let best = null;
        let bestScore = 1e9;
        for (let i = 0; i < dirs.length; i++) {
            const d = dirs[i];
            const nx = p.cx + d.x;
            const ny = p.cy + d.y;
            if (!this.isOpen(s, nx, ny)) continue;
            let score = dist[ny * s.mw + nx];
            if (score < 0) continue;
            // Не разворачиваться без нужды — иначе дёргается на месте
            if (d.x === -p.dir.x && d.y === -p.dir.y) score += 8;
            if (score < bestScore) {
                bestScore = score;
                best = d;
            }
        }
        return best;
    },

    stepGhost(s, amount) {
        const g = s.ghost;
        g.prog += amount;
        if (g.prog < 1) {
            g.x = g.cx + g.dir.x * g.prog;
            g.y = g.cy + g.dir.y * g.prog;
            return;
        }
        g.cx += g.dir.x;
        g.cy += g.dir.y;
        g.x = g.cx;
        g.y = g.cy;
        g.prog = 0;

        // Идёт ровно по следам Пакмана — так и выглядит погоня по коридору
        if (s.trail.length > 1) {
            const head = s.trail[0];
            if (head.x === g.cx && head.y === g.cy) s.trail.shift();
        }

        const next = this.pickGhostDir(s);
        if (next) g.dir = next;
    },

    pickGhostDir(s) {
        const g = s.ghost;
        const dirs = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }];

        // Цель — следующая клетка следа, иначе сам Пакман
        let target = s.trail.length ? s.trail[0] : { x: s.pac.cx, y: s.pac.cy };

        // След мог отстать: если целевая клетка не соседняя, берём BFS к ней
        const adjacent = Math.abs(target.x - g.cx) + Math.abs(target.y - g.cy) === 1;
        if (adjacent) {
            return { x: target.x - g.cx, y: target.y - g.cy };
        }

        const dist = this.bfs(s, target.x, target.y);
        let best = null;
        let bestScore = 1e9;
        for (let i = 0; i < dirs.length; i++) {
            const d = dirs[i];
            const nx = g.cx + d.x;
            const ny = g.cy + d.y;
            if (!this.isOpen(s, nx, ny)) continue;
            let score = dist[ny * s.mw + nx];
            if (score < 0) continue;
            if (d.x === -g.dir.x && d.y === -g.dir.y) score += 6;
            if (score < bestScore) {
                bestScore = score;
                best = d;
            }
        }
        return best;
    },

    /* ---------------- рисование ---------------- */

    draw(s) {
        const { ctx, w, h, t } = s;

        /* 1. Фон */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.hypot(w, h) * 0.68);
        bg.addColorStop(0, '#101a44');
        bg.addColorStop(0.42, '#0a1030');
        bg.addColorStop(0.76, '#060a1e');
        bg.addColorStop(1, '#02030a');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Дыхание подсветки за лабиринтом, период ~15 с
        const breath = 0.5 + 0.5 * Math.sin(t * 0.42);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, h * 0.5, Math.max(w, h) * 0.52, 'rgba(40,70,190,0.55)', 0.12 + 0.07 * breath);
        if (s.flash > 0) {
            SS.glow(ctx, w * 0.5, h * 0.5, Math.max(w, h) * 0.6, 'rgba(180,220,255,0.6)', 0.34 * s.flash);
        }
        ctx.restore();

        // Зерно
        if (!s.grainPattern) s.grainPattern = ctx.createPattern(s.grain, 'repeat');
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.24;
        ctx.fillStyle = s.grainPattern;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();

        /* 2. Стены: размытый ореол + резкий слой */
        const pad = s.wallPad;
        const dx = s.ox - pad;
        const dy = s.oy - pad;
        const dw = s.wallLayer.width;
        const dh = s.wallLayer.height;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(10 * s.quality) + 'px)';
        ctx.globalAlpha = 0.44;
        ctx.drawImage(s.wallLayer, dx, dy, dw, dh);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.drawImage(s.wallLayer, dx, dy, dw, dh);
        ctx.restore();

        /* 3. Точки */
        this.drawDots(s, t);

        /* 4–5. Персонажи */
        this.drawPac(s, t);
        this.drawGhost(s, t);

        /* 6. Финал */
        if (!s.scanPattern) s.scanPattern = ctx.createPattern(s.scan, 'repeat');
        ctx.globalAlpha = 0.5;
        ctx.fillStyle = s.scanPattern;
        ctx.fillRect(0, 0, w, h);
        ctx.globalAlpha = 1;

        SS.vignette(ctx, w, h, 0.82);
    },

    drawDots(s, t) {
        const { ctx } = s;
        const cs = s.cs;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (const [key, kind] of s.dots) {
            const x = key % s.mw;
            const y = (key / s.mw) | 0;
            const px = s.ox + (x + 0.5) * cs;
            const py = s.oy + (y + 0.5) * cs;

            if (kind === 2) {
                // Энергетик: крупный, пульсирует
                const pulse = 0.62 + 0.38 * Math.sin(t * 4.2 + x + y);
                const r = cs * (0.17 + 0.05 * pulse);
                SS.glow(ctx, px, py, r * 5, 'rgba(255,210,110,0.6)', 0.34 * pulse);
                ctx.fillStyle = 'rgba(255,240,190,' + (0.72 + 0.28 * pulse).toFixed(3) + ')';
                ctx.beginPath();
                ctx.arc(px, py, r, 0, SS.TAU);
                ctx.fill();
            } else {
                const r = Math.max(1.2, cs * 0.075);
                SS.glow(ctx, px, py, r * 4, 'rgba(255,226,150,0.55)', 0.26);
                ctx.fillStyle = 'rgba(255,236,186,0.92)';
                ctx.beginPath();
                ctx.arc(px, py, r, 0, SS.TAU);
                ctx.fill();
            }
        }
        ctx.restore();
    },

    drawPac(s, t) {
        const { ctx } = s;
        const cs = s.cs;
        const p = s.pac;
        const px = s.ox + (p.x + 0.5) * cs;
        const py = s.oy + (p.y + 0.5) * cs;
        const r = cs * 0.46;

        // Рот открывается и закрывается, пока Пакман в движении
        const open = 0.06 + 0.34 * Math.abs(Math.sin(p.mouth * Math.PI));
        const ang = Math.atan2(p.dir.y, p.dir.x);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, px, py, r * 3.4, 'rgba(255,214,40,0.6)', 0.34);
        ctx.restore();

        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(ang);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, r, open, SS.TAU - open);
        ctx.closePath();

        const g = ctx.createRadialGradient(-r * 0.28, -r * 0.3, r * 0.1, 0, 0, r);
        g.addColorStop(0, '#fff8c4');
        g.addColorStop(0.55, '#ffe01e');
        g.addColorStop(1, '#e8a600');
        ctx.fillStyle = g;
        ctx.fill();

        ctx.strokeStyle = 'rgba(255,250,210,0.55)';
        ctx.lineWidth = Math.max(0.8, cs * 0.03);
        ctx.stroke();
        ctx.restore();
    },

    drawGhost(s, t) {
        const { ctx } = s;
        const cs = s.cs;
        const g0 = s.ghost;
        const px = s.ox + (g0.x + 0.5) * cs;
        const py = s.oy + (g0.y + 0.5) * cs;
        const r = cs * 0.44;

        const phase = t * 6;
        const dx = s.pac.x - g0.x;
        const dy = s.pac.y - g0.y;
        const len = Math.hypot(dx, dy) || 1;
        const lookX = (dx / len) * r * 0.16;
        const lookY = (dy / len) * r * 0.16;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, px, py, r * 3.2, 'rgba(255,110,200,0.55)', 0.30);
        ctx.restore();

        ctx.save();
        // Тело: купол сверху и четыре волны снизу
        ctx.beginPath();
        ctx.arc(px, py - r * 0.16, r, Math.PI, 0);
        ctx.lineTo(px + r, py + r * 0.66);

        const humps = 4;
        const hw = (r * 2) / humps;
        for (let i = 0; i < humps; i++) {
            const x1 = px + r - hw * i;
            const x2 = x1 - hw;
            const wob = Math.sin(phase + i * 1.4) * r * 0.13;
            ctx.quadraticCurveTo(x1 - hw * 0.5, py + r * 0.66 + r * 0.34 + wob, x2, py + r * 0.66);
        }
        ctx.closePath();

        const body = ctx.createLinearGradient(px, py - r, px, py + r);
        body.addColorStop(0, '#ff9ade');
        body.addColorStop(0.55, '#ff5fbe');
        body.addColorStop(1, '#c92a86');
        ctx.fillStyle = body;
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,214,240,0.42)';
        ctx.lineWidth = Math.max(0.7, cs * 0.026);
        ctx.stroke();

        // Глаза
        const ex = r * 0.36;
        const ey = -r * 0.20;
        const ew = r * 0.27;
        const eh = r * 0.34;
        for (let side = -1; side <= 1; side += 2) {
            ctx.beginPath();
            ctx.ellipse(px + side * ex, py + ey, ew, eh, 0, 0, SS.TAU);
            ctx.fillStyle = '#f6f8ff';
            ctx.fill();

            ctx.beginPath();
            ctx.arc(px + side * ex + lookX, py + ey + lookY, r * 0.13, 0, SS.TAU);
            ctx.fillStyle = '#1b2a8a';
            ctx.fill();
        }
        ctx.restore();
    }
});
