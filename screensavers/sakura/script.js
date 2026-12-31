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
/* Sakura — ветка сакуры и лепестки в вечернем свете.
 *
 * Главное, чего не хватало прежней версии: сцены. Были только лепестки
 * на пустом фоне. Здесь есть ветка — она не декоративная рамка, а
 * источник лепестков и опора композиции.
 *
 * Ветка строится рекурсивно: ствол, от него сучья, от них веточки.
 * Каждая следующая ветвь тоньше и короче. Углы разветвления случайны,
 * но с ограничением — дерево не должно выглядеть как паук.
 *
 * На ветках сидят цветы: пять лепестков с округлым краем, светлое
 * ядро, тычинки. Часть цветов раскрыта не полностью.
 *
 * Лепестки падают по-настоящему: каждый — плоская пластинка, которая
 * качается вокруг своей оси, поэтому его ширина на экране периодически
 * сжимается в ноль — лепесток переворачивается. Плюс снос ветром и
 * медленное вращение.
 *
 * Слои: градиент неба → солнце и дымка → дальние ветки → цветы →
 * падающие лепестки → передние ветки → виньетка.
 */
SS.start({
    title: 'Sakura',

    init(s) {
        s.random = SS.rng(4242);

        s.branches = [];
        s.flowers = [];
        s.petals = [];

        s._w = 0;
        s._h = 0;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.branches.length) return;
        s._w = w;
        s._h = h;

        const r = s.random;

        /* Одна крупная ветка входит сверху-слева и уходит вправо.
         * Вторая помельче — снизу, для баланса. */
        s.branches = [];
        s.flowers = [];

        this.growBranch(s, w * 0.02, h * 0.10, 0.30, -0.18, Math.min(w, h) * 0.40, 0, 6);
        s.branches.sort((a, b) => a.depth - b.depth);

        /* Падающие лепестки */
        s.petals = [];
        const petalCount = 46;
        for (let i = 0; i < petalCount; i++) {
            s.petals.push(this.newPetal(s, true));
        }
    },

    /**
     * Рекурсивное построение ветви. Возвращает ничего, но добавляет
     * сегменты в s.branches и цветы в s.flowers.
     *
     * x, y — начало; ang — направление; len — длина; depth — уровень.
     */
    growBranch(s, x, y, ang, curl, len, depth, maxDepth) {
        const r = s.random;

        /* Сегмент рисуем ломаной из нескольких точек: ветка не прямая,
         * она изгибается. Поэтому храним массив точек. */
        const steps = 5;
        const pts = [{ x: x, y: y }];
        let px = x;
        let py = y;
        let a = ang;

        for (let i = 0; i < steps; i++) {
            a += curl * 0.16;
            px += Math.cos(a) * (len / steps);
            py += Math.sin(a) * (len / steps);
            pts.push({ x: px, y: py });
        }

        const width = Math.max(1.2, (maxDepth - depth + 1) * Math.min(s.w, s.h) * 0.0055);
        s.branches.push({
            pts: pts,
            w: width,
            depth: depth,
            /* Передние (глубокие) ветки темнее */
            dark: depth / maxDepth
        });

        /* Цветы на ветке: ближе к концу больше */
        const flowerCount = depth >= maxDepth - 3 ? 2 + Math.floor(r() * 3) : Math.floor(r() * 2);
        for (let i = 0; i < flowerCount; i++) {
            const t = 0.45 + r() * 0.55;
            const fpt = this.pointOn(pts, t);
            /* Цветы висят по обе стороны ветки */
            const perp = a + Math.PI * 0.5;
            const off = (r() - 0.5) * width * 2.4;
            s.flowers.push({
                x: fpt.x + Math.cos(perp) * off,
                y: fpt.y + Math.sin(perp) * off,
                size: Math.min(s.w, s.h) * (0.012 + r() * 0.011) * (1 + depth / maxDepth * 0.5),
                rot: r() * SS.TAU,
                /* Не все цветы раскрыты полностью */
                open: 0.55 + r() * 0.45,
                hue: 330 + r() * 22,
                depth: depth,
                phase: r() * SS.TAU
            });
        }

        if (depth >= maxDepth) return;

        /* Разветвление: 2-3 потомка, углы в стороны */
        const kids = r() < 0.35 ? 3 : 2;
        for (let i = 0; i < kids; i++) {
            const spread = (i - (kids - 1) * 0.5) * (0.55 + r() * 0.45);
            const childAng = a + spread + (r() - 0.5) * 0.25;
            const childLen = len * (0.62 + r() * 0.18);
            const childCurl = curl * 0.7 + (r() - 0.5) * 0.5;
            this.growBranch(s, px, py, childAng, childCurl, childLen, depth + 1, maxDepth);
        }
    },

    /** Точка вдоль ломаной по параметру t ∈ [0,1]. */
    pointOn(pts, t) {
        const total = pts.length - 1;
        const f = t * total;
        const i0 = Math.min(total - 1, Math.floor(f));
        const frac = f - i0;
        const a = pts[i0];
        const b = pts[i0 + 1];
        return {
            x: a.x + (b.x - a.x) * frac,
            y: a.y + (b.y - a.y) * frac
        };
    },

    newPetal(s, initial) {
        const r = s.random;
        const { w, h } = s;
        return {
            x: r() * w * 1.2 - w * 0.1,
            y: initial ? r() * h : -h * 0.04 - r() * h * 0.1,
            size: Math.min(w, h) * (0.009 + r() * 0.010),
            /* Угол поворота лепестка в плоскости экрана */
            rot: r() * SS.TAU,
            rotSpeed: (r() - 0.5) * 1.4,
            /* Фаза «переворота»: ширина лепестка = cos этого угла */
            flip: r() * SS.TAU,
            flipSpeed: 1.6 + r() * 2.4,
            /* Скорость падения и сноса */
            vy: Math.min(w, h) * (0.030 + r() * 0.035),
            vx: Math.min(w, h) * (0.012 + r() * 0.030),
            sway: r() * SS.TAU,
            swaySpeed: 0.5 + r() * 1.2,
            swayAmp: Math.min(w, h) * (0.010 + r() * 0.020),
            hue: 332 + r() * 20,
            sat: 62 + r() * 26,
            light: 78 + r() * 12,
            alpha: 0.55 + r() * 0.40,
            /* Мелкая точка-тень на лепестке */
            notch: r()
        };
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        /* --- Небо: тёплый вечерний градиент --- */
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#1b1024');
        sky.addColorStop(0.35, '#2e1728');
        sky.addColorStop(0.62, '#4a2033');
        sky.addColorStop(0.82, '#6d3038');
        sky.addColorStop(1, '#3a1a24');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* --- Солнце низко над горизонтом: тёплое свечение справа --- */
        const sunX = w * 0.78;
        const sunY = h * 0.58;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, sunX, sunY, Math.max(w, h) * 0.55, 'rgba(255,170,120,0.95)', 0.14);
        SS.glow(ctx, sunX, sunY, Math.max(w, h) * 0.22, 'rgba(255,200,150,0.95)', 0.20);
        ctx.restore();

        /* --- Дальняя дымка: размытые силуэты --- */
        ctx.save();
        ctx.globalAlpha = 0.16;
        for (let i = 0; i < 5; i++) {
            const bx = w * (0.18 + i * 0.17);
            const by = h * (0.78 + Math.sin(i * 2.1) * 0.02);
            const bw = w * (0.28 + s.random() * 0.0);
            const grad = ctx.createRadialGradient(bx, by, 0, bx, by, w * 0.16);
            grad.addColorStop(0, 'rgba(120,60,90,0.9)');
            grad.addColorStop(1, 'rgba(120,60,90,0)');
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(bx, by, w * 0.16, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* --- Ветки: дальние сначала (они светлее и тоньше) --- */
        this.drawBranches(s, t, false);
        this.drawFlowers(s, t, false);

        /* --- Падающие лепестки --- */
        this.updatePetals(s, dt);
        this.drawPetals(s);

        /* --- Передние ветки поверх лепестков: глубина --- */
        this.drawBranches(s, t, true);
        this.drawFlowers(s, t, true);

        SS.vignette(ctx, w, h, 0.88);
    },

    /** Ветки. front=false — дальние (лёгкие), front=true — ближние (тёмные). */
    drawBranches(s, t, front) {
        const { ctx } = s;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        for (let i = 0; i < s.branches.length; i++) {
            const br = s.branches[i];
            const isFront = br.depth > 3;
            if (isFront !== front) continue;

            const pts = br.pts;
            const wobble = Math.sin(t * 0.4 + i) * 0.6;

            /* Три слоя: мягкая тень, тело, светлая кромка сверху —
             * ветка выглядит цилиндрической. */
            const bodyL = front ? 10 : 22;
            const bodyHue = front ? 340 : 350;

            ctx.strokeStyle = SS.hsl(bodyHue, 22, bodyL * 0.7, 0.95);
            ctx.lineWidth = br.w * 1.5;
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x + wobble, pts[k].y);
            ctx.stroke();

            ctx.strokeStyle = SS.hsl(bodyHue, 20, bodyL, 0.95);
            ctx.lineWidth = br.w;
            ctx.stroke();

            /* Кромка: тонкая светлая полоса по верхнему краю ветки */
            if (br.w > 2) {
                ctx.strokeStyle = SS.hsl(bodyHue + 15, 35, bodyL + 26, 0.30);
                ctx.lineWidth = Math.max(0.6, br.w * 0.28);
                ctx.beginPath();
                ctx.moveTo(pts[0].x, pts[0].y - br.w * 0.3);
                for (let k = 1; k < pts.length; k++) {
                    ctx.lineTo(pts[k].x + wobble, pts[k].y - br.w * 0.3);
                }
                ctx.stroke();
            }
        }
        ctx.restore();
    },

    /** Цветок рисуется один раз в спрайт и дальше только копируется.
     *
     * В кадре у сцены около тысячи цветов по пять лепестков: каждый лепесток
     * строил свой линейный градиент, ядро — радиальный. Это 5000 градиентов
     * на кадр и 11 fps. Спрайт на оттенок снимает всё это: остаётся
     * drawImage, который в разы дешевле.
     */
    flowerSprite(s, hue) {
        if (!s.sprites) s.sprites = {};
        const key = Math.round(hue / 6) * 6;
        if (s.sprites[key]) return s.sprites[key];

        const R = 128;
        const cv = document.createElement('canvas');
        cv.width = R * 2;
        cv.height = R * 2;
        const g = cv.getContext('2d');
        g.translate(R, R);

        const size = R * 0.72;
        /* Пять лепестков */
        for (let k = 0; k < 5; k++) {
            g.save();
            g.rotate((k / 5) * SS.TAU);
            const L = size;
            const Wd = size * 0.62;
            g.beginPath();
            g.moveTo(0, 0);
            g.bezierCurveTo(Wd * 0.5, -L * 0.32, Wd * 0.62, -L * 0.90, 0, -L);
            g.bezierCurveTo(-Wd * 0.62, -L * 0.90, -Wd * 0.5, -L * 0.32, 0, 0);
            g.closePath();
            const grad = g.createLinearGradient(0, 0, 0, -L);
            grad.addColorStop(0, SS.hsl(key - 4, 70, 68, 0.92));
            grad.addColorStop(0.55, SS.hsl(key, 78, 84, 0.95));
            grad.addColorStop(1, SS.hsl(key + 8, 88, 93, 0.98));
            g.fillStyle = grad;
            g.fill();

            g.strokeStyle = SS.hsl(key - 6, 55, 62, 0.30);
            g.lineWidth = Math.max(0.4, size * 0.025);
            g.beginPath();
            g.moveTo(0, -size * 0.08);
            g.lineTo(0, -L * 0.82);
            g.stroke();

            g.fillStyle = SS.hsl(key + 4, 65, 96, 0.75);
            g.beginPath();
            g.arc(0, -L * 0.94, size * 0.10, 0, SS.TAU);
            g.fill();
            g.restore();
        }

        /* Ядро */
        const coreR = size * 0.26;
        const coreGrad = g.createRadialGradient(0, 0, 0, 0, 0, coreR);
        coreGrad.addColorStop(0, SS.hsl(key + 12, 78, 48, 0.9));
        coreGrad.addColorStop(1, SS.hsl(key, 70, 62, 0.35));
        g.fillStyle = coreGrad;
        g.beginPath();
        g.arc(0, 0, coreR, 0, SS.TAU);
        g.fill();

        /* Тычинки */
        for (let k = 0; k < 6; k++) {
            const a = (k / 6) * SS.TAU;
            const len = size * 0.30;
            const ex = Math.cos(a) * len;
            const ey = Math.sin(a) * len;
            g.strokeStyle = SS.hsl(key + 20, 50, 72, 0.5);
            g.lineWidth = Math.max(0.4, size * 0.02);
            g.beginPath();
            g.moveTo(0, 0);
            g.lineTo(ex, ey);
            g.stroke();
            g.fillStyle = SS.hsl(45, 80, 70, 0.75);
            g.beginPath();
            g.arc(ex, ey, Math.max(0.5, size * 0.035), 0, SS.TAU);
            g.fill();
        }

        s.sprites[key] = cv;
        return cv;
    },

    /** Цветы: пять лепестков, ядро с тычинками. */
    drawFlowers(s, t, front) {
        const { ctx } = s;
        ctx.save();

        for (let i = 0; i < s.flowers.length; i++) {
            const fl = s.flowers[i];
            const isFront = fl.depth > 3;
            if (isFront !== front) continue;

            const size = fl.size * fl.open;
            const breath = 0.96 + 0.04 * Math.sin(t * 0.8 + fl.phase);
            const sprite = this.flowerSprite(s, fl.hue);
            /* Масштаб: спрайт нарисован с лепестком длиной 0.72 радиуса,
             * значит диаметр цветка в спрайте — 1.44R */
            const scale = (size * breath) / (128 * 0.72);

            ctx.save();
            ctx.translate(fl.x, fl.y);
            ctx.rotate(fl.rot);
            const d = 256 * scale;
            ctx.drawImage(sprite, -d * 0.5, -d * 0.5, d, d);
            ctx.restore();
        }

        ctx.restore();
    },

    updatePetals(s, dt) {
        const { w, h } = s;

        for (let i = 0; i < s.petals.length; i++) {
            const p = s.petals[i];

            p.y += p.vy * dt;
            p.sway += p.swaySpeed * dt;
            p.x += (p.vx + Math.sin(p.sway) * p.swayAmp) * dt;
            p.rot += p.rotSpeed * dt;
            p.flip += p.flipSpeed * dt;

            /* Улетел за низ или вправо — рождаем новый сверху */
            if (p.y > h + p.size * 4 || p.x > w + p.size * 6) {
                s.petals[i] = this.newPetal(s, false);
            }
        }
    },

    /** Лепесток: пластинка, видимая ширина которой зависит от переворота. */
    drawPetals(s) {
        const { ctx } = s;

        ctx.save();
        for (let i = 0; i < s.petals.length; i++) {
            const p = s.petals[i];

            /* Ширина = косинус фазы переворота: в нуле лепесток виден
             * с ребра, в единице — плоско. Это и даёт ощущение, что он
             * кувыркается в воздухе. */
            const flatness = Math.cos(p.flip);
            const widthScale = Math.abs(flatness);
            if (widthScale < 0.06) continue;

            ctx.save();
            ctx.translate(p.x, p.y);
            ctx.rotate(p.rot);
            ctx.scale(widthScale, 1);

            const size = p.size;

            ctx.beginPath();
            /* Форма лепестка: основание узкое, конец округлый с выемкой */
            ctx.moveTo(0, 0);
            ctx.bezierCurveTo(size * 0.62, -size * 0.30, size * 0.66, -size * 0.92, size * 0.16, -size);
            ctx.bezierCurveTo(size * 0.06, -size * 1.05, -size * 0.06, -size * 1.05, -size * 0.16, -size);
            ctx.bezierCurveTo(-size * 0.66, -size * 0.92, -size * 0.62, -size * 0.30, 0, 0);
            ctx.closePath();

            /* Цвет: у плоского лепестка ярче, у повёрнутого ребром — тусклее */
            const lit = 0.55 + 0.45 * widthScale;
            const grad = ctx.createLinearGradient(0, 0, 0, -size);
            grad.addColorStop(0, SS.hsl(p.hue - 6, p.sat * 0.9, p.light * 0.74, p.alpha * lit));
            grad.addColorStop(0.5, SS.hsl(p.hue, p.sat, p.light, p.alpha * lit));
            grad.addColorStop(1, SS.hsl(p.hue + 8, p.sat * 0.8, Math.min(98, p.light + 12), p.alpha * lit));
            ctx.fillStyle = grad;
            ctx.fill();

            /* Тонкая тёмная кромка — лепесток отделяется от фона */
            ctx.strokeStyle = SS.hsl(p.hue - 10, p.sat * 0.7, 55, p.alpha * lit * 0.35);
            ctx.lineWidth = Math.max(0.4, size * 0.05);
            ctx.stroke();

            /* Жилка */
            ctx.strokeStyle = SS.hsl(p.hue - 8, p.sat * 0.5, 62, p.alpha * lit * 0.35);
            ctx.lineWidth = Math.max(0.3, size * 0.035);
            ctx.beginPath();
            ctx.moveTo(0, -size * 0.10);
            ctx.lineTo(0, -size * 0.80);
            ctx.stroke();

            ctx.restore();
        }
        ctx.restore();
    }
});
