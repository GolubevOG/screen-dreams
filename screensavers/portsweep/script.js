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
/* Portsweep — карта мира, по которой идёт сканирование портов.
 *
 * Сюжет: источник в одной точке методично прощупывает чужие адреса.
 * Радарная волна расходится кругами, задетые цели загораются, в списке
 * справа появляются строки «открыт», «закрыт», «отфильтрован». Иногда
 * попадается живая цель — тогда строка вспыхивает.
 *
 * Как рисуется. Карта — континенты, собранные из векторов, нарисованных
 * один раз в отдельное полотно. Это ключевой приём: рисовать 200 точек
 * и дуг на каждом кадре незачем, карта статична. В кадре остаются только
 * волны, линии сканирования и живые цели.
 *
 * Волна: радиус r растёт до максимума, кольцо ярче у кромки. Когда оно
 * проходит через точку цели, та считается «задетой» и попадает в лог.
 *
 * Слои: звёздный фон → карта (полотно) → дуги связей → волны →
 * цели → лог справа → рамка.
 */

/* Грубые силуэты континентов в нормированных координатах (0..1 по карте).
 * Достаточно для узнаваемости на экране заставки. */
const CONTINENTS = [
    /* Северная Америка */
    [[0.11, 0.18], [0.20, 0.13], [0.28, 0.17], [0.31, 0.27], [0.29, 0.36],
     [0.24, 0.44], [0.19, 0.42], [0.16, 0.34], [0.12, 0.27]],
    /* Южная Америка */
    [[0.26, 0.50], [0.32, 0.49], [0.35, 0.56], [0.33, 0.70], [0.30, 0.82],
     [0.27, 0.86], [0.25, 0.76], [0.24, 0.62]],
    /* Европа */
    [[0.46, 0.19], [0.54, 0.16], [0.58, 0.21], [0.56, 0.29], [0.50, 0.32],
     [0.45, 0.28], [0.44, 0.22]],
    /* Африка */
    [[0.47, 0.34], [0.58, 0.33], [0.62, 0.42], [0.60, 0.56], [0.55, 0.70],
     [0.50, 0.74], [0.47, 0.62], [0.45, 0.48]],
    /* Азия */
    [[0.58, 0.17], [0.74, 0.14], [0.83, 0.19], [0.86, 0.29], [0.80, 0.34],
     [0.72, 0.33], [0.66, 0.30], [0.60, 0.26]],
    /* Индия */
    [[0.68, 0.36], [0.74, 0.35], [0.73, 0.45], [0.70, 0.48], [0.67, 0.42]],
    /* Австралия */
    [[0.79, 0.68], [0.89, 0.66], [0.92, 0.74], [0.87, 0.81], [0.80, 0.78]]
];

/* Города-цели: имя, координаты на карте, страна */
const TARGETS = [
    ['osaka', 0.83, 0.34, 'JP'], ['seoul', 0.82, 0.31, 'KR'],
    ['spb', 0.55, 0.20, 'RU'], ['moscow', 0.56, 0.22, 'RU'],
    ['berlin', 0.51, 0.24, 'DE'], ['paris', 0.48, 0.26, 'FR'],
    ['london', 0.46, 0.22, 'GB'], ['madrid', 0.45, 0.31, 'ES'],
    ['rome', 0.51, 0.30, 'IT'], ['stockholm', 0.53, 0.17, 'SE'],
    ['newyork', 0.26, 0.28, 'US'], ['chicago', 0.21, 0.27, 'US'],
    ['saopaulo', 0.30, 0.66, 'BR'], ['lagos', 0.52, 0.54, 'NG'],
    ['cairo', 0.54, 0.40, 'EG'], ['dubai', 0.62, 0.38, 'AE'],
    ['singapore', 0.76, 0.48, 'SG'], ['sydney', 0.89, 0.76, 'AU'],
    ['tokyo', 0.85, 0.32, 'JP'], ['mumbai', 0.70, 0.42, 'IN'],
    ['dublin', 0.45, 0.21, 'IE'], ['lisbon', 0.44, 0.30, 'PT']
];

const PORTS = [21, 22, 23, 25, 53, 80, 443, 445, 993, 1433, 1935, 3306, 3389, 5432, 6379, 8080, 8443, 9000, 27017];

