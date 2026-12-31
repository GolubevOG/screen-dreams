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
/* Raccoonwalk — енот идёт по ночному городу, а камера едет рядом с ним.
 *
 * Сюжет ровно как у каналов с «walking tour»: один герой, один маршрут,
 * ничего не происходит — и именно поэтому смотрится. Дождь только что
 * кончился, асфальт мокрый, витрины горят, провода провисают.
 *
 * Как рисуется. Город собран из тайлов: два слоя домов с разной скоростью,
 * фонари на переднем плане, мокрый асфальт с отражениями. Каждое здание
 * описывается хешем от своего индекса, поэтому город не кончается и не
 * повторяется заметно: тайлы уходят за край и появляются с другой стороны
 * с новыми окнами.
 *
 * Отражения не считаются в кадре: один спрайт-полоса создаётся в layout и
 * потом просто растягивается под каждым фонарём. Полноэкранные градиенты
 * тоже кэшированы — в кадре только fillRect и drawImage.
 *
 * Енот собран из эллипсов и ходит циклом: корпус качается, лапы
 * переставляются, хвост полосатый и виляет в такт.
 *
 * Слои: небо → звёзды → дальние дома → дома с окнами → неон → провода →
 * фонари → асфальт → отражения → енот → дождь → вигнетка.
 */

/* Детерминированный «случайный» по индексу: одна и та же величина при
 * каждом кадре, поэтому город не дёргается. */
function hash(i, k) {
    const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
    return x - Math.floor(x);
}

const SKY_TOP = '#050a18';
const SKY_MID = '#0b1730';
const SKY_LOW = '#1b2b4a';

