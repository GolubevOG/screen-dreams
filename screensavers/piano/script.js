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
/* Piano — пианино-ролл, который играет сам.
 *
 * Слои (сзади вперёд):
 *   1. фон: тёмно-фиолетовый градиент с дышащим свечением и боке
 *   2. пианино-ролл: ноты падают сверху вниз, каждая — вытянутая светящаяся плашка
 *   3. линия удара: горизонтальная светящаяся полоса над клавишами
 *   4. клавиши: белые и чёрные, вспыхивают при попадании ноты
 *   5. волны-круги над нажатой клавишей
 *   6. нотная пыль и виньетка
 *
 * Музыка: пентатоника ля-минор (A C D E G) с октавами. Мелодия строится
 * марковским блужданием по ступеням с шагом преимущественно ±1..2, поэтому
 * звучит связно. Аккорды — трезвучия из той же пентатоники (без полутонов),
 * бас играет на сильных долях.
 *
 * Интерактив: клик по клавише «играет» её — вспышка, волна, пачка нот.
 */
SS.start({
    title: 'Piano',

    init(s) {
        s.random = SS.rng(20260126);

        // Раскладка: 15 белых клавиш пентатоники на экран
        s.whiteCount = 15;
        s.keyTop = s.h * 0.815;
        s.keyH = s.h - s.keyTop;
        s.keyW = s.w / s.whiteCount;

        // Ступени пентатоники в полутонах от A: A C D E G
        s.scale = [0, 3, 5, 7, 10];
        s.baseMidi = 57; // A3

        // Клавиши: каждая белая — одна ступень, сдвинутая по октавам
        s.keys = [];
        for (let i = 0; i < s.whiteCount; i++) {
            const step = i % 5;
            const oct = Math.floor(i / 5);
            const midi = s.baseMidi + s.scale[step] + oct * 12;
            s.keys.push({
                x: i * s.keyW,
                w: s.keyW,
                midi: midi,
                // Высота тона → оттенок: низкие синие, высокие бирюзовые
                hue: 198 + (i / s.whiteCount) * 96,
                lit: 0,
                wave: 0
            });
        }

        // Падающие ноты
        s.notes = [];
        s.waves = [];
        s.sparks = [];
        s.spawnTimer = 0.5;
        s.melodyIndex = 7;
        s.chordEvery = 4;
        s.noteCount = 0;

        // Скорость падения: нота проходит экран примерно за 2.6 секунды
        s.fallTime = 2.6;
        s.wellTop = -s.h * 0.10;

        // Боке и пыль фона
        s.bokeh = [];
        for (let i = 0; i < 16; i++) {
            s.bokeh.push({
                x: s.random() * s.w,
                y: s.random() * s.h * 0.85,
                r: s.h * (0.05 + s.random() * 0.14),
                hue: 210 + s.random() * 120,
                a: 0.04 + s.random() * 0.07,
                phase: s.random() * SS.TAU,
                vx: (s.random() - 0.5) * 7,
                vy: (s.random() - 0.5) * 5
            });
        }
        s.motes = [];
        for (let i = 0; i < 70; i++) {
            s.motes.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.5 + s.random() * 1.6,
                a: 0.05 + s.random() * 0.16,
                vy: -6 - s.random() * 18,
                phase: s.random() * SS.TAU
            });
        }

        // Прогрев: ролл уже полон нотами, часть клавиш светится
        this.warmUp(s);
    },

    /** Заполняет ролл нотами в разных точках падения. */
    warmUp(s) {
        for (let i = 0; i < 26; i++) {
            const idx = Math.floor(s.random() * s.whiteCount);
            const note = this.makeNote(s, idx, 1);
            // Раскидываем по всей высоте падения
            note.progress = 0.05 + (i / 26) * 0.88 + s.random() * 0.03;
            note.y = s.wellTop + note.progress * (s.keyTop - s.wellTop);
            s.notes.push(note);
        }
        // Несколько клавиш уже «звучат»
        for (let i = 0; i < s.keys.length; i++) {
            const k = s.keys[i];
            if (s.random() < 0.26) {
                k.lit = 0.35 + s.random() * 0.5;
                k.wave = 0.3 + s.random() * 0.35;
            }
        }
        // Пара волн в воздухе
        for (let i = 0; i < 5; i++) {
            const k = s.keys[Math.floor(s.random() * s.whiteCount)];
            s.waves.push({
                x: k.x + k.w * 0.5,
                y: s.keyTop,
                r: k.w * 0.4,
                life: 0.35 + s.random() * 0.5,
                hue: k.hue
            });
        }
    },

    /** Нота для клавиши keyIndex. */
    makeNote(s, keyIndex, vel) {
        const key = s.keys[keyIndex];
        return {
            keyIndex: keyIndex,
            x: key.x + key.w * 0.5,
            y: s.wellTop,
            w: key.w * 0.46,
            vel: vel,
            hue: key.hue,
            progress: 0,
            len: s.h * (0.045 + s.random() * 0.085)
        };
    },

    /** Очередная нота в мелодии: марковское блуждание по пентатонике. */
    spawnNote(s) {
        const r = s.random();
        let delta;
        if (r < 0.42) delta = s.random() < 0.5 ? 1 : -1;
        else if (r < 0.72) delta = s.random() < 0.5 ? 2 : -2;
        else if (r < 0.88) delta = 0;
        else delta = s.random() < 0.5 ? 4 : -4;

        s.melodyIndex = SS.clamp(s.melodyIndex + delta, 0, s.whiteCount - 1);
        s.notes.push(this.makeNote(s, s.melodyIndex, 1));
        s.noteCount++;

        // Аккорд: две ноты выше на сильной доле, плюс бас
        if (s.noteCount % s.chordEvery === 0) {
            const third = Math.min(s.whiteCount - 1, s.melodyIndex + 2);
            const fifth = Math.min(s.whiteCount - 1, s.melodyIndex + 4);
            const noteB = this.makeNote(s, third, 0.62);
            noteB.progress = -0.012;
            s.notes.push(noteB);
            const noteC = this.makeNote(s, fifth, 0.55);
            noteC.progress = -0.024;
            s.notes.push(noteC);

            if (s.random() < 0.75) {
                const bass = Math.floor(s.random() * 4);
                const bn = this.makeNote(s, bass, 0.85);
                bn.len = s.h * 0.13;
                s.notes.push(bn);
            }
        }
    },

    onPointerDown(p, s) {
        // Определяем клавишу по X
        const idx = SS.clamp(Math.floor(p.x / s.keyW), 0, s.whiteCount - 1);
        const key = s.keys[idx];
        key.lit = 1;
        key.wave = 1;
        s.waves.push({
            x: key.x + key.w * 0.5,
            y: s.keyTop,
            r: key.w * 0.4,
            life: 1,
            hue: key.hue
        });

        // Отклик: три ноты аккордом в этой области
        s.notes.push(this.makeNote(s, idx, 1));
        const up = Math.min(s.whiteCount - 1, idx + 2);
        const up2 = Math.min(s.whiteCount - 1, idx + 4);
        s.notes.push(this.makeNote(s, up, 0.7));
        s.notes.push(this.makeNote(s, up2, 0.6));

        for (let i = 0; i < 18; i++) {
            const a = -Math.PI / 2 + (s.random() - 0.5) * 2.4;
            const sp = s.h * (0.15 + s.random() * 0.45);
            s.sparks.push({
                x: key.x + key.w * 0.5 + (s.random() - 0.5) * key.w * 0.6,
                y: s.keyTop,
                vx: Math.cos(a) * sp,
                vy: Math.sin(a) * sp,
                life: 0.5 + s.random() * 0.5,
                max: 1,
                hue: key.hue + (s.random() - 0.5) * 30
            });
        }
    },

    frame(s) {
        const dt = s.dt;

        // Спавн нот: интервал плавает, чтобы ритм не был метрономом
        s.spawnTimer -= dt;
        if (s.spawnTimer <= 0) {
            this.spawnNote(s);
            s.spawnTimer = 0.13 + s.random() * 0.20;
        }

        this.stepNotes(s, dt);
        this.stepVisuals(s, dt);
        this.draw(s);
    },

    stepNotes(s, dt) {
        const span = s.keyTop - s.wellTop;
        for (let i = s.notes.length - 1; i >= 0; i--) {
            const n = s.notes[i];
            n.progress += dt / s.fallTime;
            n.y = s.wellTop + n.progress * span;

            // Нижняя кромка ноты дошла до линии удара
            const hitY = s.keyTop - n.len * 0.5;
            if (n.y >= hitY) {
                this.hit(s, n);
                s.notes.splice(i, 1);
                continue;
            }
            if (n.progress > 1.4) s.notes.splice(i, 1);
        }
    },

    hit(s, n) {
        const key = s.keys[n.keyIndex];
        if (!key) return;
        key.lit = Math.min(1, key.lit + n.vel);
        key.wave = Math.min(1, key.wave + n.vel * 0.8);

        s.waves.push({
            x: key.x + key.w * 0.5,
            y: s.keyTop,
            r: key.w * 0.35,
            life: 1,
            hue: key.hue
        });

        const nsparks = n.vel > 0.9 ? 7 : 4;
        for (let i = 0; i < nsparks; i++) {
            const a = -Math.PI / 2 + (s.random() - 0.5) * 2.0;
            const sp = s.h * (0.10 + s.random() * 0.28);
            s.sparks.push({
                x: n.x + (s.random() - 0.5) * n.w,
                y: s.keyTop,
                vx: Math.cos(a) * sp,
                vy: Math.sin(a) * sp,
                life: 0.35 + s.random() * 0.4,
                max: 0.75,
                hue: key.hue + (s.random() - 0.5) * 24
            });
        }
    },

    stepVisuals(s, dt) {
        for (let i = 0; i < s.keys.length; i++) {
            const k = s.keys[i];
            k.lit = Math.max(0, k.lit - dt * 2.2);
            k.wave = Math.max(0, k.wave - dt * 1.5);
        }
        for (let i = s.waves.length - 1; i >= 0; i--) {
            const w = s.waves[i];
            w.life -= dt * 1.5;
            if (w.life <= 0) s.waves.splice(i, 1);
        }
        for (let i = s.sparks.length - 1; i >= 0; i--) {
            const p = s.sparks[i];
            p.life -= dt;
            if (p.life <= 0) {
                s.sparks.splice(i, 1);
                continue;
            }
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.vy += s.h * 0.55 * dt;
            p.vx *= 1 - 1.4 * dt;
        }
        for (let i = 0; i < s.motes.length; i++) {
            const m = s.motes[i];
            m.y += m.vy * dt;
            if (m.y < -8) {
                m.y = s.h + 8;
                m.x = s.random() * s.w;
            }
        }
        for (let i = 0; i < s.bokeh.length; i++) {
            const b = s.bokeh[i];
            b.x += b.vx * dt;
            b.y += b.vy * dt;
            if (b.x < -b.r) b.x = s.w + b.r;
            else if (b.x > s.w + b.r) b.x = -b.r;
            if (b.y < -b.r) b.y = s.h + b.r;
            else if (b.y > s.h + b.r) b.y = -b.r;
        }
    },

    /* ---------------- отрисовка ---------------- */

    draw(s) {
        const { ctx, w, h, t } = s;

        // 1. Фон
        const bg = ctx.createLinearGradient(0, 0, w * 0.25, h);
        bg.addColorStop(0, '#100a26');
        bg.addColorStop(0.28, '#0c0a24');
        bg.addColorStop(0.55, '#080a1c');
        bg.addColorStop(1, '#03040c');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        const breathe = 0.5 + 0.5 * Math.sin(t * 0.21);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, h * 0.30, w * 0.60, 'rgba(80,60,190,0.55)', 0.11 + breathe * 0.06);
        SS.glow(ctx, w * 0.20, h * 0.72, w * 0.36, 'rgba(30,110,180,0.5)', 0.06 + breathe * 0.04);
        SS.glow(ctx, w * 0.84, h * 0.62, w * 0.34, 'rgba(150,60,170,0.45)', 0.05 + breathe * 0.035);
        ctx.restore();

        // Боке
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.bokeh.length; i++) {
            const b = s.bokeh[i];
            const a = b.a * (0.55 + 0.45 * Math.sin(t * 0.5 + b.phase));
            SS.glow(ctx, b.x, b.y, b.r, SS.hsl(b.hue, 85, 66), a);
        }
        ctx.restore();

        // Пыль
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.motes.length; i++) {
            const m = s.motes[i];
            const a = m.a * (0.5 + 0.5 * Math.sin(t * 1.5 + m.phase));
            ctx.fillStyle = 'rgba(190,200,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(m.x, m.y, m.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        // 2. Вертикальные направляющие каналов
        this.drawLanes(s);

        // 3. Ноты
        this.drawNotes(s);

        // 4. Линия удара
        this.drawHitLine(s);

        // 5. Волны над клавишами
        this.drawWaves(s);

        // 6. Клавиши
        this.drawKeys(s);

        // 7. Искры
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.sparks.length; i++) {
            const p = s.sparks[i];
            const a = Math.max(0, p.life / p.max);
            ctx.fillStyle = SS.hsl(p.hue, 95, 72, a);
            ctx.beginPath();
            ctx.arc(p.x, p.y, 1.8 * (0.4 + a), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        // 8. Свечение над клавиатурой — «зал»
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const hall = ctx.createLinearGradient(0, s.keyTop - h * 0.22, 0, s.keyTop);
        hall.addColorStop(0, 'rgba(120,90,255,0)');
        hall.addColorStop(1, 'rgba(140,110,255,0.09)');
        ctx.fillStyle = hall;
        ctx.fillRect(0, s.keyTop - h * 0.22, w, h * 0.22);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.62);
    },

    drawLanes(s) {
        const ctx = s.ctx;
        ctx.save();
        // Едва заметные вертикальные полосы по каналам клавиш
        for (let i = 0; i < s.keys.length; i++) {
            const k = s.keys[i];
            if (i % 2 === 0) {
                ctx.fillStyle = 'rgba(140,160,255,0.014)';
                ctx.fillRect(k.x, 0, k.w, s.keyTop);
            }
            ctx.strokeStyle = 'rgba(150,170,255,0.045)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(Math.round(k.x) + 0.5, s.h * 0.10);
            ctx.lineTo(Math.round(k.x) + 0.5, s.keyTop);
            ctx.stroke();
        }
        ctx.restore();
    },

    drawNotes(s) {
        const ctx = s.ctx;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.notes.length; i++) {
            const n = s.notes[i];
            // Чем ближе к клавиатуре, тем ярче — нота «разгорается»
            const near = SS.clamp(n.progress, 0, 1);
            const alpha = (0.30 + near * 0.62) * (0.75 + n.vel * 0.25);
            const wd = n.w * (0.85 + near * 0.25);
            const hh = n.len * (0.6 + near * 0.7);
            const x = n.x - wd * 0.5;
            const y = n.y - hh * 0.5;
            const r = wd * 0.42;

            // Мягкий ореол
            ctx.save();
            ctx.globalAlpha = alpha * 0.30;
            SS.glow(ctx, n.x, n.y, wd * 1.5, SS.hsl(n.hue, 95, 62), 0.55);
            ctx.restore();

            // Тело ноты
            const grad = ctx.createLinearGradient(x, y, x, y + hh);
            grad.addColorStop(0, SS.hsl(n.hue, 95, 74, alpha * 0.55));
            grad.addColorStop(0.45, SS.hsl(n.hue, 92, 62, alpha * 0.85));
            grad.addColorStop(1, SS.hsl(n.hue, 95, 80, alpha));
            ctx.fillStyle = grad;
            ctx.beginPath();
            this.roundRect(ctx, x, y, wd, hh, r);
            ctx.fill();

            // Яркая кромка снизу — «голова» ноты
            ctx.fillStyle = SS.hsl(n.hue + 10, 100, 92, alpha * 0.9);
            ctx.beginPath();
            this.roundRect(ctx, x + wd * 0.12, y + hh * 0.80, wd * 0.76, hh * 0.18, r * 0.6);
            ctx.fill();
        }
        ctx.restore();
    },

    drawHitLine(s) {
        const ctx = s.ctx;
        const y = s.keyTop;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const pulse = 0.5 + 0.5 * Math.sin(s.t * 1.6);
        const g = ctx.createLinearGradient(0, 0, s.w, 0);
        g.addColorStop(0, 'rgba(120,160,255,0.05)');
        g.addColorStop(0.5, 'rgba(190,210,255,' + (0.30 + pulse * 0.18).toFixed(3) + ')');
        g.addColorStop(1, 'rgba(180,140,255,0.05)');
        ctx.fillStyle = g;
        ctx.fillRect(0, y - 1.5, s.w, 3);
        ctx.restore();
    },

    drawWaves(s) {
        const ctx = s.ctx;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.waves.length; i++) {
            const w = s.waves[i];
            const a = w.life * w.life;
            const rr = w.r * (1 + (1 - w.life) * 3.4);
            ctx.strokeStyle = SS.hsl(w.hue, 95, 82, a * 0.44);
            ctx.lineWidth = Math.max(1, 2.2 * w.life);
            ctx.beginPath();
            ctx.arc(w.x, w.y, rr, 0, SS.TAU);
            ctx.stroke();
        }
        ctx.restore();
    },

    drawKeys(s) {
        const ctx = s.ctx;
        const top = s.keyTop;
        const kh = s.keyH;

        // Подложка клавиатуры
        const base = ctx.createLinearGradient(0, top, 0, s.h);
        base.addColorStop(0, 'rgba(16,18,38,0.96)');
        base.addColorStop(0.35, 'rgba(10,11,26,0.98)');
        base.addColorStop(1, 'rgba(4,5,12,1)');
        ctx.fillStyle = base;
        ctx.fillRect(0, top, s.w, kh);

        // Светлая кромка сверху — «корпус»
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = 'rgba(150,180,255,0.22)';
        ctx.fillRect(0, top, s.w, 1.5);
        ctx.restore();

        for (let i = 0; i < s.keys.length; i++) {
            const k = s.keys[i];
            const lit = k.lit;
            const gap = Math.max(1, s.keyW * 0.055);
            const x = k.x + gap;
            const wd = s.keyW - gap * 2;
            const pressed = lit * kh * 0.06;

            // Корпус белой клавиши: тёплый светлый тон с цветным подмесом
            const g = ctx.createLinearGradient(0, top, 0, top + kh);
            g.addColorStop(0, SS.hsl(k.hue, 55, 82));
            g.addColorStop(0.18, SS.hsl(k.hue, 42, 72));
            g.addColorStop(0.55, SS.hsl(k.hue, 34, 54));
            g.addColorStop(1, SS.hsl(k.hue, 30, 30));
            ctx.fillStyle = g;
            ctx.beginPath();
            this.roundRect(ctx, x, top + 2, wd, kh - 6 - pressed, wd * 0.16);
            ctx.fill();

            // Светлый блик вдоль левой кромки — «фарфор»
            ctx.fillStyle = SS.hsl(k.hue, 60, 94, 0.55);
            ctx.fillRect(x + wd * 0.06, top + kh * 0.06, Math.max(1, wd * 0.05), kh * 0.62);

            // Внутренняя тень по краю — объём
            ctx.fillStyle = 'rgba(0,0,0,0.34)';
            ctx.beginPath();
            this.roundRect(ctx, x + wd * 0.84, top + 4, wd * 0.11, kh - 10 - pressed, wd * 0.05);
            ctx.fill();

            // Свечение нажатой клавиши
            if (lit > 0.02) {
                ctx.save();
                ctx.globalCompositeOperation = 'lighter';
                SS.glow(ctx, x + wd * 0.5, top + kh * 0.35, wd * 2.2, SS.hsl(k.hue, 100, 70), lit * 0.42);

                // Цветная подсветка самой клавиши
                const lg = ctx.createLinearGradient(0, top, 0, top + kh);
                lg.addColorStop(0, SS.hsl(k.hue, 100, 92, lit * 0.85));
                lg.addColorStop(0.5, SS.hsl(k.hue, 95, 68, lit * 0.62));
                lg.addColorStop(1, SS.hsl(k.hue, 90, 50, lit * 0.30));
                ctx.fillStyle = lg;
                ctx.beginPath();
                this.roundRect(ctx, x, top + 2, wd, kh - 6 - pressed, wd * 0.16);
                ctx.fill();
                ctx.restore();
            }

            // Полоска-«струна» внизу клавиши
            ctx.fillStyle = SS.hsl(k.hue, 70, 26 + lit * 50, 0.55 + lit * 0.4);
            ctx.fillRect(x + wd * 0.30, top + kh - 6 - pressed, wd * 0.40, Math.max(1, kh * 0.03));

            // Расширяющийся блик у пола клавиши
            if (k.wave > 0.02) {
                ctx.save();
                ctx.globalCompositeOperation = 'lighter';
                const wg = ctx.createLinearGradient(0, s.h - kh * 0.55, 0, s.h);
                wg.addColorStop(0, SS.hsl(k.hue, 100, 80, k.wave * 0.20));
                wg.addColorStop(1, SS.hsl(k.hue, 100, 60, 0));
                ctx.fillStyle = wg;
                ctx.fillRect(k.x, s.h - kh * 0.55, s.keyW, kh * 0.55);
                ctx.restore();
            }
        }

        // Чёрные клавиши: узкие плашки между белыми, с бликом и тенью
        for (let i = 0; i < s.keys.length - 1; i++) {
            const cw = s.keyW * 0.40;
            const cx = (i + 1) * s.keyW - cw * 0.5;
            const ch = kh * 0.54;

            // Тень под клавишей
            ctx.fillStyle = 'rgba(0,0,0,0.55)';
            ctx.beginPath();
            this.roundRect(ctx, cx + cw * 0.06, top + ch * 0.10, cw, ch, cw * 0.18);
            ctx.fill();

            const cg = ctx.createLinearGradient(cx, top, cx + cw, top + ch);
            cg.addColorStop(0, 'rgba(26,28,48,1)');
            cg.addColorStop(0.45, 'rgba(12,13,26,1)');
            cg.addColorStop(1, 'rgba(30,32,58,1)');
            ctx.fillStyle = cg;
            ctx.beginPath();
            this.roundRect(ctx, cx, top, cw, ch, cw * 0.18);
            ctx.fill();

            // Блик по верхней грани
            ctx.fillStyle = 'rgba(140,170,255,0.20)';
            ctx.fillRect(cx + cw * 0.22, top + ch * 0.06, cw * 0.56, Math.max(1, ch * 0.03));
            // Грань у основания
            ctx.fillStyle = 'rgba(120,150,240,0.13)';
            ctx.fillRect(cx + cw * 0.14, top + ch * 0.90, cw * 0.72, Math.max(1, ch * 0.04));
        }
    },

    roundRect(ctx, x, y, w, h, r) {
        const rr = Math.min(r, w * 0.5, h * 0.5);
        ctx.moveTo(x + rr, y);
        ctx.lineTo(x + w - rr, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
        ctx.lineTo(x + w, y + h - rr);
        ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
        ctx.lineTo(x + rr, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
        ctx.lineTo(x, y + rr);
        ctx.quadraticCurveTo(x, y, x + rr, y);
    }
});