SS.start({
    title: 'Portsweep',

    init(s) {
        s.rnd = SS.rng(0x9a31);
        s.log = [];
        s.waves = [];
        s.targets = TARGETS.map((row, i) => ({
            name: row[0],
            x: row[1],
            y: row[2],
            geo: row[3],
            port: PORTS[(s.rnd() * PORTS.length) | 0],
            state: '',
            hitT: -100,
            phase: s.rnd() * SS.TAU
        }));
        /* Источник сканирования — где-то в Европе, чтобы карта читалась */
        s.src = { x: 0.58, y: 0.25 };
        s.nextScan = 0.4;
        s.scans = 0;
        this.layout(s);
        this.makeMap(s);
        for (let i = 0; i < 9; i++) s.log.push(this.makeLogRow(s, 1));
    },

    layout(s) {
        const { w, h } = s;
        s.pad = Math.round(Math.min(w, h) * 0.045);
        s.font = Math.max(10, Math.round(Math.min(w, h) * 0.0175));
        s.small = Math.max(9, Math.round(s.font * 0.84));
        s.lineH = Math.round(s.font * 1.55);

        s.sideW = Math.round(w * 0.30);
        /* Карта: по ширине доступного поля, но не выше оставшейся высоты.
         * Пропорция 0.70 — чуть сплюснутее реальной, зато карта занимает
         * экран, а не висит полосой в верхней половине. */
        s.mapW = w - s.sideW - s.pad * 2.4;
        s.mapH = Math.min(h - s.pad * 2.6 - s.font * 3.2, s.mapW * 0.72);
        s.mapX = s.pad;
        s.mapY = s.pad + s.font * 3.6;
        /* Если по высоте осталось место — центрируем карту в поле */
        const availH = h - s.mapY - s.pad;
        if (s.mapH < availH) s.mapY += (availH - s.mapH) * 0.5;
        s.sideX = s.mapX + s.mapW + s.pad * 0.9;
    },

    /* Карта рисуется один раз: континенты, сетка, подписи. Каждый кадр
     * достаточно скопировать это полотно. */
    makeMap(s) {
        const mw = Math.max(2, Math.round(s.mapW));
        const mh = Math.max(2, Math.round(s.mapH));
        if (s.map && s.map.width === mw && s.map.height === mh) return;
        s.map = document.createElement('canvas');
        s.map.width = mw;
        s.map.height = mh;
        const g = s.map.getContext('2d');

        g.fillStyle = 'rgba(8,18,26,0.9)';
        g.fillRect(0, 0, mw, mh);

        /* Мерцающая сетка долгот и широт */
        g.strokeStyle = 'rgba(60,140,180,0.08)';
        g.lineWidth = 1;
        for (let i = 1; i < 12; i++) {
            const x = (mw / 12) * i;
            g.beginPath();
            g.moveTo(x, 0);
            g.lineTo(x, mh);
            g.stroke();
        }
        for (let i = 1; i < 7; i++) {
            const y = (mh / 7) * i;
            g.beginPath();
            g.moveTo(0, y);
            g.lineTo(mw, y);
            g.stroke();
        }

        /* Континенты: заливка и тонкая обводка */
        for (let c = 0; c < CONTINENTS.length; c++) {
            const poly = CONTINENTS[c];
            g.beginPath();
            for (let i = 0; i < poly.length; i++) {
                const px = poly[i][0] * mw;
                const py = poly[i][1] * mh;
                if (i === 0) g.moveTo(px, py);
                else g.lineTo(px, py);
            }
            g.closePath();
            g.fillStyle = 'rgba(30,80,100,0.34)';
            g.fill();
            g.strokeStyle = 'rgba(90,200,230,0.22)';
            g.lineWidth = 1;
            g.stroke();
        }

        /* Подписи океанов — мелочь, которая делает карту картой */
        g.font = Math.round(s.small * 0.92) + 'px ui-monospace, monospace';
        g.fillStyle = 'rgba(60,130,160,0.16)';
        g.fillText('PACIFIC', mw * 0.06, mh * 0.55);
        g.fillText('ATLANTIC', mw * 0.36, mh * 0.52);
        g.fillText('INDIAN', mw * 0.66, mh * 0.58);
    },

    makeLogRow(s, age) {
        const t = s.targets[(s.rnd() * s.targets.length) | 0];
        const r = s.rnd();
        const state = r < 0.45 ? 'open' : r < 0.8 ? 'closed' : 'filtered';
        return {
            name: t.name,
            geo: t.geo,
            port: t.port,
            state: state,
            age: age || 0
        };
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        if (s._w !== w || s._h !== h) {
            s._w = w;
            s._h = h;
            this.layout(s);
            this.makeMap(s);
        }

        /* --- волны сканирования --- */
        s.nextScan -= dt;
        if (s.nextScan <= 0) {
            s.nextScan = 0.55 + s.rnd() * 0.9;
            s.waves.push({ r: 0, max: 0.62 + s.rnd() * 0.5, sp: 0.16 + s.rnd() * 0.12 });
            s.scans++;
        }
        for (let i = s.waves.length - 1; i >= 0; i--) {
            const wv = s.waves[i];
            wv.r += wv.sp * dt;
            if (wv.r > wv.max) s.waves.splice(i, 1);
        }

        /* --- лог: старые строки стареют и вымываются, новые приходят --- */
        s.logAge = (s.logAge || 0) + dt;
        if (s.logAge > 0.42) {
            s.logAge = 0;
            s.log.unshift(this.makeLogRow(s, 0));
            if (s.log.length > 13) s.log.pop();
        }

        /* --- фон --- */
        this.drawSpace(ctx, s, t);
        ctx.drawImage(s.map, s.mapX, s.mapY, s.mapW, s.mapH);

        ctx.save();
        ctx.beginPath();
        ctx.rect(s.mapX, s.mapY, s.mapW, s.mapH);
        ctx.clip();
        this.drawWaves(ctx, s);
        this.drawTargets(ctx, s, t);
        ctx.restore();

        /* Рамка и заголовок карты */
        ctx.strokeStyle = 'rgba(90,200,230,0.20)';
        ctx.lineWidth = 1;
        ctx.strokeRect(s.mapX, s.mapY, s.mapW, s.mapH);

        this.drawHeader(ctx, s, t);
        this.drawLog(ctx, s, t);

        SS.vignette(ctx, w, h, 0.82);
    },

    drawSpace(ctx, s, t) {
        const { w, h } = s;
        ctx.fillStyle = '#03080d';
        ctx.fillRect(0, 0, w, h);
        /* Звёзды: 60 точек, каждая со своей фазой. Не ради красоты —
         * ровный фон за картой выглядит плоским листом бумаги. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 70; i++) {
            const x = ((i * 137.5 + t * 3) % 1000) / 1000 * w;
            const y = ((i * 71.3) % 1000) / 1000 * h;
            const a = 0.06 + 0.10 * Math.abs(Math.sin(t * 0.4 + i));
            ctx.fillStyle = 'rgba(140,200,255,' + a.toFixed(3) + ')';
            ctx.fillRect(x, y, 1.2, 1.2);
        }
        ctx.restore();
    },

    /* Волны: кольцо от источника, ярче к кромке */
    drawWaves(ctx, s) {
        const cx = s.mapX + s.src.x * s.mapW;
        const cy = s.mapY + s.src.y * s.mapH;
        const base = Math.max(s.mapW, s.mapH);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (const wv of s.waves) {
            const r = wv.r * base;
            const fade = 1 - wv.r / wv.max;
            for (let k = 0; k < 3; k++) {
                const rr = r - k * 7;
                if (rr <= 0) continue;
                const a = (fade * (1 - k * 0.28)) * 0.20;
                ctx.strokeStyle = 'rgba(90,220,240,' + a.toFixed(3) + ')';
                ctx.lineWidth = 1.4 - k * 0.35;
                ctx.beginPath();
                ctx.arc(cx, cy, rr, 0, SS.TAU);
                ctx.stroke();
            }
        }
        ctx.restore();

        /* Сам источник: пульсирующая точка */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, cx, cy, 26, 'rgba(120,240,255,0.8)', 0.35);
        ctx.fillStyle = '#c8f8ff';
        ctx.beginPath();
        ctx.arc(cx, cy, 2.6, 0, SS.TAU);
        ctx.fill();
        ctx.restore();
    },

    /* Цели: точка + подпись. Задетые волной вспыхивают и попадают в лог. */
    drawTargets(ctx, s, t) {
        const base = Math.max(s.mapW, s.mapH);
        const cx = s.src.x;
        const cy = s.src.y;
        ctx.font = Math.round(s.small * 0.82) + 'px ui-monospace, monospace';
        ctx.textBaseline = 'alphabetic';

        for (let i = 0; i < s.targets.length; i++) {
            const tg = s.targets[i];
            const px = s.mapX + tg.x * s.mapW;
            const py = s.mapY + tg.y * s.mapH;

            /* Расстояние до источника в нормированных координатах */
            const d = Math.hypot(tg.x - cx, tg.y - cy);

            /* Ближайшая волна, которая прошла через цель — для вспышки */
            let hit = 0;
            for (const wv of s.waves) {
                if (wv.r >= d && wv.r - d < 0.10) {
                    hit = Math.max(hit, 1 - (wv.r - d) / 0.10);
                }
            }
            if (hit > 0.5 && t - tg.hitT > 1.2) {
                tg.hitT = t;
                tg.state = s.rnd() < 0.3 ? 'open' : s.rnd() < 0.6 ? 'closed' : 'filtered';
            }
            const ago = t - tg.hitT;
            const fresh = ago < 2.5 ? Math.exp(-ago * 1.4) : 0;

            /* Точка цели */
            const glowA = 0.30 + fresh * 0.6;
            ctx.fillStyle = fresh > 0.1
                ? 'rgba(255,220,120,' + glowA.toFixed(2) + ')'
                : 'rgba(90,200,230,' + (0.35 + 0.18 * Math.sin(t * 1.1 + tg.phase)).toFixed(2) + ')';
            ctx.beginPath();
            ctx.arc(px, py, 1.7 + fresh * 2.2, 0, SS.TAU);
            ctx.fill();

            /* Подпись цели: только у заметных, иначе карта превратится в кашу */
            if (fresh > 0.05 || i % 3 === 0) {
                ctx.fillStyle = fresh > 0.05
                    ? 'rgba(255,230,150,' + (0.5 + fresh * 0.5).toFixed(2) + ')'
                    : 'rgba(80,170,200,0.30)';
                ctx.fillText(tg.name, px + 4, py - 4);
            }
        }
        ctx.textBaseline = 'alphabetic';
    },

    drawHeader(ctx, s, t) {
        const C = '#8fe8ff';
        ctx.textBaseline = 'alphabetic';
        ctx.font = 'bold ' + Math.round(s.font * 1.5) + 'px ui-monospace, monospace';
        ctx.fillStyle = C;
        ctx.fillText('PORTSWEEP', s.pad, s.pad + s.font * 1.2);

        ctx.font = s.small + 'px ui-monospace, monospace';
        ctx.fillStyle = 'rgba(90,170,200,0.55)';
        ctx.fillText(
            'origin ' + s.src.x.toFixed(2) + '/' + s.src.y.toFixed(2) +
            '   ·   scans ' + String(s.scans).padStart(4, '0') +
            '   ·   ' + PORTS.length + ' ports',
            s.pad, s.pad + s.font * 2.7
        );

        /* Легенда состояний */
        ctx.fillStyle = 'rgba(90,170,200,0.40)';
        ctx.fillText('open', s.sideX, s.pad + s.font * 1.0);
        ctx.fillStyle = 'rgba(255,220,120,0.9)';
        ctx.fillText('●', s.sideX - s.small * 0.9, s.pad + s.font * 1.0);
    },

    drawLog(ctx, s, t) {
        const x = s.sideX;
        const y0 = s.mapY;
        const rowH = Math.min(s.lineH, (s.mapH - s.lineH) / 14);
        let y = y0 + s.font * 1.5;

        ctx.font = s.small + 'px ui-monospace, monospace';
        ctx.fillStyle = 'rgba(90,170,200,0.55)';
        ctx.fillText('TARGET      PORT    STATE', x, y0 + s.font * 0.6);

        /* Светящаяся линия под шапкой */
        ctx.fillStyle = 'rgba(90,200,230,0.16)';
        ctx.fillRect(x, y0 + s.font * 1.0, s.sideW, 1);

        for (let i = 0; i < s.log.length; i++) {
            const row = s.log[i];
            if (y > s.mapY + s.mapH) break;

            /* Свежие строки ярче и с затуханием по возрасту */
            const fresh = Math.max(0, 1 - i / 9);
            const tone = row.state === 'open'
                ? 'rgba(255,220,120,' + (0.35 + fresh * 0.65).toFixed(2) + ')'
                : row.state === 'filtered'
                    ? 'rgba(255,140,90,' + (0.25 + fresh * 0.45).toFixed(2) + ')'
                    : 'rgba(110,200,225,' + (0.22 + fresh * 0.55).toFixed(2) + ')';

            ctx.fillStyle = tone;
            ctx.fillText(row.name.padEnd(12, ' '), x, y);
            ctx.fillText(String(row.port).padStart(5, ' '), x + s.sideW * 0.44, y);
            ctx.fillText(row.state, x + s.sideW * 0.68, y);

            y += rowH;
        }
    }
});
