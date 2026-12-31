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
/* Snake — змейка, которая играет сама.
 *
 * Слои (сзади вперёд):
 *   1. фон: тёмно-зелёный градиент с дышащим свечением
 *   2. едва заметная сетка клеток и рамка поля
 *   3. яблоко: пульсирующее ядро с ореолом
 *   4. тело змейки: сегменты с градиентом по длине, голова ярче
 *   5. искры при съедании яблока
 *   6. счёт, виньетка
 *
 * ИИ: жадный выбор из разрешённых направлений — минимум манхэттенского
 * расстояния до яблока, но с проверкой, что ход не ведёт в тело и что
 * из новой клетки остаётся свободное место (проверка достижимости BFS
 * с ограничением по бюджету). Это защищает от самоубийства в угол.
 */
SS.start({
    title: 'Snake',

    init(s) {
        s.random = SS.rng(990211);

        // Поле: клетки ~ по 26 px, вписанные в экран с отступами
        s.fieldL = Math.round(s.w * 0.06);
        s.fieldT = Math.round(s.h * 0.10);
        s.fieldW = s.w - s.fieldL * 2;
        s.fieldH = s.h - s.fieldT - Math.round(s.h * 0.10);

        s.cell = Math.round(Math.min(s.fieldW / 26, s.fieldH / 15));
        s.cell = Math.max(12, s.cell);
        s.cols = Math.max(10, Math.floor(s.fieldW / s.cell));
        s.rows = Math.max(8, Math.floor(s.fieldH / s.cell));

        // Центрируем поле по фактическому размеру сетки
        const gw = s.cols * s.cell;
        const gh = s.rows * s.cell;
        s.gridL = s.fieldL + (s.fieldW - gw) * 0.5;
        s.gridT = s.fieldT + (s.fieldH - gh) * 0.5;
        s.gridW = gw;
        s.gridH = gh;

        // Шаг змейки: 13 клеток в секунду
        s.tickRate = 13;
        s.tickAcc = 0;

        s.speedBoost = 1;   // ускоряется кликом
        s.boostUntil = 0;

        // След от предыдущих позиций для плавной интерполяции
        s.snake = [];
        s.prev = [];
        s.dir = { x: 1, y: 0 };
        s.pendingDir = { x: 1, y: 0 };

        this.resetSnake(s, 16);
        s.food = null;
        this.placeFood(s);

        s.sparks = [];
        s.eatFlash = 0;
        s.score = 0;
        s.best = 0;
        s.pointerCell = null;

        // Пылинки-светлячки вокруг поля
        s.motes = [];
        for (let i = 0; i < 60; i++) {
            s.motes.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.6 + s.random() * 1.8,
                a: 0.05 + s.random() * 0.18,
                phase: s.random() * SS.TAU,
                speed: 0.3 + s.random() * 0.9,
                drift: (s.random() - 0.5) * 12
            });
        }

        // Туманность: низкое разрешение, пересчитывается через кадры
        s.nebW = 160;
        s.nebH = Math.max(8, Math.round((160 * s.h) / s.w));
        s.neb = document.createElement('canvas');
        s.neb.width = s.nebW;
        s.neb.height = s.nebH;
        s.nebCtx = s.neb.getContext('2d');
        s.nebImg = s.nebCtx.createImageData(s.nebW, s.nebH);
        s.nebNoise = SS.makeNoise(31415);
        s.nebTimer = 0;

        // Плёночное зерно: мелкий цветной шум, накладывается в конце кадра
        const grainSize = 160;
        s.grain = document.createElement('canvas');
        s.grain.width = grainSize;
        s.grain.height = grainSize;
        const gctx = s.grain.getContext('2d');
        const gimg = gctx.createImageData(grainSize, grainSize);
        for (let i = 0; i < gimg.data.length; i += 4) {
            gimg.data[i] = 70 + Math.floor(s.random() * 160);
            gimg.data[i + 1] = 70 + Math.floor(s.random() * 160);
            gimg.data[i + 2] = 70 + Math.floor(s.random() * 160);
            gimg.data[i + 3] = 255;
        }
        gctx.putImageData(gimg, 0, 0);
        s.grainPattern = null;

        // Боке в глубине: большие мягкие диски, дают цвет и объём
        s.bokeh = [];
        for (let i = 0; i < 14; i++) {
            s.bokeh.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: s.h * (0.05 + s.random() * 0.13),
                hue: 150 + s.random() * 130,
                a: 0.05 + s.random() * 0.085,
                phase: s.random() * SS.TAU,
                speed: 0.08 + s.random() * 0.16,
                vx: (s.random() - 0.5) * 8,
                vy: (s.random() - 0.5) * 6
            });
        }

        // Прогрев партии: к первому кадру змейка уже длинная, счёт не нулевой
        for (let i = 0; i < 420; i++) {
            if (s.snake.length === 0) {
                this.resetSnake(s, 8);
                this.placeFood(s);
            }
            this.tick(s);
        }
        // Смерть на прогреве не должна оставить пустое поле
        if (s.snake.length === 0) {
            this.resetSnake(s, 14);
            this.placeFood(s);
        }
        s.prev = s.snake.map((p) => ({ x: p.x, y: p.y }));
        s.tickAcc = 0.5;
        s.sparks.length = 0;
    },

    /** Змейка начинает с горизонтальной «кишки» по центру. */
    resetSnake(s, length) {
        const cy = Math.floor(s.rows * 0.5);
        const len = Math.min(length || 7, Math.floor(s.cols * 0.45));
        const cx = Math.floor(s.cols * 0.30) + Math.max(0, len - 7);
        s.snake = [];
        for (let i = 0; i < len; i++) {
            s.snake.push({ x: cx - i, y: cy });
        }
        s.prev = s.snake.map((p) => ({ x: p.x, y: p.y }));
        s.dir = { x: 1, y: 0 };
        s.pendingDir = { x: 1, y: 0 };
        s.grow = 0;
    },

    onPointerDown(p, s) {
        s.speedBoost = 2.2;
        s.boostUntil = s.t + 1.2;
        const c = this.cellAt(s, p.x, p.y);
        s.pointerCell = c;
        for (let i = 0; i < 22; i++) {
            const a = s.random() * SS.TAU;
            const sp = 40 + s.random() * 200;
            s.sparks.push({
                x: p.x, y: p.y,
                vx: Math.cos(a) * sp,
                vy: Math.sin(a) * sp,
                life: 0.4 + s.random() * 0.6,
                max: 1,
                r: 1 + s.random() * 2.4,
                hue: 105 + s.random() * 60
            });
        }
    },

    cellAt(s, x, y) {
        return {
            c: Math.floor((x - s.gridL) / s.cell),
            r: Math.floor((y - s.gridT) / s.cell)
        };
    },

    frame(s) {
        const dt = s.dt;

        // Отложенный респавн после смерти
        if (s.snake.length === 0) {
            if (!s.respawnAt) s.respawnAt = s.t + 0.55;
            if (s.t >= s.respawnAt) {
                s.respawnAt = 0;
                this.resetSnake(s);
                this.placeFood(s);
            }
            this.stepVisuals(s, dt);
            this.drawScene(s);
            return;
        }

        // Буст затухает
        if (s.t > s.boostUntil) s.speedBoost += (1 - s.speedBoost) * Math.min(1, dt * 6);

        // Шаг игры фиксированный: интерполяция внутри тика даёт плавное движение
        s.tickAcc += dt * s.tickRate * s.speedBoost;
        let guard = 0;
        while (s.tickAcc >= 1 && guard < 4) {
            s.tickAcc -= 1;
            this.tick(s);
            guard++;
        }
        if (guard >= 4) s.tickAcc = 0;

        this.stepVisuals(s, dt);
        this.drawScene(s);
    },

    /* ---------------- логика ---------------- */

    tick(s) {
        // Запоминаем позиции для интерполяции
        for (let i = 0; i < s.snake.length; i++) {
            s.prev[i] = { x: s.snake[i].x, y: s.snake[i].y };
        }
        s.prev.length = s.snake.length;

        const dir = this.chooseDir(s);
        s.dir = dir;

        const head = s.snake[0];
        const nx = head.x + dir.x;
        const ny = head.y + dir.y;

        // Смерть: стена или собственное тело
        const hitWall = nx < 0 || ny < 0 || nx >= s.cols || ny >= s.rows;
        const hitSelf = s.snake.some((p, i) => i < s.snake.length - 1 && p.x === nx && p.y === ny);
        if (hitWall || hitSelf) {
            this.die(s);
            return;
        }

        s.snake.unshift({ x: nx, y: ny });

        if (s.food && nx === s.food.x && ny === s.food.y) {
            s.grow += 1;
            s.score += 10;
            if (s.snake.length > s.best) s.best = s.snake.length;
            this.eatBurst(s, nx, ny);
            s.eatFlash = 1;
            this.placeFood(s);
        }

        if (s.grow > 0) s.grow--;
        else s.snake.pop();

        // Хвост предыдущих позиций должен совпадать по длине
        while (s.prev.length < s.snake.length) {
            const last = s.snake[s.snake.length - 1];
            s.prev.push({ x: last.x, y: last.y });
        }
    },

    die(s) {
        s.score = 0;
        s.eatFlash = 0.7;
        const head = s.snake[0];
        this.eatBurst(s, head.x, head.y, true);
        s.snake = [];
        // Отложенный респавн: сцена «перезаряжается» полсекунды
        s.respawnAt = s.t + 0.55;
    },

    /** Поиск хода: BFS-путь к яблоку, иначе — самый «просторный» безопасный ход. */
    chooseDir(s) {
        const head = s.snake[0];
        const dirs = [
            { x: 1, y: 0 },
            { x: -1, y: 0 },
            { x: 0, y: 1 },
            { x: 0, y: -1 }
        ];

        // Разворот на 180° запрещён правилами змейки
        const allowed = dirs.filter((d) => !(d.x === -s.dir.x && d.y === -s.dir.y));

        // Занятые клетки: всё тело, кроме хвоста (он уползёт)
        const blocked = new Uint8Array(s.cols * s.rows);
        for (let i = 0; i < s.snake.length - 1; i++) {
            const p = s.snake[i];
            blocked[p.y * s.cols + p.x] = 1;
        }

        const food = s.food;
        if (food) {
            const step = this.bfsStep(s, head, food, blocked, allowed);
            if (step) return step;
        }

        // Пути нет: выживаем — идём туда, где больше свободного места
        let best = null;
        let bestRoom = -1;
        const freeCells = new Set();
        for (let i = 0; i < allowed.length; i++) {
            const d = allowed[i];
            const nx = head.x + d.x;
            const ny = head.y + d.y;
            if (nx < 0 || ny < 0 || nx >= s.cols || ny >= s.rows) continue;
            if (blocked[ny * s.cols + nx]) continue;
            const room = this.floodFill(s, nx, ny, blocked, 400);
            // Небольшой бонус за направление к яблоку
            const toward = food
                ? -(Math.abs(nx - food.x) + Math.abs(ny - food.y)) * 0.4
                : 0;
            const score = room + toward + s.random() * 1.5;
            if (score > bestRoom) {
                bestRoom = score;
                best = d;
            }
        }
        if (best) return best;
        return allowed[0] || s.dir;
    },

    /** Первый шаг кратчайшего пути от головы к цели. */
    bfsStep(s, head, goal, blocked, allowed) {
        const W = s.cols;
        const H = s.rows;
        const total = W * H;
        const prev = new Int32Array(total).fill(-1);
        const seen = new Uint8Array(total);
        const start = head.y * W + head.x;
        const target = goal.y * W + goal.x;

        const queue = new Int32Array(total);
        let qHead = 0;
        let qTail = 0;
        queue[qTail++] = start;
        seen[start] = 1;

        while (qHead < qTail) {
            const cur = queue[qHead++];
            if (cur === target) break;
            const cx = cur % W;
            const cy = (cur - cx) / W;
            // Порядок обхода задаём от лучшего направления — путь короче «визуально»
            for (let k = 0; k < 4; k++) {
                const nx = cx + (k === 0 ? 1 : k === 1 ? -1 : 0);
                const ny = cy + (k === 2 ? 1 : k === 3 ? -1 : 0);
                if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
                const ni = ny * W + nx;
                if (seen[ni] || blocked[ni]) continue;
                seen[ni] = 1;
                prev[ni] = cur;
                queue[qTail++] = ni;
            }
        }

        if (!seen[target]) return null;

        // Разматываем путь до второго узла (первый шаг от головы)
        let node = target;
        let guard = 0;
        while (prev[node] !== start && prev[node] !== -1 && guard < total) {
            node = prev[node];
            guard++;
        }
        if (prev[node] !== start) return null;

        const sx = node % W;
        const sy = (node - sx) / W;
        const dx = sx - head.x;
        const dy = sy - head.y;
        for (let i = 0; i < allowed.length; i++) {
            if (allowed[i].x === dx && allowed[i].y === dy) return allowed[i];
        }
        return null;
    },

    /** Сколько клеток достижимо из (sx, sy) — оценка свободного пространства. */
    floodFill(s, sx, sy, blocked, budget) {
        const W = s.cols;
        const H = s.rows;
        const total = W * H;
        const seen = new Uint8Array(total);
        const queue = new Int32Array(total);
        const start = sy * W + sx;
        if (blocked[start]) return 0;
        let qHead = 0;
        let qTail = 0;
        queue[qTail++] = start;
        seen[start] = 1;
        const limit = budget === undefined ? 400 : budget;

        while (qHead < qTail && qTail < limit) {
            const cur = queue[qHead++];
            const cx = cur % W;
            const cy = (cur - cx) / W;
            for (let k = 0; k < 4; k++) {
                const nx = cx + (k === 0 ? 1 : k === 1 ? -1 : 0);
                const ny = cy + (k === 2 ? 1 : k === 3 ? -1 : 0);
                if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
                const ni = ny * W + nx;
                if (seen[ni] || blocked[ni]) continue;
                seen[ni] = 1;
                queue[qTail++] = ni;
            }
        }
        return qTail;
    },

    /** Ставим яблоко в случайную свободную клетку, подальше от змейки. */
    placeFood(s) {
        const bodySet = new Set(s.snake.map((p) => p.x + ',' + p.y));
        const head = s.snake[0] || { x: 0, y: 0 };
        let best = null;
        let bestDist = -1;
        for (let tries = 0; tries < 90; tries++) {
            const x = Math.floor(s.random() * s.cols);
            const y = Math.floor(s.random() * s.rows);
            if (bodySet.has(x + ',' + y)) continue;
            const d = Math.abs(x - head.x) + Math.abs(y - head.y);
            if (d > bestDist) {
                bestDist = d;
                best = { x: x, y: y };
            }
            if (d > (s.cols + s.rows) * 0.35) break;
        }
        if (!best) {
            for (let y = 0; y < s.rows && !best; y++) {
                for (let x = 0; x < s.cols; x++) {
                    if (!bodySet.has(x + ',' + y)) {
                        best = { x: x, y: y };
                        break;
                    }
                }
            }
        }
        s.food = best;
        s.foodPhase = s.random() * SS.TAU;
    },

    eatBurst(s, cx, cy, big) {
        const x = s.gridL + (cx + 0.5) * s.cell;
        const y = s.gridT + (cy + 0.5) * s.cell;
        const n = big ? 26 : 16;
        for (let i = 0; i < n; i++) {
            const a = s.random() * SS.TAU;
            const sp = s.cell * (2 + s.random() * 9);
            s.sparks.push({
                x: x, y: y,
                vx: Math.cos(a) * sp,
                vy: Math.sin(a) * sp,
                life: 0.35 + s.random() * 0.7,
                max: 1.05,
                r: 1 + s.random() * 2.6,
                hue: big ? 350 : 95 + s.random() * 55
            });
        }
    },

    stepVisuals(s, dt) {
        for (let i = s.sparks.length - 1; i >= 0; i--) {
            const p = s.sparks[i];
            p.life -= dt;
            if (p.life <= 0) {
                s.sparks.splice(i, 1);
                continue;
            }
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            p.vx *= 1 - 2.6 * dt;
            p.vy *= 1 - 2.6 * dt;
            p.vy += 90 * dt;
        }
        s.eatFlash = Math.max(0, s.eatFlash - dt * 2.0);

        for (let i = 0; i < s.motes.length; i++) {
            const m = s.motes[i];
            m.y -= m.speed * 6 * dt;
            m.x += Math.sin(s.t * m.speed + m.phase) * m.drift * dt;
            if (m.y < -10) {
                m.y = s.h + 10;
                m.x = s.random() * s.w;
            }
        }

        // Боке дрейфуют очень медленно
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

    drawScene(s) {
        const { ctx, w, h, t } = s;

        // 1. Фон
        const bg = ctx.createLinearGradient(0, 0, w * 0.35, h);
        bg.addColorStop(0, '#061428');
        bg.addColorStop(0.22, '#051a22');
        bg.addColorStop(0.48, '#03150f');
        bg.addColorStop(0.74, '#06120a');
        bg.addColorStop(1, '#020a06');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        const breathe = 0.5 + 0.5 * Math.sin(t * 0.26);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, h * 0.14, w * 0.62, 'rgba(24,120,180,0.55)', 0.11 + breathe * 0.06);
        SS.glow(ctx, w * 0.24, h * 0.58, w * 0.34, 'rgba(30,160,110,0.55)', 0.06 + breathe * 0.04);
        SS.glow(ctx, w * 0.82, h * 0.80, w * 0.40, 'rgba(120,70,160,0.5)', 0.07 + breathe * 0.05);
        SS.glow(ctx, w * 0.86, h * 0.18, w * 0.26, 'rgba(220,150,60,0.45)', 0.05 + breathe * 0.035);
        ctx.restore();

        // Туманность — цветовое поле под всем остальным
        this.drawNebula(s);

        // Нижняя часть кадра уходит в темноту — глубина
        const mask = ctx.createLinearGradient(0, 0, 0, h);
        mask.addColorStop(0, 'rgba(0,0,0,0)');
        mask.addColorStop(0.52, 'rgba(2,10,8,0.45)');
        mask.addColorStop(1, 'rgba(1,5,4,0.88)');
        ctx.fillStyle = mask;
        ctx.fillRect(0, 0, w, h);

        // Боке фона
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.bokeh.length; i++) {
            const b = s.bokeh[i];
            const a = b.a * (0.55 + 0.45 * Math.sin(t * b.speed * 3 + b.phase));
            SS.glow(ctx, b.x, b.y, b.r, SS.hsl(b.hue, 80, 62), a);
        }
        ctx.restore();

        // Светлячки
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.motes.length; i++) {
            const m = s.motes[i];
            const a = m.a * (0.5 + 0.5 * Math.sin(t * 1.6 + m.phase));
            ctx.fillStyle = 'rgba(140,255,200,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(m.x, m.y, m.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        // 2. Поле
        this.drawField(s);

        // 3. Яблоко
        this.drawFood(s);

        // 4. Змейка
        this.drawSnake(s);

        // 5. Искры
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.sparks.length; i++) {
            const p = s.sparks[i];
            const a = Math.max(0, p.life / p.max);
            ctx.fillStyle = SS.hsl(p.hue, 92, 66, a);
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r * (0.4 + a), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        if (s.eatFlash > 0.01) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            SS.glow(ctx, s.food ? s.gridL + (s.food.x + 0.5) * s.cell : w * 0.5,
                s.food ? s.gridT + (s.food.y + 0.5) * s.cell : h * 0.5,
                s.cell * 9, 'rgba(180,255,140,0.6)', s.eatFlash * 0.14);
            ctx.restore();
        }

        this.drawHud(s);

        // Плёночное зерно: мелкий цветной шум поверх — даёт «живую» фактуру
        if (!s.grainPattern) s.grainPattern = ctx.createPattern(s.grain, 'repeat');
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.075;
        ctx.fillStyle = s.grainPattern;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.66);
    },

    drawNebula(s) {
        const { ctx, w, h, t } = s;
        const W = s.nebW;
        const H = s.nebH;

        // Пересчёт поля 6 раз в секунду — цвет медленно течёт
        s.nebTimer += s.dt;
        if (s.nebTimer > 1 / 6) {
            s.nebTimer = 0;
            const d = s.nebImg.data;
            const n = s.nebNoise;
            const tt = t * 0.06;
            for (let y = 0; y < H; y++) {
                const v = y / H;
                for (let x = 0; x < W; x++) {
                    const u = x / W;
                    // Две октавы вдоль диагонали: цвет и концентрация
                    const a = n.fbm(u * 2.6 + tt, v * 2.2 - tt * 0.7, 4, 2.1, 0.55);
                    const b = n.fbm(u * 5.4 - tt * 0.6 + 11, v * 4.6 + tt * 0.4, 3, 2.3, 0.5);
                    const dens = Math.pow(a, 2.0) * (0.5 + b * 1.2);
                    // Родственная гамма: изумруд → бирюза → лазурь → индиго.
                    // Зависимость от v даёт вертикальный сдвиг оттенка — глубина.
                    const hue = 112 + a * 138 + b * 48 + v * 40;
                    const l = 4 + Math.pow(dens, 0.72) * 96;
                    // Насыщенность падает к ярким ядрам: там цвет уходит в белый
                    const sat = 0.94 - Math.pow(dens, 3.0) * 0.55;
                    const k = (y * W + x) * 4;
                    const rgb = hueToRgb(hue, sat, l / 100);
                    d[k] = rgb[0];
                    d[k + 1] = rgb[1];
                    d[k + 2] = rgb[2];
                    d[k + 3] = 255;
                }
            }
            s.nebCtx.putImageData(s.nebImg, 0, 0);
        }

        // Растянутая туманность с маской по вертикали: низ кадра темнее
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.55;
        ctx.drawImage(s.neb, 0, 0, W, H, 0, 0, w, h);
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    drawField(s) {
        const { ctx } = s;

        // Лёгкая подложка поля
        const pad = s.cell * 0.6;
        const bg = ctx.createRadialGradient(
            s.gridL + s.gridW * 0.5, s.gridT + s.gridH * 0.5, 0,
            s.gridL + s.gridW * 0.5, s.gridT + s.gridH * 0.5, Math.max(s.gridW, s.gridH) * 0.75
        );
        bg.addColorStop(0, 'rgba(16,60,45,0.32)');
        bg.addColorStop(1, 'rgba(4,18,14,0.10)');
        ctx.fillStyle = bg;
        ctx.fillRect(s.gridL - pad, s.gridT - pad, s.gridW + pad * 2, s.gridH + pad * 2);

        // Сетка — едва видна
        ctx.save();
        ctx.strokeStyle = 'rgba(90,220,160,0.055)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let c = 1; c < s.cols; c++) {
            const x = Math.round(s.gridL + c * s.cell) + 0.5;
            ctx.moveTo(x, s.gridT);
            ctx.lineTo(x, s.gridT + s.gridH);
        }
        for (let r = 1; r < s.rows; r++) {
            const y = Math.round(s.gridT + r * s.cell) + 0.5;
            ctx.moveTo(s.gridL, y);
            ctx.lineTo(s.gridL + s.gridW, y);
        }
        ctx.stroke();

        // Рамка поля со свечением
        ctx.globalCompositeOperation = 'lighter';
        const pulse = 0.45 + 0.55 * Math.sin(s.t * 0.6);
        ctx.strokeStyle = 'rgba(80,230,165,' + (0.10 + pulse * 0.09).toFixed(3) + ')';
        ctx.lineWidth = 1.6;
        ctx.strokeRect(s.gridL - 0.5, s.gridT - 0.5, s.gridW + 1, s.gridH + 1);
        ctx.restore();
    },

    drawFood(s) {
        const { ctx, t } = s;
        const food = s.food;
        if (!food) return;

        const cx = s.gridL + (food.x + 0.5) * s.cell;
        const cy = s.gridT + (food.y + 0.5) * s.cell;
        const pulse = 0.5 + 0.5 * Math.sin(t * 3.4 + (s.foodPhase || 0));
        const r = s.cell * (0.30 + pulse * 0.07);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, cx, cy, s.cell * 2.4, 'rgba(255,120,120,0.75)', 0.20 + pulse * 0.16);

        const grad = ctx.createRadialGradient(cx - r * 0.35, cy - r * 0.35, 0, cx, cy, r);
        grad.addColorStop(0, '#fff0e8');
        grad.addColorStop(0.35, '#ffb4a8');
        grad.addColorStop(0.75, '#ff5a72');
        grad.addColorStop(1, '#c11f4d');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, SS.TAU);
        ctx.fill();

        // Кольцо-волна вокруг яблока
        ctx.strokeStyle = 'rgba(255,150,165,' + (0.32 * (1 - pulse * 0.6)).toFixed(3) + ')';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(cx, cy, s.cell * (0.34 + pulse * 0.30), 0, SS.TAU);
        ctx.stroke();
        ctx.restore();
    },

    drawSnake(s) {
        const { ctx } = s;
        if (s.snake.length === 0) return;

        const u = SS.clamp(s.tickAcc, 0, 1);
        const n = s.snake.length;

        // Интерполированные позиции центров сегментов
        const pts = [];
        for (let i = 0; i < n; i++) {
            const cur = s.snake[i];
            const pv = s.prev[i] || cur;
            // Позиция «догоняет» предыдущую: голова на u от prev к cur
            const x = SS.lerp(pv.x, cur.x, u);
            const y = SS.lerp(pv.y, cur.y, u);
            pts.push({
                x: s.gridL + (x + 0.5) * s.cell,
                y: s.gridT + (y + 0.5) * s.cell
            });
        }

        // Сглаженный путь: тянем через середины сегментов (квадратичные кривые)
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // Внешнее свечение тела
        ctx.globalCompositeOperation = 'lighter';
        this.tracePath(ctx, pts, 0);
        ctx.strokeStyle = 'rgba(60,220,150,0.16)';
        ctx.lineWidth = s.cell * 1.05;
        ctx.stroke();

        ctx.globalCompositeOperation = 'source-over';

        // Тело: рисуем сегментами, каждый со своим оттенком — плавный градиент
        // по длине от изумрудного к лазурному, плюс яркость у головы
        const segs = pts.length;
        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        // Лента-основа под кругами: перекрывает щели между сегментами
        const hd0 = pts[0];
        const tl0 = pts[pts.length - 1];
        const baseGrad = ctx.createLinearGradient(hd0.x, hd0.y, tl0.x, tl0.y);
        baseGrad.addColorStop(0, 'rgba(96,242,182,0.96)');
        baseGrad.addColorStop(0.5, 'rgba(46,196,168,0.96)');
        baseGrad.addColorStop(1, 'rgba(24,120,158,0.96)');
        this.tracePath(ctx, pts, 0);
        ctx.strokeStyle = baseGrad;
        ctx.lineWidth = s.cell * 0.62;
        ctx.stroke();

        // Проходим от хвоста к голове, чтобы голова легла сверху
        for (let i = segs - 1; i >= 0; i--) {
            const p = pts[i];
            const f = 1 - i / segs;                  // 1 у головы, 0 у хвоста
            const hue = 148 + f * 46;                // изумруд → лазурь
            const light = 34 + f * 32;
            const sat = 70 + f * 20;
            ctx.fillStyle = SS.hsl(hue, sat, light);
            ctx.beginPath();
            ctx.arc(p.x, p.y, s.cell * (0.36 + f * 0.09), 0, SS.TAU);
            ctx.fill();
        }

        // Светлая жила по гребню — объём
        ctx.globalCompositeOperation = 'lighter';
        this.tracePath(ctx, pts, 0);
        ctx.strokeStyle = 'rgba(200,255,235,0.13)';
        ctx.lineWidth = s.cell * 0.20;
        ctx.stroke();
        ctx.restore();

        // Голова: отдельный круг с глазами
        const hd = pts[0];
        const dir = s.dir;
        const hr = s.cell * 0.44;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, hd.x, hd.y, s.cell * 1.9, 'rgba(150,255,200,0.7)', 0.28);
        ctx.restore();

        ctx.save();
        const hg = ctx.createRadialGradient(hd.x - hr * 0.3, hd.y - hr * 0.3, 0, hd.x, hd.y, hr);
        hg.addColorStop(0, '#eafff4');
        hg.addColorStop(0.5, '#6dfabb');
        hg.addColorStop(1, '#20b57c');
        ctx.fillStyle = hg;
        ctx.beginPath();
        ctx.arc(hd.x, hd.y, hr, 0, SS.TAU);
        ctx.fill();

        // Глаза смещены по направлению движения
        const ex = dir.x * hr * 0.28;
        const ey = dir.y * hr * 0.28;
        const px = -dir.y * hr * 0.42;
        const py = dir.x * hr * 0.42;
        ctx.fillStyle = 'rgba(4,26,20,0.9)';
        ctx.beginPath();
        ctx.arc(hd.x + ex + px, hd.y + ey + py, hr * 0.20, 0, SS.TAU);
        ctx.arc(hd.x + ex - px, hd.y + ey - py, hr * 0.20, 0, SS.TAU);
        ctx.fill();

        // Блик
        ctx.fillStyle = 'rgba(255,255,255,0.8)';
        ctx.beginPath();
        ctx.arc(hd.x + ex + px - hr * 0.06, hd.y + ey + py - hr * 0.06, hr * 0.07, 0, SS.TAU);
        ctx.arc(hd.x + ex - px - hr * 0.06, hd.y + ey - py - hr * 0.06, hr * 0.07, 0, SS.TAU);
        ctx.fill();
        ctx.restore();

        // Сегменты-чешуйки: светлые точки по телу для фактуры
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < pts.length; i += 1) {
            const p = pts[i];
            const f = 1 - i / pts.length;
            ctx.fillStyle = 'rgba(220,255,235,' + (0.05 + f * 0.10).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(p.x, p.y, s.cell * 0.16, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /** Общий путь по сегментам: через середины рёбер, квадратичными кривыми. */
    tracePath(ctx, pts, offset) {
        if (pts.length === 0) return;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        if (pts.length === 1) {
            ctx.lineTo(pts[0].x + 0.01, pts[0].y);
            return;
        }
        if (pts.length === 2) {
            ctx.lineTo(pts[1].x, pts[1].y);
            return;
        }
        // Стартуем от головы напрямую, затем середины
        let midX = (pts[0].x + pts[1].x) * 0.5;
        let midY = (pts[0].y + pts[1].y) * 0.5;
        ctx.lineTo(midX, midY);
        for (let i = 1; i < pts.length - 1; i++) {
            const nxtX = (pts[i].x + pts[i + 1].x) * 0.5;
            const nxtY = (pts[i].y + pts[i + 1].y) * 0.5;
            ctx.quadraticCurveTo(pts[i].x, pts[i].y, nxtX, nxtY);
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(last.x, last.y);
    },

    drawHud(s) {
        const { ctx, w } = s;
        ctx.save();
        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';
        ctx.font = '600 ' + Math.round(s.h * 0.026) + 'px ui-monospace, "Courier New", monospace';
        ctx.fillStyle = 'rgba(170,255,215,0.66)';
        ctx.fillText(String(s.score).padStart(5, '0'), Math.round(w * 0.06), Math.round(s.h * 0.026));

        ctx.textAlign = 'right';
        ctx.font = '500 ' + Math.round(s.h * 0.017) + 'px ui-monospace, "Courier New", monospace';
        ctx.fillStyle = 'rgba(140,230,195,0.34)';
        ctx.fillText('LEN ' + s.snake.length + '   BEST ' + s.best, Math.round(w - w * 0.06), Math.round(s.h * 0.032));
        ctx.restore();
    }
});

/** HSL(0..360, 0..1, 0..1) → [r, g, b] 0..255. */
function hueToRgb(hDeg, sat, l) {
    const c = (1 - Math.abs(2 * l - 1)) * sat;
    const hp = (((hDeg % 360) + 360) % 360) / 60;
    const x = c * (1 - Math.abs((hp % 2) - 1));
    let r = 0;
    let g = 0;
    let b = 0;
    if (hp < 1) { r = c; g = x; }
    else if (hp < 2) { r = x; g = c; }
    else if (hp < 3) { g = c; b = x; }
    else if (hp < 4) { g = x; b = c; }
    else if (hp < 5) { r = x; b = c; }
    else { r = c; b = x; }
    const m = l - c / 2;
    return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}
