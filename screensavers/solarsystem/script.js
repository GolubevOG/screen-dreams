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
/* Solar System — Солнце в центре, планеты на наклонённых орбитах.
 *
 * Орбиты — эллипсы с общим наклоном: по вертикали сжаты в 0.42 раза и
 * повёрнуты на 8°. Наклон задаёт «вид сверху под углом», поэтому планета
 * на дальней половине орбиты уходит за Солнце и становится меньше и тусклее.
 * Планеты рисуются после Солнца, но дальние — до короны, поэтому диск
 * светила их перекрывает корректно.
 *
 * Слои (сзади вперёд):
 *   1. глубокий фон с туманностью и звёздами
 *   2. орбитальные эллипсы (тонкие, едва светятся)
 *   3. дальние планеты и их тени на орбите
 *   4. корона Солнца на offscreen-слое с blur
 *   5. диск Солнца с грануляцией и пятнами
 *   6. ближние планеты и спутник
 *   7. виньетка
 */
SS.start({
    title: 'Solar System',

    init(s) {
        s.rng = SS.rng(20260101);

        s.low = document.createElement('canvas');
        s.low.width = Math.max(2, Math.round(s.w / 2));
        s.low.height = Math.max(2, Math.round(s.h / 2));
        s.lowCtx = s.low.getContext('2d');

        s.cx = s.w * 0.5;
        s.cy = s.h * 0.52;
        s.tiltY = 0.50;          // сжатие орбит по вертикали
        s.roll = -0.08;          // наклон всей системы
        s.sunR = Math.min(s.w, s.h) * 0.060;

        // Планеты: радиус орбиты в долях полуоси, размер, период, цвет
        const defs = [
            { a: 0.200, r: 0.012, period: 7.5,  hue: 32,  sat: 42, lit: 68 },
            { a: 0.290, r: 0.018, period: 11.5, hue: 26,  sat: 58, lit: 72 },
            { a: 0.400, r: 0.024, period: 17.0, hue: 205, sat: 68, lit: 62 },
            { a: 0.520, r: 0.016, period: 24.0, hue: 14,  sat: 72, lit: 62 },
            { a: 0.700, r: 0.042, period: 38.0, hue: 30,  sat: 55, lit: 70 },
            { a: 0.880, r: 0.033, period: 56.0, hue: 44,  sat: 40, lit: 76 },
            { a: 1.030, r: 0.024, period: 78.0, hue: 195, sat: 55, lit: 66 }
        ];

        s.planets = [];
        for (let i = 0; i < defs.length; i++) {
            const d = defs[i];
            s.planets.push({
                a: d.a,
                r: d.r,
                period: d.period,
                angle: s.rng() * SS.TAU,
                hue: d.hue,
                sat: d.sat,
                lit: d.lit,
                ringed: i === 4,     // у пятой — кольца
                moon: i === 4,       // и спутник
                moonA: 0.05,
                moonPeriod: 12
            });
        }

        s.stars = [];
        const n = Math.round((s.w * s.h) / 900);
        for (let i = 0; i < n; i++) {
            s.stars.push({
                x: s.rng() * s.w,
                y: s.rng() * s.h,
                r: 0.25 + s.rng() * 1.5,
                phase: s.rng() * SS.TAU,
                sp: 0.25 + s.rng() * 1.4,
                // Оттенок звезды: большинство белые, есть голубые, жёлтые, красные
                tone: s.rng()
            });
        }

        // Пылевая туманность — облака из мягких пятен, генерируются один раз
        s.clouds = [];
        for (let i = 0; i < 64; i++) {
            const ang = s.rng() * SS.TAU;
            const rad = Math.pow(s.rng(), 0.7) * Math.min(s.w, s.h) * 0.7;
            s.clouds.push({
                x: s.cx + Math.cos(ang) * rad,
                y: s.cy + Math.sin(ang) * rad * s.tiltY * 1.5,
                r: Math.min(s.w, s.h) * (0.10 + s.rng() * 0.30),
                hue: 180 + s.rng() * 140,
                a: 0.07 + s.rng() * 0.13,
                drift: 0.10 + s.rng() * 0.25,
                ph: s.rng() * SS.TAU
            });
        }

        s.belt = [];
        for (let i = 0; i < 420; i++) {
            s.belt.push({
                a: 0.50 + s.rng() * 0.06,
                ang: s.rng() * SS.TAU,
                period: 30 + s.rng() * 8,
                sz: 0.4 + s.rng() * 1.1
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        const breathe = 0.5 + 0.5 * Math.sin(t * 0.19);
        const zoom = 1 + 0.035 * Math.sin(t * 0.23);

        ctx.save();
        ctx.translate(s.cx, s.cy);
        ctx.scale(zoom, zoom);
        ctx.translate(-s.cx, -s.cy);

        this.drawSpace(s, breathe);
        this.drawOrbits(s, breathe);
        this.drawBelt(s);
        this.drawPlanets(s, breathe, 'far');
        this.buildSun(s, breathe);
        this.compositeSun(s);
        this.drawCore(s, breathe);
        this.drawPlanets(s, breathe, 'near');

        ctx.restore();
        SS.vignette(ctx, w, h, 0.92);
    },

    drawSpace(s, breathe) {
        const { ctx, w, h } = s;
        const bg = ctx.createRadialGradient(s.cx, s.cy, 0, s.cx, s.cy, Math.hypot(w, h) * 0.72);
        bg.addColorStop(0, '#131022');
        bg.addColorStop(0.30, '#0a0918');
        bg.addColorStop(0.68, '#050510');
        bg.addColorStop(1, '#010104');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        // Туманность: облака медленно плывут, каждый кадр смещение из синуса
        for (let i = 0; i < s.clouds.length; i++) {
            const c = s.clouds[i];
            const dx = Math.sin(s.t * c.drift * 0.10 + c.ph) * c.r * 0.35;
            const dy = Math.cos(s.t * c.drift * 0.08 + c.ph * 1.3) * c.r * 0.28;
            SS.glow(ctx, c.x + dx, c.y + dy, c.r, SS.hsl(c.hue, 62, 46, 0.5), c.a * (0.7 + breathe * 0.6));
        }

        SS.glow(ctx, s.cx, s.cy, Math.min(w, h) * 0.62, 'rgba(72,44,28,0.55)', 0.20 + breathe * 0.07);

        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const tw = 0.4 + 0.6 * Math.sin(s.t * st.sp + st.phase);
            const a = tw * 0.62;
            if (a < 0.03) continue;
            // tone: 0..1 → красноватые, белые, голубые
            const hue = 30 + st.tone * 190;
            const sat = 22 + Math.abs(st.tone - 0.5) * 60;
            ctx.fillStyle = SS.hsl(hue, sat, 74 + st.tone * 18, a);
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
            if (st.r > 1.15) {
                SS.glow(ctx, st.x, st.y, st.r * 5, SS.hsl(hue, sat, 72, 0.5), a * 0.30);
            }
        }
        ctx.restore();
    },

    /** Точка орбиты: угол и полуось в пикселях. */
    orbitPoint(s, aPx, ang) {
        const x = Math.cos(ang) * aPx;
        const y = Math.sin(ang) * aPx * s.tiltY;
        const cr = Math.cos(s.roll);
        const sr = Math.sin(s.roll);
        return { x: s.cx + x * cr - y * sr, y: s.cy + x * sr + y * cr };
    },

    orbitRadii(s) {
        return Math.min(s.w, s.h) * 0.47;
    },

    drawOrbits(s, breathe) {
        const { ctx } = s;
        const base = this.orbitRadii(s);

        ctx.save();
        for (let i = 0; i < s.planets.length; i++) {
            const p = s.planets[i];
            const aPx = base * p.a;
            ctx.beginPath();
            const steps = 96;
            for (let q = 0; q <= steps; q++) {
                const ang = (q / steps) * SS.TAU;
                const pt = this.orbitPoint(s, aPx, ang);
                if (q === 0) ctx.moveTo(pt.x, pt.y);
                else ctx.lineTo(pt.x, pt.y);
            }
            ctx.closePath();
            ctx.strokeStyle = 'rgba(118,142,205,' + (0.045 + (1 - p.a) * 0.05 + breathe * 0.02).toFixed(3) + ')';
            ctx.lineWidth = 1;
            ctx.stroke();
        }
        ctx.restore();
    },

    drawBelt(s) {
        const { ctx } = s;
        const base = this.orbitRadii(s);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.belt.length; i++) {
            const b = s.belt[i];
            const ang = b.ang + s.t * (SS.TAU / b.period);
            const pt = this.orbitPoint(s, base * b.a, ang);
            ctx.fillStyle = 'rgba(196,178,150,0.20)';
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, b.sz, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /** half = 'far' — планеты за Солнцем, 'near' — перед ним. */
    drawPlanets(s, breathe, half) {
        const { ctx, t } = s;
        const base = this.orbitRadii(s);

        for (let i = 0; i < s.planets.length; i++) {
            const p = s.planets[i];
            const ang = p.angle + t * (SS.TAU / p.period);
            const behind = Math.sin(ang) < 0; // верхняя половина эллипса — за Солнцем
            if ((half === 'far') !== behind) continue;

            const aPx = base * p.a;
            const pt = this.orbitPoint(s, aPx, ang);
            const depth = 0.72 + 0.28 * (Math.sin(ang) * 0.5 + 0.5); // дальние меньше
            const pr = Math.max(1.5, Math.min(s.w, s.h) * p.r * depth);
            const bright = behind ? 0.68 : 1;
            const toSun = Math.atan2(s.cy - pt.y, s.cx - pt.x);

            // Освещённый шар
            const lg = ctx.createRadialGradient(
                pt.x + Math.cos(toSun) * pr * 0.42, pt.y + Math.sin(toSun) * pr * 0.42, pr * 0.05,
                pt.x, pt.y, pr * 1.05
            );
            lg.addColorStop(0, SS.hsl(p.hue, p.sat, Math.min(94, p.lit + 18), 1));
            lg.addColorStop(0.52, SS.hsl(p.hue, p.sat, p.lit, 1));
            lg.addColorStop(1, SS.hsl(p.hue + 8, p.sat * 0.9, p.lit * 0.20, 1));

            ctx.beginPath();
            ctx.arc(pt.x, pt.y, pr, 0, SS.TAU);
            ctx.fillStyle = lg;
            ctx.fill();

            // Полосы атмосферы: дуги, срезанные диском. Крупным планетам —
            // больше полос, мелким (pr < 5 px) не рисуем вовсе, на превью это каша.
            if (pr > 5) {
                ctx.save();
                ctx.beginPath();
                ctx.arc(pt.x, pt.y, pr, 0, SS.TAU);
                ctx.clip();
                const bands = p.a > 0.6 ? 7 : 4;
                for (let b = 0; b < bands; b++) {
                    const bp = (b + 0.5) / bands;
                    const by = pt.y - pr + bp * pr * 2;
                    const wob = Math.sin(t * 0.30 + b * 1.7 + i) * pr * 0.05;
                    const dark = b % 2 === 0;
                    ctx.beginPath();
                    ctx.ellipse(pt.x, by + wob, pr * 1.15, pr * (0.055 + 0.02 * (b % 3)), 0, 0, SS.TAU);
                    ctx.fillStyle = dark
                        ? 'rgba(14,8,4,' + (0.16 * bright).toFixed(3) + ')'
                        : SS.hsl(p.hue + 4, p.sat * 0.7, Math.min(96, p.lit + 22), 0.11 * bright);
                    ctx.fill();
                }
                ctx.restore();
            }

            // Терминатор — тень уходит по дуге от света
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, pr * 0.985, toSun + 1.30, toSun + 1.30 + Math.PI * 0.92);
            ctx.strokeStyle = 'rgba(2,3,8,' + (0.34 * (behind ? 0.7 : 1)).toFixed(3) + ')';
            ctx.lineWidth = Math.max(0.8, pr * 0.24);
            ctx.stroke();

            // Атмосферная кайма с освещённой стороны
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, pr * 1.05, toSun - 1.10, toSun + 1.10);
            ctx.strokeStyle = SS.hsl(p.hue + 12, 92, 74, 0.32 * bright);
            ctx.lineWidth = Math.max(0.9, pr * 0.17);
            ctx.stroke();
            ctx.restore();

            // Кольца газового гиганта
            if (p.ringed) {
                ctx.save();
                ctx.translate(pt.x, pt.y);
                ctx.rotate(0.36);
                ctx.scale(1, 0.28);
                ctx.beginPath();
                ctx.arc(0, 0, pr * 2.05, 0, SS.TAU);
                ctx.strokeStyle = SS.hsl(p.hue + 4, 46, 74, 0.44 * bright);
                ctx.lineWidth = Math.max(1.2, pr * 0.42);
                ctx.stroke();
                // Деление в кольцах — тонкая тёмная щель
                ctx.beginPath();
                ctx.arc(0, 0, pr * 1.72, 0, SS.TAU);
                ctx.strokeStyle = 'rgba(4,6,14,' + (0.5 * bright).toFixed(3) + ')';
                ctx.lineWidth = Math.max(0.6, pr * 0.12);
                ctx.stroke();
                ctx.beginPath();
                ctx.arc(0, 0, pr * 1.44, 0, SS.TAU);
                ctx.strokeStyle = SS.hsl(p.hue + 4, 40, 62, 0.24 * bright);
                ctx.lineWidth = Math.max(0.7, pr * 0.16);
                ctx.stroke();
                ctx.restore();
            }

            // Спутник — крошечная точка на орбите вокруг планеты
            if (p.moon) {
                const ma = t * (SS.TAU / p.moonPeriod);
                const md = pr * 2.9;
                const mx = pt.x + Math.cos(ma) * md;
                const my = pt.y + Math.sin(ma) * md * s.tiltY;
                ctx.beginPath();
                ctx.arc(mx, my, Math.max(1, pr * 0.20), 0, SS.TAU);
                ctx.fillStyle = 'rgba(232,228,216,' + (0.85 * bright).toFixed(3) + ')';
                ctx.fill();
            }

            // Слабое свечение вокруг — планета подсвечена Солнцем
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            SS.glow(ctx, pt.x, pt.y, pr * 3.4, SS.hsl(p.hue, 80, 60, 0.5), 0.09 * bright);
            ctx.restore();
        }
    },

    /** Корона и протуберанцы на offscreen-слое. */
    buildSun(s, breathe) {
        const { lowCtx, w } = s;
        const sc = s.low.width / w;
        const R = s.sunR;
        const t = s.t;

        lowCtx.setTransform(1, 0, 0, 1, 0, 0);
        lowCtx.clearRect(0, 0, s.low.width, s.low.height);
        lowCtx.save();
        lowCtx.scale(sc, sc);
        lowCtx.globalCompositeOperation = 'lighter';

        // Радиальное ядро короны
        const g = lowCtx.createRadialGradient(s.cx, s.cy, R * 0.6, s.cx, s.cy, R * 4.2);
        g.addColorStop(0, 'rgba(255,236,196,0.85)');
        g.addColorStop(0.22, 'rgba(255,196,110,0.42)');
        g.addColorStop(0.55, 'rgba(255,138,62,0.16)');
        g.addColorStop(1, 'rgba(255,90,30,0)');
        lowCtx.fillStyle = g;
        lowCtx.beginPath();
        lowCtx.arc(s.cx, s.cy, R * 4.2, 0, SS.TAU);
        lowCtx.fill();

        // Протуберанцы: лучи разной длины, медленно шевелятся
        lowCtx.lineCap = 'round';
        const rays = 90;
        for (let i = 0; i < rays; i++) {
            const u = i / rays;
            const a = u * SS.TAU;
            const flick = 0.55 + 0.45 * Math.sin(t * 0.9 + i * 2.7);
            const len = R * (1.30 + flick * 0.75 + 0.35 * Math.sin(t * 0.4 + i * 0.9));
            const inner = R * 0.98;
            const x1 = s.cx + Math.cos(a) * inner;
            const y1 = s.cy + Math.sin(a) * inner;
            const x2 = s.cx + Math.cos(a) * len;
            const y2 = s.cy + Math.sin(a) * len;
            const grad = lowCtx.createLinearGradient(x1, y1, x2, y2);
            grad.addColorStop(0, 'rgba(255,206,130,' + (0.22 * flick).toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(255,120,50,0)');
            lowCtx.strokeStyle = grad;
            lowCtx.lineWidth = 1.4 + flick * 2.2;
            lowCtx.beginPath();
            lowCtx.moveTo(x1, y1);
            lowCtx.lineTo(x2, y2);
            lowCtx.stroke();
        }

        lowCtx.restore();
    },

    compositeSun(s) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(22 * s.quality) + 'px)';
        ctx.globalAlpha = 0.9;
        ctx.drawImage(s.low, 0, 0, s.low.width, s.low.height, 0, 0, w, h);
        ctx.filter = 'blur(' + Math.round(6 * s.quality) + 'px)';
        ctx.globalAlpha = 0.7;
        ctx.drawImage(s.low, 0, 0, s.low.width, s.low.height, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Диск Солнца: грануляция из концентрических волн и пара пятен. */
    drawCore(s, breathe) {
        const { ctx, t } = s;
        const R = s.sunR;

        ctx.save();
        ctx.beginPath();
        ctx.arc(s.cx, s.cy, R, 0, SS.TAU);
        ctx.clip();

        const core = ctx.createRadialGradient(s.cx, s.cy - R * 0.2, 0, s.cx, s.cy, R);
        core.addColorStop(0, '#fffdf2');
        core.addColorStop(0.42, '#ffe9b0');
        core.addColorStop(0.78, '#ffb85c');
        core.addColorStop(1, '#ff8a34');
        ctx.fillStyle = core;
        ctx.fillRect(s.cx - R, s.cy - R, R * 2, R * 2);

        // Грануляция: кольца, ползущие от центра к краю
        ctx.globalCompositeOperation = 'lighter';
        for (let k = 0; k < 9; k++) {
            const ph = ((t * 0.06 + k / 9) % 1);
            const rr = R * ph;
            const a = 0.06 * (1 - ph) * (0.7 + breathe * 0.6);
            ctx.beginPath();
            ctx.arc(s.cx, s.cy, rr, 0, SS.TAU);
            ctx.strokeStyle = 'rgba(255,255,235,' + a.toFixed(3) + ')';
            ctx.lineWidth = R * 0.10;
            ctx.stroke();
        }

        // Пятна — две тёмные кляксы, медленно дрейфуют
        ctx.globalCompositeOperation = 'source-over';
        for (let k = 0; k < 3; k++) {
            const a = t * 0.06 + k * 2.1;
            const rr = R * (0.26 + 0.22 * k);
            const px = s.cx + Math.cos(a) * R * 0.45;
            const py = s.cy + Math.sin(a * 1.3) * R * 0.40;
            const sz = R * (0.055 + 0.03 * k);
            const spot = ctx.createRadialGradient(px, py, 0, px, py, sz);
            spot.addColorStop(0, 'rgba(140,58,16,0.55)');
            spot.addColorStop(0.6, 'rgba(180,86,26,0.28)');
            spot.addColorStop(1, 'rgba(255,160,70,0)');
            ctx.fillStyle = spot;
            ctx.beginPath();
            ctx.ellipse(px, py, sz, sz * 0.78, a, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        // Лимб — горячая кромка диска
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        ctx.arc(s.cx, s.cy, R * 1.015, 0, SS.TAU);
        ctx.strokeStyle = 'rgba(255,248,220,' + (0.6 + breathe * 0.25).toFixed(3) + ')';
        ctx.lineWidth = Math.max(1.4, R * 0.05);
        ctx.stroke();
        ctx.restore();

        // Центральное свечение поверх всего — слепит
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const pulse = 0.88 + 0.12 * Math.sin(t * 0.45);
        SS.glow(ctx, s.cx, s.cy, R * 2.0, 'rgba(255,226,160,0.55)', 0.30 * pulse * (0.8 + breathe * 0.3));
        ctx.restore();
    }
});
