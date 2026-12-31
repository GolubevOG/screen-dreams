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
/* Retro — 8-bit закатный пейзаж на экране старого компьютера.
 *
 * Сцена рисуется в маленький буфер (~360×200 «пикселей») и растягивается
 * на экран без сглаживания — так получается настоящая пиксельная графика.
 * Поверх — CRT: скан-линии, апертурная решётка, свечение люминофора,
 * затемнение по краям трубки.
 *
 * Содержание: полосатое закатное небо, крупное полосатое солнце у горизонта,
 * звёзды, два ряда гор, тёмная земля с уходящей вдаль дорогой и бегущими
 * полосами разметки, силуэты деревьев по краям, птица.
 *
 * Слои: небо → звёзды → солнце → дальние горы → ближние горы → земля →
 * дорога → деревья → трава → CRT.
 */

/** Расширенная 8-bit палитра: тёмный индиго → маджента → закатное золото. */
const RETRO_PALETTE = [
    '#05030f', '#0d0a22', '#171238', '#241a56',
    '#3a2470', '#5a2d88', '#7c3695', '#a03f96',
    '#c2497f', '#dd5b64', '#f07a4e', '#ff9c3e',
    '#ffbe45', '#ffe07a', '#fff3b8', '#ffffff',
    '#062e2e', '#0d4f42', '#166b52', '#2f9c74',
    '#0c2a44', '#14456b', '#1e6a8c', '#8fd8e8'
];