SS.start({
    title: 'Raccoonwalk',

    init(s) {
        s.rnd = SS.rng(0x7ac0);
        s.speed = 74;            // пикселей в секунду для переднего плана
        s.beat = 0;              // фаза «музыки»
        s.lamps = [];
        s.stars = [];
        for (let i = 0; i < 46; i++) {
            s.stars.push({
                x: s.rnd(),
                y: s.rnd() * 0.55,
                r: 0.6 + s.rnd() * 1.1,
                ph: s.rnd() * SS.TAU
            });
        }
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        s.hor = Math.round(h * 0.50);          // линия горизонта
        s.sc = h / 400;                        // масштаб енота
        s.walkY = Math.round(h * 0.88);        // уровень лап

        /* Небо: один градиент на размер экрана */
        s.sky = s.ctx.createLinearGradient(0, 0, 0, s.hor);
        s.sky.addColorStop(0, SKY_TOP);
        s.sky.addColorStop(0.55, SKY_MID);
        s.sky.addColorStop(1, SKY_LOW);

        /* Спрайт отражения: узкая вертикальная полоса, яркая у верха.
         * Внутри — сотни тонких горизонтальных штрихов разной длины, как
         * отражение в мокром асфальте. Резких полос быть не должно:
         * они читаются как копыта. */
        if (!s.reflect) {
            const cw = 96;
            const ch = 260;
            const c = document.createElement('canvas');
            c.width = cw;
            c.height = ch;
            const g = c.getContext('2d');
            const gr = g.createLinearGradient(0, 0, 0, ch);
            gr.addColorStop(0, 'rgba(255,214,140,0.50)');
            gr.addColorStop(0.30, 'rgba(255,190,110,0.22)');
            gr.addColorStop(1, 'rgba(255,180,100,0)');
            g.fillStyle = gr;
            g.fillRect(0, 0, cw, ch);

            /* Штрихи-рябь: вырезаем прозрачность неровными мазками */
            g.globalCompositeOperation = 'destination-out';
            for (let i = 0; i < 160; i++) {
                const y = hash(i, 1) * ch;
                const len = (0.2 + hash(i, 2) * 0.8) * cw;
                const x = (hash(i, 3) * (cw - len)) | 0;
                g.fillStyle = 'rgba(0,0,0,' + (0.3 + hash(i, 4) * 0.5).toFixed(2) + ')';
                g.fillRect(x, y, len, 1 + hash(i, 5) * 2);
            }
            /* Мягкие края: сужаем к низу маской */
            g.globalCompositeOperation = 'destination-in';
            const mask = g.createLinearGradient(0, 0, 0, ch);
            mask.addColorStop(0, 'rgba(0,0,0,1)');
            mask.addColorStop(0.6, 'rgba(0,0,0,0.75)');
            mask.addColorStop(1, 'rgba(0,0,0,0)');
            g.fillStyle = mask;
            g.fillRect(0, 0, cw, ch);
            s.reflect = c;
        }

        /* Спрайт дождя-капли не нужен: капли — тонкие линии, их немного */
    },

    /* ------------------------------------------------------------------ */
    /* Город                                                               */
    /* ------------------------------------------------------------------ */

    /* Слой домов. depth: 0 — дальний, 1 — средний. Скорость ниже, чем у
     * переднего плана, чтобы камера шла вперёд. */
    drawBuildings(ctx, s, depth, t) {
        const { w, h } = s;
        const far = depth === 0;
        const par = far ? 0.18 : 0.42;
        const off = (t * s.speed * par) % 10000;
        const tileW = far ? 118 : 152;
        const baseY = s.hor + (far ? 4 : 8);

        const startI = Math.floor(off / tileW);
        const count = Math.ceil(w / tileW) + 3;

        ctx.save();
        if (far) ctx.globalAlpha = 0.92;

        for (let n = -1; n < count; n++) {
            const i = startI + n;
            const x = Math.round(n * tileW - (off % tileW));
            const bw = tileW * (0.55 + hash(i, 1) * 0.32);
            const bh = (far ? 86 : 120) + hash(i, 2) * (far ? 96 : 168);
            const y = baseY - bh;

            /* Корпус: заметно темнее неба — иначе город сливается с фоном
             * и остаются одни окна в пустоте. */
            ctx.fillStyle = far ? '#0e1626' : '#070c15';
            ctx.fillRect(x, y, bw, bh + 4);

            /* Плоская крыша с парапетом: тонкая светлая полоса по верху
             * отделяет силуэт от неба. */
            ctx.fillStyle = far ? 'rgba(90,130,180,0.22)' : 'rgba(120,160,205,0.20)';
            ctx.fillRect(x, y - 2, bw, 2.5);

            if (!far) {
                /* Окна: сетка. Горит примерно половина — так город живой,
                 * а не ёлка. Все зажжённые окна собираются в один путь и
                 * заливаются одним вызовом. */
                const cols = Math.max(2, Math.floor(bw / 22));
                const rows = Math.max(3, Math.floor(bh / 30));
                const cw = bw / cols;
                const chh = bh / rows;

                ctx.beginPath();
                for (let cx = 0; cx < cols; cx++) {
                    for (let cy = 0; cy < rows; cy++) {
                        const lit = hash(i * 13 + cx, cy * 7) > 0.46;
                        if (!lit) continue;
                        const wx = x + cx * cw + cw * 0.22;
                        const wy = y + cy * chh + chh * 0.22;
                        ctx.rect(wx, wy, cw * 0.5, chh * 0.44);
                    }
                }
                ctx.fillStyle = 'rgba(255,208,132,0.62)';
                ctx.fill();

                /* Тёплые окна вторым цветом, поверх части — разные лампы */
                ctx.beginPath();
                for (let cx = 0; cx < cols; cx++) {
                    for (let cy = 0; cy < rows; cy++) {
                        const v = hash(i * 31 + cx, cy * 17);
                        if (v < 0.70 || v > 0.80) continue;
                        const wx = x + cx * cw + cw * 0.22;
                        const wy = y + cy * chh + chh * 0.22;
                        ctx.rect(wx, wy, cw * 0.5, chh * 0.44);
                    }
                }
                ctx.fillStyle = 'rgba(140,196,255,0.55)';
                ctx.fill();
            } else {
                /* Дальний слой: редкие огоньки, без сетки — иначе шум */
                ctx.beginPath();
                for (let k = 0; k < 6; k++) {
                    if (hash(i, k + 20) < 0.55) continue;
                    ctx.rect(
                        x + 6 + hash(i, k + 40) * (bw - 14),
                        y + 8 + hash(i, k + 60) * (bh - 16),
                        2.2, 2.8
                    );
                }
                ctx.fillStyle = 'rgba(255,206,140,0.30)';
                ctx.fill();
            }

            /* Антенна или труба на крыше — ломает ровную линию */
            if (hash(i, 9) > 0.55) {
                const ax = x + bw * (0.3 + hash(i, 10) * 0.4);
                ctx.fillStyle = far ? '#0a1322' : '#0d1626';
                ctx.fillRect(ax, y - 14, 2, 14);
                if (hash(i, 11) > 0.7) {
                    const blink = Math.sin(t * 2.2 + i) > 0.5;
                    ctx.fillStyle = blink ? 'rgba(255,80,70,0.9)' : 'rgba(120,40,40,0.5)';
                    ctx.fillRect(ax - 1, y - 16, 4, 3);
                }
            }
        }
        ctx.restore();
    },

    /* Фонари на переднем плане: столбы, козырьки, световые пятна */
    drawLamps(ctx, s, t) {
        const spacing = 420;
        const par = 1.0;
        const off = (t * s.speed * par) % spacing;
        const count = Math.ceil(s.w / spacing) + 2;

        for (let n = -1; n < count; n++) {
            const x = Math.round(n * spacing - off + 160);
            const baseY = s.walkY + s.sc * 6;
            const poleH = 150 * s.sc;
            const topY = baseY - poleH;

            /* Столб */
            ctx.fillStyle = '#0a1018';
            ctx.fillRect(x, topY, 4 * s.sc, poleH);
            /* Изогнутая консоль */
            ctx.strokeStyle = '#0a1018';
            ctx.lineWidth = 4 * s.sc;
            ctx.beginPath();
            ctx.moveTo(x + 2 * s.sc, topY);
            ctx.quadraticCurveTo(x + 2 * s.sc, topY - 18 * s.sc, x + 26 * s.sc, topY - 18 * s.sc);
            ctx.stroke();

            /* Лампа */
            const lx = x + 28 * s.sc;
            const ly = topY - 14 * s.sc;
            ctx.fillStyle = '#1a2030';
            ctx.fillRect(lx - 7 * s.sc, ly, 14 * s.sc, 5 * s.sc);

            /* Свет: конус вниз, слабое пятно на асфальте */
            const flick = 0.86 + 0.14 * Math.sin(t * 1.7 + x);
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            const cone = ctx.createLinearGradient(lx, ly, lx, baseY + 30 * s.sc);
            cone.addColorStop(0, 'rgba(255,206,140,' + (0.20 * flick).toFixed(3) + ')');
            cone.addColorStop(1, 'rgba(255,206,140,0)');
            ctx.fillStyle = cone;
            ctx.beginPath();
            ctx.moveTo(lx - 8 * s.sc, ly);
            ctx.lineTo(lx + 8 * s.sc, ly);
            ctx.lineTo(lx + 52 * s.sc, baseY + 26 * s.sc);
            ctx.lineTo(lx - 52 * s.sc, baseY + 26 * s.sc);
            ctx.closePath();
            ctx.fill();

            ctx.fillStyle = 'rgba(255,224,168,' + (0.9 * flick).toFixed(2) + ')';
            ctx.beginPath();
            ctx.arc(lx, ly + 5 * s.sc, 4.2 * s.sc, 0, SS.TAU);
            ctx.fill();
            ctx.restore();

            s.lamps.push({ x: lx, y: baseY, a: flick });
        }
    },

    /* ------------------------------------------------------------------ */
    /* Енот                                                                */
    /* ------------------------------------------------------------------ */

    drawRaccoon(ctx, s, t) {
        const sc = s.sc;
        const cx = s.w * 0.34;
        const baseY = s.walkY;
        const step = t * 6.6;
        const bob = Math.abs(Math.sin(step)) * 2.4 * sc;

        ctx.save();
        ctx.translate(cx, baseY - bob);

        /* Тень: сплюснутый эллипс, сжимается на подъёме */
        ctx.fillStyle = 'rgba(0,0,0,0.42)';
        ctx.beginPath();
        ctx.ellipse(0, bob + 1 * sc, 40 * sc, 5.5 * sc, 0, 0, SS.TAU);
        ctx.fill();

        /* --- лапы: четыре, диагональные пары в противофазе.
         * Ступня стоит на y=0 (уровень земли в локальных координатах) и
         * поднимается вверх на подъёме шага. Иначе енот висит в воздухе. */
        const legs = [
            { x: 16, ph: 0, top: -22 },
            { x: 8, ph: Math.PI, top: -22 },
            { x: -13, ph: Math.PI, top: -21 },
            { x: -21, ph: 0, top: -21 }
        ];
        for (let i = 0; i < legs.length; i++) {
            const L = legs[i];
            const sw = Math.sin(step + L.ph);
            const lift = Math.max(0, sw) * 9 * sc;
            const hx = (L.x + sw * 10) * sc;
            const hy = 2 * sc - lift;

            ctx.strokeStyle = i < 2 ? '#2a2a33' : '#1e1e25';
            ctx.lineWidth = 6.4 * sc;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(L.x * sc, L.top * sc);
            ctx.quadraticCurveTo((L.x + sw * 5) * sc, -11 * sc, hx, hy);
            ctx.stroke();

            /* Ступня */
            ctx.fillStyle = i < 2 ? '#2a2a33' : '#1e1e25';
            ctx.beginPath();
            ctx.ellipse(hx + 2 * sc, hy - 1 * sc, 5.2 * sc, 2.4 * sc, 0, 0, SS.TAU);
            ctx.fill();
        }

        /* --- хвост: сплошная сужающаяся лента с полосами.
         * Рисуется сегментами по дуге — так он пушистый, а не из шариков. */
        const tailWag = Math.sin(step * 0.5) * 3.5;
        const segs = 11;
        const ax = -18 * sc;
        const ay = -34 * sc;
        const tx = (-60 + tailWag) * sc;
        const ty = (-56 - tailWag * 0.6) * sc;
        const mx = -50 * sc;
        const my = -52 * sc;
        for (let i = 0; i < segs; i++) {
            const u0 = i / segs;
            const u1 = (i + 1) / segs;
            /* Квадратичная кривая Безье */
            const p0 = (1 - u0) * (1 - u0) * ax + 2 * (1 - u0) * u0 * mx + u0 * u0 * tx;
            const q0 = (1 - u0) * (1 - u0) * ay + 2 * (1 - u0) * u0 * my + u0 * u0 * ty;
            const p1 = (1 - u1) * (1 - u1) * ax + 2 * (1 - u1) * u1 * mx + u1 * u1 * tx;
            const q1 = (1 - u1) * (1 - u1) * ay + 2 * (1 - u1) * u1 * my + u1 * u1 * ty;

            const wdt = (10.5 - u0 * 6.5) * sc;
            ctx.strokeStyle = i % 2 === 0 ? '#33333d' : '#0f0f13';
            ctx.lineWidth = wdt;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(p0, q0);
            ctx.lineTo(p1, q1);
            ctx.stroke();
        }

        /* --- корпус --- */
        ctx.fillStyle = '#4a4a57';
        ctx.beginPath();
        ctx.ellipse(-1 * sc, -31 * sc, 25 * sc, 17.5 * sc, -0.07, 0, SS.TAU);
        ctx.fill();

        /* Задняя часть чуть светлее — объём */
        ctx.fillStyle = '#3c3c47';
        ctx.beginPath();
        ctx.ellipse(-9 * sc, -29 * sc, 15 * sc, 14 * sc, -0.07, 0, SS.TAU);
        ctx.fill();

        /* --- голова: профиль вправо, с вытянутой мордой --- */
        const nod = Math.sin(step * 2) * 1.8;
        ctx.save();
        ctx.translate(23 * sc, -47 * sc + nod * sc);

        /* Ухо */
        ctx.fillStyle = '#3c3c47';
        ctx.beginPath();
        ctx.moveTo(-4 * sc, -11 * sc);
        ctx.lineTo(-1 * sc, -22 * sc);
        ctx.lineTo(7 * sc, -11 * sc);
        ctx.closePath();
        ctx.fill();
        /* Внутренняя часть уха */
        ctx.fillStyle = '#22222a';
        ctx.beginPath();
        ctx.moveTo(-1 * sc, -12 * sc);
        ctx.lineTo(0.6 * sc, -19 * sc);
        ctx.lineTo(5 * sc, -12 * sc);
        ctx.closePath();
        ctx.fill();

        /* Череп */
        ctx.fillStyle = '#4a4a57';
        ctx.beginPath();
        ctx.ellipse(0, 0, 13 * sc, 12 * sc, 0, 0, SS.TAU);
        ctx.fill();

        /* Морда: клин вправо, чуть светлее */
        ctx.fillStyle = '#5a5a6b';
        ctx.beginPath();
        ctx.moveTo(4 * sc, -6 * sc);
        ctx.quadraticCurveTo(17 * sc, -4 * sc, 21 * sc, 3 * sc);
        ctx.quadraticCurveTo(15 * sc, 8 * sc, 3 * sc, 7 * sc);
        ctx.closePath();
        ctx.fill();

        /* Тёмная маска через глаз — главный признак енота */
        ctx.fillStyle = '#15151a';
        ctx.beginPath();
        ctx.ellipse(4.5 * sc, -1 * sc, 9 * sc, 4.6 * sc, -0.1, 0, SS.TAU);
        ctx.fill();
        /* И продолжение маски к уху */
        ctx.beginPath();
        ctx.ellipse(-4 * sc, -2 * sc, 5 * sc, 3.4 * sc, 0.3, 0, SS.TAU);
        ctx.fill();

        /* Глаз */
        ctx.fillStyle = '#efeadb';
        ctx.beginPath();
        ctx.arc(7 * sc, -1 * sc, 2.6 * sc, 0, SS.TAU);
        ctx.fill();
        ctx.fillStyle = '#121216';
        ctx.beginPath();
        ctx.arc(7.8 * sc, -0.7 * sc, 1.4 * sc, 0, SS.TAU);
        ctx.fill();
        /* Блик */
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.beginPath();
        ctx.arc(8.4 * sc, -1.5 * sc, 0.5 * sc, 0, SS.TAU);
        ctx.fill();

        /* Нос */
        ctx.fillStyle = '#0e0e11';
        ctx.beginPath();
        ctx.ellipse(20.5 * sc, 2.5 * sc, 2.4 * sc, 2 * sc, 0.2, 0, SS.TAU);
        ctx.fill();

        /* Светлая полоса над мордой */
        ctx.fillStyle = 'rgba(180,180,196,0.35)';
        ctx.beginPath();
        ctx.ellipse(11 * sc, -7 * sc, 5 * sc, 1.6 * sc, 0.12, 0, SS.TAU);
        ctx.fill();

        ctx.restore();
        ctx.restore();
    },

    /* ------------------------------------------------------------------ */
    /* Кадр                                                                */
    /* ------------------------------------------------------------------ */

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        if (s._w !== w || s._h !== h) {
            s._w = w;
            s._h = h;
            this.layout(s);
        }

        /* Ритм: «музыка» задаёт пульсацию света с периодом ~0.55 с */
        s.beat = (t * 1.8) % 1;
        const pulse = Math.pow(1 - s.beat, 3);

        /* --- небо --- */
        ctx.fillStyle = s.sky;
        ctx.fillRect(0, 0, w, s.hor + 2);

        /* --- звёзды --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const a = 0.10 + 0.16 * (0.5 + 0.5 * Math.sin(t * 0.9 + st.ph));
            ctx.fillStyle = 'rgba(200,220,255,' + a.toFixed(3) + ')';
            ctx.fillRect(st.x * w, st.y * s.hor, st.r, st.r);
        }
        ctx.restore();

        /* --- луна: пятно за домами, не круг --- */
        const moonX = w * 0.78;
        const moonY = s.hor * 0.22;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, moonX, moonY, 90 * s.sc, 'rgba(180,200,255,0.55)', 0.22);
        ctx.restore();
        ctx.fillStyle = 'rgba(232,238,255,0.82)';
        ctx.beginPath();
        ctx.arc(moonX, moonY, 17 * s.sc, 0, SS.TAU);
        ctx.fill();
        /* Кратер-затмение: тёмный круг, сдвинутый в сторону */
        ctx.fillStyle = '#0b1730';
        ctx.beginPath();
        ctx.arc(moonX + 8 * s.sc, moonY - 3 * s.sc, 15 * s.sc, 0, SS.TAU);
        ctx.fill();

        /* --- дома --- */
        s.lamps.length = 0;
        this.drawBuildings(ctx, s, 0, t);
        this.drawBuildings(ctx, s, 1, t);

        /* --- неоновая вывеска: одна, чтобы не рябило --- */
        this.drawSign(ctx, s, t, pulse);

        /* --- провода: две провисающие линии над улицей --- */
        this.drawWires(ctx, s);

        /* --- асфальт --- */
        const roadGrad = ctx.createLinearGradient(0, s.hor, 0, h);
        roadGrad.addColorStop(0, '#1d2838');
        roadGrad.addColorStop(0.35, '#131b27');
        roadGrad.addColorStop(1, '#080d14');
        ctx.fillStyle = roadGrad;
        ctx.fillRect(0, s.hor, w, h - s.hor);

        /* Борт тротуара */
        ctx.fillStyle = 'rgba(90,110,140,0.16)';
        ctx.fillRect(0, s.hor + 2, w, 1.5);

        /* Асфальт: швы плитки и лужи. Швы едут вместе с камерой — иначе
         * дорога выглядит неподвижной картинкой под бегущим енотом. */
        const seam = (t * s.speed) % 190;
        ctx.strokeStyle = 'rgba(120,150,190,0.045)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = -seam; x < w + 190; x += 190) {
            ctx.moveTo(x, s.hor + 14);
            ctx.lineTo(x - 40, h);
        }
        ctx.stroke();
        /* Поперечные стыки — реже и ближе к камере */
        ctx.beginPath();
        for (let k = 0; k < 3; k++) {
            const y = s.hor + 30 + k * k * 34;
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
        }
        ctx.stroke();

        /* Лужи: мягкие пятна с отражением неба. Края должны быть
         * размытыми — резкий эллипс читается как наклейка на асфальте. */
        ctx.save();
        for (let i = 0; i < 5; i++) {
            const px = ((hash(i, 7) * w * 1.6 - (t * s.speed * 0.9)) % (w * 1.6) + w * 1.6) % (w * 1.6) - w * 0.3;
            const py = s.hor + 60 + hash(i, 8) * (h - s.hor - 120);
            const rw = (50 + hash(i, 9) * 110) * s.sc;
            const rh = rw * 0.09;
            const pg = ctx.createRadialGradient(px, py, 0, px, py, rw);
            pg.addColorStop(0, 'rgba(120,160,225,0.13)');
            pg.addColorStop(0.55, 'rgba(70,110,170,0.07)');
            pg.addColorStop(1, 'rgba(40,60,110,0)');
            ctx.fillStyle = pg;
            ctx.save();
            ctx.translate(px, py);
            ctx.scale(1, rh / rw);
            ctx.beginPath();
            ctx.arc(0, 0, rw, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }
        ctx.restore();

        /* Отражение городских огней у самой линии горизонта: светлая
         * размытая полоса. Без неё асфальт стыкуется с домами резкой
         * чертой. */
        const haze = ctx.createLinearGradient(0, s.hor, 0, s.hor + 90 * s.sc);
        haze.addColorStop(0, 'rgba(160,190,255,0.10)');
        haze.addColorStop(1, 'rgba(160,190,255,0)');
        ctx.fillStyle = haze;
        ctx.fillRect(0, s.hor, w, 90 * s.sc);

        /* --- фонари и их отражения --- */
        this.drawLamps(ctx, s, t);
        this.drawStreetProps(ctx, s, t);
        /* Отблеск лампы на мокром асфальте: невысокое мягкое пятно
         * под столбом. Тянуть его вниз нельзя — у края экрана оно
         * обрезается и превращается в доску. */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (const lp of s.lamps) {
            if (lp.x < -100 || lp.x > w + 100) continue;
            const rw = 34 * s.sc;
            const rh = 15 * s.sc;
            const rg = ctx.createRadialGradient(lp.x, lp.y + 4, 1, lp.x, lp.y + 4, rw);
            rg.addColorStop(0, 'rgba(255,214,150,' + (0.22 * lp.a).toFixed(3) + ')');
            rg.addColorStop(0.5, 'rgba(255,200,130,' + (0.08 * lp.a).toFixed(3) + ')');
            rg.addColorStop(1, 'rgba(255,190,120,0)');
            ctx.fillStyle = rg;
            ctx.save();
            ctx.translate(lp.x, lp.y + 4);
            ctx.scale(1, rh / rw);
            ctx.beginPath();
            ctx.arc(0, 0, rw, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }
        ctx.restore();

        /* --- енот --- */
        this.drawRaccoon(ctx, s, t);

        /* --- передний план: бордюр у самой камеры. Он едет быстрее всего
         * и создаёт глубину — без него низ экрана выглядит пустым. */
        this.drawForeground(ctx, s, t);

        /* --- дождь: короткие косые штрихи --- */
        ctx.save();
        ctx.strokeStyle = 'rgba(170,200,235,0.16)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        const rainN = 90;
        for (let i = 0; i < rainN; i++) {
            const px = ((hash(i, 1) * w * 1.4 + t * 120) % (w * 1.4)) - w * 0.2;
            const py = ((hash(i, 2) * h + t * 900) % h);
            const len = 7 + hash(i, 3) * 10;
            ctx.moveTo(px, py);
            ctx.lineTo(px - 2.4, py + len);
        }
        ctx.stroke();
        ctx.restore();

        /* --- ритм: тихий эквалайзер в углу --- */
        this.drawBeat(ctx, s, t, pulse);

        SS.vignette(ctx, w, h, 0.86);
    },

    /* Передний план: тёмная полоса бордюра у нижней кромки и редкие
     * столбики-ограждения. Всё движется в 1.9 раза быстрее города —
     * сильный параллакс, из-за которого камера «идёт» рядом с енотом. */
    drawForeground(ctx, s, t) {
        const { w, h } = s;
        const fgY = h * 0.965;

        /* Полоса бордюра с наклонными швами */
        ctx.fillStyle = '#04070c';
        ctx.fillRect(0, fgY, w, h - fgY);
        ctx.strokeStyle = 'rgba(120,150,190,0.10)';
        ctx.lineWidth = 1;
        const seam = (t * s.speed * 1.9) % 150;
        ctx.beginPath();
        for (let x = -seam; x < w + 150; x += 150) {
            ctx.moveTo(x, fgY);
            ctx.lineTo(x - 26, h);
        }
        ctx.stroke();

        /* Трава между плитами — два-три кустика на экран */
        const sp = 520;
        const off = (t * s.speed * 1.6) % sp;
        ctx.strokeStyle = 'rgba(30,52,44,0.9)';
        ctx.lineWidth = 1.6;
        for (let n = -1; n < Math.ceil(w / sp) + 2; n++) {
            const x = n * sp - off + 240;
            const i = Math.floor((t * s.speed * 1.6) / sp) + n;
            if (hash(i, 31) < 0.5) continue;
            ctx.beginPath();
            for (let k = 0; k < 4; k++) {
                const bx = x + k * 2.4;
                const bend = (hash(i + k, 32) - 0.5) * 7;
                ctx.moveTo(bx, fgY + 1);
                ctx.quadraticCurveTo(bx + bend, fgY - 5, bx + bend * 1.9, fgY - 10 - hash(i + k, 33) * 5);
            }
            ctx.stroke();
        }
    },

    drawSign(ctx, s, t, pulse) {
        /* Одна вывеска приколочена к «миру», поэтому едет с передним планом */
        const spacing = 2600;
        const off = (t * s.speed) % spacing;
        const x = s.w * 0.66 - off;
        if (x < -260 || x > s.w + 260) return;

        const sw = 42 * s.sc;
        const sh = 112 * s.sc;
        const y = s.hor - sh - 30 * s.sc;
        const flick = Math.sin(t * 11) > -0.9 ? 1 : 0.35;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = 'rgba(255,60,120,' + (0.16 * flick + pulse * 0.08).toFixed(3) + ')';
        ctx.fillRect(x - 10 * s.sc, y - 10 * s.sc, sw + 20 * s.sc, sh + 20 * s.sc);
        ctx.restore();

        ctx.fillStyle = 'rgba(24,8,18,0.88)';
        ctx.fillRect(x, y, sw, sh);
        ctx.strokeStyle = 'rgba(255,70,130,' + (0.55 * flick).toFixed(2) + ')';
        ctx.lineWidth = 1.4;
        ctx.strokeRect(x + 2, y + 2, sw - 4, sh - 4);

        /* Кривые «буквы» вывески: строки подгоняются под высоту */
        ctx.strokeStyle = 'rgba(255,120,170,' + (0.62 * flick).toFixed(2) + ')';
        ctx.lineWidth = 2.4 * s.sc;
        const rows = 4;
        for (let i = 0; i < rows; i++) {
            const by = y + sh * (0.16 + i * 0.22);
            ctx.beginPath();
            ctx.moveTo(x + 11 * s.sc, by);
            ctx.quadraticCurveTo(x + sw * 0.5, by - 6 * s.sc, x + sw - 11 * s.sc, by + 2 * s.sc);
            ctx.stroke();
        }
    },

    /* Уличные объекты на переднем крае тротуара: мусорные баки, ящики,
     * столбики. Едут с той же скоростью, что земля под енотом — так
     * возникает ощущение, что камера идёт рядом. */
    drawStreetProps(ctx, s, t) {
        const sp = 330;
        const off = (t * s.speed) % sp;
        const count = Math.ceil(s.w / sp) + 2;
        const baseY = s.hor + 3;
        const psc = s.sc * 0.55;   // дальний тротуар — объекты мельче

        for (let n = -1; n < count; n++) {
            const i = Math.floor((t * s.speed) / sp) + n;
            const x = n * sp - off + 70;
            const kind = (hash(i, 21) * 4) | 0;
            const sc = psc;

            ctx.save();
            ctx.translate(x, baseY);

            if (kind === 0) {
                /* Мусорный бак: корпус и крышка */
                const bw = 26 * sc;
                const bh = 34 * sc;
                ctx.fillStyle = '#161d29';
                ctx.beginPath();
                ctx.moveTo(-bw / 2, 0);
                ctx.lineTo(-bw * 0.42, -bh);
                ctx.lineTo(bw * 0.42, -bh);
                ctx.lineTo(bw / 2, 0);
                ctx.closePath();
                ctx.fill();
                ctx.fillStyle = '#1f2836';
                ctx.fillRect(-bw * 0.48, -bh - 5 * sc, bw * 0.96, 5 * sc);
                /* Тонкий блик по краю */
                ctx.fillStyle = 'rgba(150,190,240,0.10)';
                ctx.fillRect(-bw * 0.42, -bh, 2 * sc, bh);
            } else if (kind === 1) {
                /* Ящик с мусором: прямоугольник и мешки сверху */
                const bw = 30 * sc;
                ctx.fillStyle = '#141a24';
                ctx.fillRect(-bw / 2, -26 * sc, bw, 26 * sc);
                ctx.fillStyle = '#1d2531';
                ctx.beginPath();
                ctx.ellipse(-6 * sc, -28 * sc, 9 * sc, 6 * sc, 0, 0, SS.TAU);
                ctx.ellipse(7 * sc, -26 * sc, 7 * sc, 5 * sc, 0, 0, SS.TAU);
                ctx.fill();
            } else if (kind === 2) {
                /* Столбик ограждения с двумя кольцами */
                ctx.fillStyle = '#151c27';
                ctx.fillRect(-2 * sc, -30 * sc, 4 * sc, 30 * sc);
                ctx.strokeStyle = '#151c27';
                ctx.lineWidth = 2.4 * sc;
                for (let k = 0; k < 2; k++) {
                    ctx.beginPath();
                    ctx.arc(0, -22 * sc + k * 11 * sc, 5 * sc, 0, SS.TAU);
                    ctx.stroke();
                }
                ctx.fillStyle = 'rgba(160,200,250,0.10)';
                ctx.fillRect(-2 * sc, -30 * sc, 1.4 * sc, 30 * sc);
            } else {
                /* Припаркованный велосипед: два колеса и рама */
                ctx.strokeStyle = '#1a2130';
                ctx.lineWidth = 2 * sc;
                ctx.beginPath();
                ctx.arc(-13 * sc, -10 * sc, 10 * sc, 0, SS.TAU);
                ctx.stroke();
                ctx.beginPath();
                ctx.arc(12 * sc, -10 * sc, 10 * sc, 0, SS.TAU);
                ctx.stroke();
                ctx.beginPath();
                ctx.moveTo(-13 * sc, -10 * sc);
                ctx.lineTo(-2 * sc, -24 * sc);
                ctx.lineTo(12 * sc, -10 * sc);
                ctx.moveTo(-2 * sc, -24 * sc);
                ctx.lineTo(3 * sc, -10 * sc);
                ctx.stroke();
                /* Руль и седло */
                ctx.beginPath();
                ctx.moveTo(12 * sc, -10 * sc);
                ctx.lineTo(14 * sc, -25 * sc);
                ctx.stroke();
                ctx.fillStyle = '#1a2130';
                ctx.fillRect(10 * sc, -27 * sc, 8 * sc, 2 * sc);
                ctx.fillRect(-6 * sc, -26 * sc, 8 * sc, 2.4 * sc);
            }

            ctx.restore();
        }
    },

    drawWires(ctx, s) {
        ctx.strokeStyle = 'rgba(6,9,14,0.9)';
        ctx.lineWidth = 1.6;
        for (let k = 0; k < 2; k++) {
            const topY = s.hor - (250 + k * 34) * s.sc;
            ctx.beginPath();
            ctx.moveTo(-10, topY);
            const seg = s.w / 3;
            for (let i = 0; i < 3; i++) {
                const x0 = i * seg;
                const sag = 22 * s.sc;
                ctx.quadraticCurveTo(x0 + seg * 0.5, topY + sag, x0 + seg, topY);
            }
            ctx.stroke();
        }
    },

    drawBeat(ctx, s, t, pulse) {
        const n = 7;
        const bw = 3.4 * s.sc;
        const gap = 3.2 * s.sc;
        const x0 = s.w - 26 * s.sc;
        const y0 = s.h - 22 * s.sc;
        ctx.save();
        for (let i = 0; i < n; i++) {
            const v = 0.25 + 0.75 * Math.abs(
                Math.sin(t * (2.1 + i * 0.31) + i * 1.7)
            );
            const hgt = (6 + v * 16 + pulse * 8) * s.sc;
            ctx.fillStyle = 'rgba(255,180,120,' + (0.22 + v * 0.5).toFixed(2) + ')';
            ctx.fillRect(x0 - i * (bw + gap), y0 - hgt, bw, hgt);
        }
        ctx.restore();
    }
});