SS.start({
    title: 'Retro',

    init(s) {
        s.random = SS.rng(1985);
        s.noise = SS.makeNoise(64);

        // Буфер низкого разрешения: пиксель = 3-6 экранных пикселей
        s.px = Math.max(2, Math.round(Math.min(s.w, s.h) / 200));
        s.bw = Math.ceil(s.w / s.px);
        s.bh = Math.ceil(s.h / s.px);

        s.buf = document.createElement('canvas');
        s.buf.width = s.bw;
        s.buf.height = s.bh;
        s.bctx = s.buf.getContext('2d');
        s.bctx.imageSmoothingEnabled = false;

        // Горизонт в пикселях буфера
        s.horizon = Math.round(s.bh * 0.60);

        // Звёзды — только в верхней половине неба
        s.stars = [];
        const starCount = Math.round(s.bw * 0.42);
        for (let i = 0; i < starCount; i++) {
            s.stars.push({
                x: Math.floor(s.random() * s.bw),
                y: Math.floor(s.random() * s.horizon * 0.62),
                big: s.random() > 0.87,
                phase: s.random() * SS.TAU,
                speed: 0.6 + s.random() * 2.0
            });
        }

        // Профили гор
        s.farRidge = [];
        for (let x = 0; x <= s.bw; x += 2) {
            const n = s.noise.fbm(x * 0.016, 5.3, 4, 2.1, 0.55);
            s.farRidge.push(Math.round(s.horizon - 3 - Math.pow(n, 1.4) * s.bh * 0.20));
        }
        s.nearRidge = [];
        for (let x = 0; x <= s.bw; x += 2) {
            const n = s.noise.fbm(x * 0.032, 17.7, 4, 2.3, 0.5);
            const n2 = s.noise.fbm(x * 0.09, 3.1, 3, 2.4, 0.5);
            s.nearRidge.push(Math.round(s.horizon - 1 - Math.pow(n * 0.7 + n2 * 0.3, 1.7) * s.bh * 0.11));
        }

        // Деревья:
        //  - дальний ряд мелких силуэтов вдоль горизонта (глубина)
        //  - крупные ели по краям кадра (передний план)
        s.farTrees = [];
        const farCount = Math.max(10, Math.round(s.bw / 14));
        for (let i = 0; i < farCount; i++) {
            s.farTrees.push({
                x: s.random() * s.bw,
                h: 4 + s.random() * 7,
                type: s.random() > 0.4 ? 0 : 1
            });
        }
        s.fgTrees = [
            { x: -0.02, h: 0.52, type: 0 },
            { x: 0.055, h: 0.36, type: 1 },
            { x: 0.145, h: 0.24, type: 0 },
            { x: 1.02, h: 0.58, type: 0 },
            { x: 0.945, h: 0.38, type: 0 },
            { x: 0.855, h: 0.26, type: 1 }
        ];

        s.scroll = 0;
        s.scrollSpeed = 20;

        // Птица
        s.birdX = -12;
        s.birdY = s.horizon * 0.42;

        this.buildCrt(s);
    },

    /** Слой CRT: скан-линии, апертурная решётка, винъетка. */
    buildCrt(s) {
        s.crt = document.createElement('canvas');
        s.crt.width = Math.max(2, Math.round(s.w));
        s.crt.height = Math.max(2, Math.round(s.h));
        const g = s.crt.getContext('2d');
        g.clearRect(0, 0, s.crt.width, s.crt.height);

        const step = Math.max(2, Math.round(s.px));
        g.fillStyle = 'rgba(0,0,0,0.30)';
        for (let y = 0; y < s.crt.height; y += step) {
            g.fillRect(0, y, s.crt.width, Math.max(1, step * 0.45));
        }

        // Апертурная решётка: чередование цветных субпикселей
        for (let x = 0; x < s.crt.width; x += 3) {
            g.fillStyle = 'rgba(255,90,140,0.040)';
            g.fillRect(x, 0, 1, s.crt.height);
            g.fillStyle = 'rgba(90,255,160,0.034)';
            g.fillRect(x + 1, 0, 1, s.crt.height);
            g.fillStyle = 'rgba(120,150,255,0.040)';
            g.fillRect(x + 2, 0, 1, s.crt.height);
        }

        const vg = g.createRadialGradient(
            s.crt.width * 0.5, s.crt.height * 0.5, Math.min(s.crt.width, s.crt.height) * 0.32,
            s.crt.width * 0.5, s.crt.height * 0.5, Math.hypot(s.crt.width, s.crt.height) * 0.60
        );
        vg.addColorStop(0, 'rgba(0,0,0,0)');
        vg.addColorStop(1, 'rgba(0,0,0,0.70)');
        g.fillStyle = vg;
        g.fillRect(0, 0, s.crt.width, s.crt.height);

        const topBottom = g.createLinearGradient(0, 0, 0, s.crt.height);
        topBottom.addColorStop(0, 'rgba(0,0,0,0.30)');
        topBottom.addColorStop(0.18, 'rgba(0,0,0,0)');
        topBottom.addColorStop(0.82, 'rgba(0,0,0,0)');
        topBottom.addColorStop(1, 'rgba(0,0,0,0.36)');
        g.fillStyle = topBottom;
        g.fillRect(0, 0, s.crt.width, s.crt.height);
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        const b = s.bctx;

        /* ---- Небо: явные полосы от тёмного индиго к золоту у горизонта ---- */
        const skyStops = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
        const bands = skyStops.length;
        for (let i = 0; i < bands; i++) {
            const y0 = Math.floor((i / bands) * s.horizon);
            const y1 = Math.floor(((i + 1) / bands) * s.horizon);
            b.fillStyle = RETRO_PALETTE[skyStops[i]];
            b.fillRect(0, y0, s.bw, Math.max(1, y1 - y0));
        }

        /* ---- Звёзды ---- */
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const tw = 0.5 + 0.5 * Math.sin(t * st.speed + st.phase);
            if (tw < 0.30) continue;
            b.fillStyle = tw > 0.8 ? RETRO_PALETTE[15] : RETRO_PALETTE[13];
            b.fillRect(st.x, st.y, 1, 1);
            if (st.big) {
                b.fillStyle = RETRO_PALETTE[13];
                b.fillRect(st.x - 1, st.y, 1, 1);
                b.fillRect(st.x + 1, st.y, 1, 1);
                b.fillRect(st.x, st.y - 1, 1, 1);
                b.fillRect(st.x, st.y + 1, 1, 1);
            }
        }

        /* ---- Солнце: крупный диск с горизонтальными вырезами ---- */
        const sunX = Math.round(s.bw * 0.5);
        const sunY = Math.round(s.horizon - s.bh * 0.035);
        const sunR = Math.max(10, Math.round(s.bh * 0.20));
        for (let dy = -sunR; dy <= sunR; dy++) {
            const y = sunY + dy;
            if (y > s.horizon) continue;
            const half = Math.sqrt(Math.max(0, sunR * sunR - dy * dy));
            if (half < 0.5) continue;
            // Вырезы: чем ниже, тем толще тёмная полоса (стиль synthwave)
            const bandPhase = (dy + sunR) % 7;
            const cutDepth = 1 + Math.round(Math.max(0, dy / sunR) * 3.2);
            if (dy > 0 && bandPhase < cutDepth) continue;

            // Вертикальный градиент солнца: жёлтое сверху, оранжевое снизу
            const p = SS.clamp((dy + sunR) / (sunR * 2), 0, 1);
            b.fillStyle = p < 0.32 ? RETRO_PALETTE[13] : p < 0.58 ? RETRO_PALETTE[12] : p < 0.82 ? RETRO_PALETTE[11] : RETRO_PALETTE[10];
            b.fillRect(Math.round(sunX - half), y, Math.max(1, Math.round(half * 2)), 1);
        }

        /* ---- Птица ---- */
        s.birdX -= dt * 8;
        if (s.birdX < -14) {
            s.birdX = s.bw + 10;
            s.birdY = s.horizon * (0.18 + s.random() * 0.30);
        }
        const flap = Math.sin(t * 7) > 0 ? 1 : 0;
        b.fillStyle = RETRO_PALETTE[1];
        const bx = Math.round(s.birdX);
        const by = Math.round(s.birdY + Math.sin(t * 1.4) * 2);
        b.fillRect(bx, by, 3, 1);
        b.fillRect(bx - 1, by - flap, 1, 1);
        b.fillRect(bx + 3, by - flap, 1, 1);

        /* ---- Горы ---- */
        this.fillRidge(b, s.farRidge, s.horizon, RETRO_PALETTE[4], RETRO_PALETTE[8]);
        this.fillRidge(b, s.nearRidge, s.horizon, RETRO_PALETTE[2], RETRO_PALETTE[6]);

        /* ---- Земля: грунт у горизонта светлее, к низу уходит в темноту ---- */
        const groundY = s.horizon;
        const groundBands = 6;
        for (let i = 0; i < groundBands; i++) {
            const y0 = groundY + Math.floor((i / groundBands) * (s.bh - groundY));
            const y1 = groundY + Math.floor(((i + 1) / groundBands) * (s.bh - groundY));
            // Светлая кромка у горизонта → тёмный передний план: читается глубина
            b.fillStyle = i === 0 ? RETRO_PALETTE[8]
                : i === 1 ? RETRO_PALETTE[5]
                : i === 2 ? RETRO_PALETTE[4]
                : i === 3 ? RETRO_PALETTE[3]
                : i === 4 ? RETRO_PALETTE[2]
                : RETRO_PALETTE[1];
            b.fillRect(0, y0, s.bw, Math.max(1, y1 - y0));
        }

        /* ---- Дорога: узкая лента от горизонта к низу кадра ---- */
        s.scroll += s.scrollSpeed * dt;
        const roadTop = groundY;
        const roadBot = s.bh;
        const roadSpan = roadBot - roadTop;

        // Тело дороги: трапеция, расширяющаяся книзу. Рисуем столбиками.
        for (let y = roadTop; y < roadBot; y++) {
            const p = (y - roadTop) / roadSpan;          // 0 у горизонта, 1 внизу
            const halfW = (0.008 + Math.pow(p, 2.1) * 0.30) * s.bw;
            b.fillStyle = RETRO_PALETTE[1];
            b.fillRect(Math.round(s.bw * 0.5 - halfW), y, Math.max(1, Math.round(halfW * 2)), 1);
            // Кромки дороги — светлее, очерчивают перспективу
            b.fillStyle = RETRO_PALETTE[9];
            b.fillRect(Math.round(s.bw * 0.5 - halfW), y, 1, 1);
            b.fillRect(Math.round(s.bw * 0.5 + halfW) - 1, y, 1, 1);
        }

        // Разметка по центру: штрихи уменьшаются к горизонту и бегут навстречу
        for (let i = 0; i < 14; i++) {
            // Фаза прокрутки: p уменьшается во времени → штрихи едут вниз
            const phase = (i / 14 + s.scroll * 0.055) % 1;
            const p = phase * phase;                      // сгущение к горизонту
            const y = roadTop + p * roadSpan;
            const len = Math.max(1, Math.round(1 + p * 7));
            const halfW = Math.max(0.6, (0.008 + Math.pow(p, 2.1) * 0.30) * s.bw * 0.055);
            b.fillStyle = p > 0.45 ? RETRO_PALETTE[12] : RETRO_PALETTE[11];
            b.fillRect(Math.round(s.bw * 0.5 - halfW), Math.round(y), Math.max(1, Math.round(halfW * 2)), len);
        }

        /* ---- Деревья: дальний ряд у горизонта + крупный передний план ---- */
        for (let i = 0; i < s.farTrees.length; i++) {
            const tr = s.farTrees[i];
            const tx = (((tr.x - s.scroll * 0.10) % (s.bw + 16)) + s.bw + 16) % (s.bw + 16) - 8;
            // Дальние сидят чуть ниже горизонта, почти на линии земли
            const baseY = groundY + 1 + (tr.h * 0.35);
            this.drawTree(b, Math.round(tx), Math.round(baseY), tr.type, Math.round(tr.h), RETRO_PALETTE[2], null);
        }

        // Крупные ели по краям: растут от нижней кромки, обрамляют кадр
        for (let i = 0; i < s.fgTrees.length; i++) {
            const tr = s.fgTrees[i];
            const hgt = Math.round(tr.h * s.bh);
            const baseY = s.bh + Math.round(hgt * 0.02);
            this.drawTree(b, Math.round(tr.x * s.bw), baseY, tr.type, hgt, RETRO_PALETTE[0], null);
        }

        /* ---- Крупная трава на самом переднем плане ---- */
        b.fillStyle = RETRO_PALETTE[0];
        for (let i = 0; i < 60; i++) {
            const fx = (((i * 71.1 - s.scroll * 2.4) % (s.bw + 20)) + s.bw + 20) % (s.bw + 20) - 10;
            const fy = s.bh - 1 - (i % 2);
            const fh = 2 + (i % 3);
            b.fillRect(Math.round(fx), fy - fh, 1, fh);
            b.fillRect(Math.round(fx) + 1, fy - fh + 1, 1, Math.max(1, fh - 1));
        }

        /* ---- Композит на экран без сглаживания ---- */
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(s.buf, 0, 0, s.bw, s.bh, 0, 0, w, h);

        /* ---- Свечение люминофора ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(12 * s.quality) + 'px)';
        ctx.globalAlpha = 0.30 + 0.05 * Math.sin(t * 0.5);
        ctx.drawImage(s.buf, 0, 0, s.bw, s.bh, 0, 0, w, h);
        ctx.filter = 'blur(' + Math.round(3 * s.quality) + 'px)';
        ctx.globalAlpha = 0.16;
        ctx.drawImage(s.buf, 0, 0, s.bw, s.bh, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        /* ---- CRT ---- */
        ctx.drawImage(s.crt, 0, 0, w, h);

        // Медленная волна яркости по трубке
        const sweep = ((t * 0.10) % 1.3 - 0.15) * h;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const band = ctx.createLinearGradient(0, sweep - h * 0.10, 0, sweep + h * 0.10);
        band.addColorStop(0, 'rgba(180,220,255,0)');
        band.addColorStop(0.5, 'rgba(170,210,255,0.032)');
        band.addColorStop(1, 'rgba(180,220,255,0)');
        ctx.fillStyle = band;
        ctx.fillRect(0, sweep - h * 0.10, w, h * 0.20);
        ctx.restore();
    },

    /** Заливает гряду гор и рисует светлую кромку — пиксельными столбиками. */
    fillRidge(b, ridge, horizon, fill, edge) {
        const step = 2;
        for (let i = 0; i < ridge.length; i++) {
            const x = i * step;
            const y = ridge[i];
            b.fillStyle = fill;
            b.fillRect(x, y, step, horizon - y + 1);
            b.fillStyle = edge;
            b.fillRect(x, y, step, 1);
        }
    },

    /** Дерево-силуэт заданной высоты: ёлка (0) или лиственное (1). */
    drawTree(b, x, baseY, type, hgt, dark, edge) {
        // dark — тело силуэта, edge — подсвеченная кромка (null — без кромки)
        if (type === 0) {
            // Ёлка: ярусы-треугольники, каждый шире предыдущего
            const tiers = hgt > 20 ? 5 : hgt > 10 ? 4 : 3;
            for (let i = 0; i < tiers; i++) {
                const p = i / tiers;
                const tierH = Math.max(1, Math.round(hgt / tiers));
                const wHalf = Math.max(1, Math.round(0.7 + p * (hgt * 0.22)));
                const yTop = baseY - hgt + Math.round(i * tierH * 0.86);
                // Треугольник яруса строка за строкой
                for (let r = 0; r < tierH; r++) {
                    const ww = Math.max(1, Math.round((wHalf * (r + 1)) / tierH));
                    b.fillStyle = dark;
                    b.fillRect(x - ww, yTop + r, ww * 2 + 1, 1);
                    if (edge) {
                        b.fillStyle = edge;
                        b.fillRect(x + ww, yTop + r, 1, 1);
                    }
                }
            }
            b.fillStyle = dark;
            b.fillRect(x, baseY - 1, 1, 2);
        } else {
            // Лиственное: ствол и округлая крона
            const trunkH = Math.max(1, Math.round(hgt * 0.30));
            b.fillStyle = dark;
            b.fillRect(x, baseY - trunkH, 1, trunkH);
            const crownR = Math.max(1, Math.round(hgt * 0.26));
            const cy = baseY - trunkH - crownR;
            for (let dy = -crownR; dy <= crownR; dy++) {
                const half = Math.round(Math.sqrt(Math.max(0, crownR * crownR - dy * dy)));
                b.fillStyle = dark;
                b.fillRect(x - half, cy + dy, half * 2 + 1, 1);
                if (edge) {
                    b.fillStyle = edge;
                    b.fillRect(x + half, cy + dy, 1, 1);
                }
            }
        }
    }
});
