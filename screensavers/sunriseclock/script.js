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
/* Sunrise Clock — небо, живущее по реальному времени суток.
 *
 * Время дня (0..24 ч) превращается в фазу 0..1. От фазы зависят:
 *   • цвет неба — интерполяция между опорными палитрами
 *     (ночь → предрассветные сумерки → рассвет → день → закат → сумерки)
 *   • положение солнца и луны: солнце ходит по дуге над горизонтом с 6 до 18,
 *     луна — по той же дуге в остальные часы
 *   • плотность звёзд: ночью полная, днём ноль
 *   • цвет и высота облаков, освещённость воды внизу
 *
 * Слои (сзади вперёд):
 *   1. градиент неба, собранный из опорных цветов
 *   2. звёзды (гаснут днём)
 *   3. гало и диск солнца/луны, лучи
 *   4. дальние и ближние облака с подсветкой от светила
 *   5. силуэт холмов и вода с отражением светила
 *   6. мелкие цифры времени в углу, виньетка
 */
SS.start({
    title: 'Sunrise Clock',

    init(s) {
        s.random = SS.rng(606060);
        s.noise = SS.makeNoise(1234567);

        // Опорные точки суток: час → цвета неба сверху вниз и цвет светила
        s.stops = [
            { h: 0.0, sky: ['#04060f', '#070b1a', '#0c1226', '#111a30'], sun: '#9fc4f0', glow: 'rgba(80,120,200,1)' },
            { h: 4.6, sky: ['#050914', '#0a1024', '#141a34', '#232a48'], sun: '#9fc4f0', glow: 'rgba(96,124,190,1)' },
            { h: 6.0, sky: ['#141a3a', '#38306a', '#7a4a6a', '#c0705a'], sun: '#ffd0a0', glow: 'rgba(240,140,90,1)' },
            { h: 7.2, sky: ['#2a3560', '#6a6a92', '#c48898', '#f0b088'], sun: '#fff0d0', glow: 'rgba(255,180,120,1)' },
            { h: 9.5, sky: ['#1d4a74', '#3a72a0', '#6fa0c4', '#a8c8dc'], sun: '#fdfbe8', glow: 'rgba(255,236,190,1)' },
            { h: 13.0, sky: ['#14599a', '#2c7cbe', '#62a4d4', '#9ccce8'], sun: '#ffffff', glow: 'rgba(255,248,215,1)' },
            { h: 17.0, sky: ['#1d5288', '#4178a8', '#8fa8b8', '#d8c0a0'], sun: '#fff6d8', glow: 'rgba(255,214,150,1)' },
            { h: 19.2, sky: ['#2a2a62', '#6a3c66', '#c05a50', '#f09050'], sun: '#ffcc88', glow: 'rgba(255,140,80,1)' },
            { h: 20.6, sky: ['#101430', '#2a2348', '#5a2d48', '#8a4040'], sun: '#ffb070', glow: 'rgba(220,110,80,1)' },
            { h: 22.0, sky: ['#060a18', '#0a1028', '#121a36', '#1a2340'], sun: '#a8c6ee', glow: 'rgba(90,120,190,1)' },
            { h: 24.0, sky: ['#04060f', '#070b1a', '#0c1226', '#111a30'], sun: '#9fc4f0', glow: 'rgba(80,120,200,1)' }
        ];

        // Звёзды
        s.stars = [];
        const count = Math.round((s.w * s.h) / 3400);
        for (let i = 0; i < count; i++) {
            s.stars.push({
                x: s.random() * s.w,
                y: s.random() * s.h * 0.66,
                r: 0.3 + s.random() * 1.5,
                phase: s.random() * SS.TAU,
                speed: 0.4 + s.random() * 1.9,
                warm: s.random() > 0.8
            });
        }

        // Облака: два слоя с разной глубиной
        s.clouds = [];
        for (let i = 0; i < 16; i++) {
            const far = i < 9;
            s.clouds.push({
                x: s.random(),
                y: (far ? 0.12 : 0.20) + s.random() * (far ? 0.24 : 0.30),
                w: (far ? 0.18 : 0.26) + s.random() * (far ? 0.16 : 0.30),
                h: (far ? 0.028 : 0.042) + s.random() * 0.030,
                depth: far ? 0.3 : 1,
                speed: (far ? 0.0016 : 0.0042) * (0.6 + s.random() * 0.9),
                phase: s.random() * SS.TAU,
                puffs: 4 + Math.floor(s.random() * 4)
            });
        }

        // Линия горизонта и профиль холмов
        s.horizon = s.h * 0.68;
        const step = 6;
        const far = [];
        const near = [];
        for (let x = 0; x <= s.w + step; x += step) {
            const n1 = s.noise.fbm(x * 0.00090, 5.1, 4, 2.1, 0.55);
            const n2 = s.noise.fbm(x * 0.0028, 17.7, 3, 2.3, 0.5);
            far.push({ x: x, y: s.horizon + s.h * 0.012 - (n1 * 0.72 + n2 * 0.28) * s.h * 0.10 });
            const m1 = s.noise.fbm(x * 0.0017, 31.3, 4, 2.2, 0.52);
            const m2 = s.noise.fbm(x * 0.0062, 3.9, 3, 2.4, 0.46);
            near.push({ x: x, y: s.horizon + s.h * 0.040 - (m1 * 0.72 + m2 * 0.28) * s.h * 0.075 });
        }
        s.farHill = far;
        s.nearHill = near;

        // Рябь на воде
        s.ripples = [];
        for (let i = 0; i < 80; i++) {
            s.ripples.push({
                x: s.random() * s.w,
                y: s.horizon + 6 + s.random() * (s.h - s.horizon),
                len: 14 + s.random() * 110,
                phase: s.random() * SS.TAU,
                speed: 0.3 + s.random() * 0.9
            });
        }

        // Дымка неба: многоцветная туманность + мелкое зерно.
        // Она даёт градиенту цветовое богатство и снимает бандинг.
        this.buildAtmosphere(s);
    },

    /* ------------------------------------------------------------------ */
    /* Атмосферная текстура                                                */
    /* ------------------------------------------------------------------ */

    buildAtmosphere(s) {
        const tw = 340;
        const th = 200;
        s.atmol = document.createElement('canvas');
        s.atmol.width = tw;
        s.atmol.height = th;
        const ac = s.atmol.getContext('2d');
        const img = ac.createImageData(tw, th);
        // Узлы оттенков: небо тянет к синему/фиолетовому/тёплому
        const nodes = [
            { x: 0.18, y: 0.18, hue: 218, r: 0.60, p: 1.0 },
            { x: 0.78, y: 0.12, hue: 254, r: 0.52, p: 0.85 },
            { x: 0.50, y: 0.92, hue: 34, r: 0.62, p: 0.95 },
            { x: 0.06, y: 0.72, hue: 190, r: 0.46, p: 0.70 }
        ];
        for (let y = 0; y < th; y++) {
            for (let x = 0; x < tw; x++) {
                const u = x / tw;
                const v = y / th;
                const n = s.noise.fbm(u * 4.6, v * 4.0, 4, 2.2, 0.56);
                const m = s.noise(u * 32, v * 30);
                let sr = 0;
                let sg = 0;
                let sb = 0;
                let wsum = 0;
                for (let k = 0; k < nodes.length; k++) {
                    const nd = nodes[k];
                    const dx = u - nd.x;
                    const dy = v - nd.y;
                    const d2 = (dx * dx + dy * dy) / (nd.r * nd.r);
                    const wt = Math.exp(-d2 * 2.2) * nd.p;
                    const hue = (nd.hue * Math.PI) / 180;
                    sr += Math.cos(hue) * wt;
                    sg += Math.cos(hue - 2.094) * wt;
                    sb += Math.cos(hue - 4.188) * wt;
                    wsum += wt;
                }
                if (wsum < 1e-4) wsum = 1;
                const cr = 0.5 + 0.5 * (sr / wsum);
                const cg = 0.5 + 0.5 * (sg / wsum);
                const cb = 0.5 + 0.5 * (sb / wsum);
                const lum = Math.pow(n, 1.5) * 84 + m * 26 + 2;
                const i = (y * tw + x) * 4;
                img.data[i] = Math.min(255, lum * cr * 1.06);
                img.data[i + 1] = Math.min(255, lum * cg * 1.02);
                img.data[i + 2] = Math.min(255, lum * cb * 1.02);
                img.data[i + 3] = 255;
            }
        }
        ac.putImageData(img, 0, 0);

        // Дизеринг
        const dw = Math.max(64, Math.round(s.w / 2));
        const dh = Math.max(36, Math.round(s.h / 2));
        s.dither = document.createElement('canvas');
        s.dither.width = dw;
        s.dither.height = dh;
        const dc = s.dither.getContext('2d');
        const di = dc.createImageData(dw, dh);
        for (let i = 0; i < di.data.length; i += 4) {
            di.data[i] = Math.floor(s.random() * 256);
            di.data[i + 1] = Math.floor(s.random() * 256);
            di.data[i + 2] = Math.floor(s.random() * 256);
            di.data[i + 3] = 255;
        }
        dc.putImageData(di, 0, 0);
    },

    /* ------------------------------------------------------------------ */
    /* Время дня                                                           */
    /* ------------------------------------------------------------------ */

    /** Доля суток и интерполяция опорных цветов в текущий момент. */
    timeOfDay(s, now) {
        const hNow = now.getHours() + now.getMinutes() / 60 + now.getSeconds() / 3600;
        const stops = s.stops;
        let a = stops[0];
        let b = stops[stops.length - 1];
        for (let i = 0; i < stops.length - 1; i++) {
            if (hNow >= stops[i].h && hNow <= stops[i + 1].h) {
                a = stops[i];
                b = stops[i + 1];
                break;
            }
        }
        const span = Math.max(0.001, b.h - a.h);
        const t = SS.clamp((hNow - a.h) / span, 0, 1);
        const e = SS.smoothstep(t);

        const sky = [];
        for (let i = 0; i < 4; i++) sky.push(mixHex(a.sky[i], b.sky[i], e));

        const skyMid = hexToRgb(sky[2]);

        return {
            hours: hNow,
            sky: sky,
            sun: mixHex(a.sun, b.sun, e),
            glow: mixGlow(a.glow, b.glow, e),
            // 0 — глубокая ночь, 1 — полдень: управляет звёздами и яркостью
            daylight: SS.clamp((skyMid[0] * 0.30 + skyMid[1] * 0.59 + skyMid[2] * 0.11) / 190, 0, 1),
            // 0 — ночь, 1 — день (по высоте солнца)
            sunUp: SS.clamp((hNow - 6) / 12, 0, 1),
            isDay: hNow >= 6 && hNow <= 18
        };
    },

    /* ------------------------------------------------------------------ */
    /* Кадр                                                                */
    /* ------------------------------------------------------------------ */

    frame(s) {
        const { ctx, w, h, t } = s;
        const now = new Date();
        const tod = this.timeOfDay(s, now);
        const breath = 0.5 + 0.5 * Math.sin(t * 0.21);

        // Камера «дышит»: лёгкий подъём-опускание горизонта
        const camY = Math.sin(t * 0.09) * h * 0.006;

        this.drawSky(s, tod, breath, camY);
        this.drawStars(s, tod, breath, camY);
        this.drawSunMoon(s, tod, breath, camY);
        this.drawClouds(s, tod, breath, camY);
        this.drawHills(s, tod, camY);
        this.drawWater(s, tod, breath);
        this.drawClock(s, tod, breath);

        SS.vignette(ctx, w, h, 0.60);
    },

    drawSky(s, tod, breath, camY) {
        const { ctx, w, h } = s;
        const horizon = s.horizon + camY;

        const grad = ctx.createLinearGradient(0, -h * 0.05, 0, horizon);
        grad.addColorStop(0, tod.sky[0]);
        grad.addColorStop(0.34, tod.sky[1]);
        grad.addColorStop(0.68, tod.sky[2]);
        grad.addColorStop(1.0, tod.sky[3]);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, horizon + 2);

        // Тёплое свечение у горизонта со стороны светила
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const sunX = this.sunX(s, tod);
        const glowA = 0.10 + 0.10 * (1 - tod.sunUp) + 0.04 * breath;
        SS.glow(ctx, sunX, horizon - h * 0.03, w * 0.55, tod.glow, glowA);
        ctx.restore();

        // Многоцветная дымка: медленно перетекает, обогащает градиент
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const driftX = Math.sin(s.t * 0.016) * w * 0.06;
        const driftY = Math.cos(s.t * 0.012) * h * 0.03;
        // Ночью дымка тусклее, днём почти не видна — небо не должно мутнеть
        ctx.globalAlpha = (0.52 + 0.22 * (1 - tod.daylight)) * (0.75 + 0.25 * breath);
        ctx.drawImage(s.atmol, driftX - w * 0.03, driftY - h * 0.05, w * 1.06, horizon * 1.12);

        // Мелкий дизеринг: обогащает цвет и убирает полосы на градиенте
        ctx.globalAlpha = 0.055;
        ctx.drawImage(s.dither, 0, 0, w, h);
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** X-координата светила: дуга слева направо за световой день. */
    sunX(s, tod) {
        const hNow = tod.hours;
        // Днём солнце идёт 6→18, ночью луна — 18→6
        if (tod.isDay) {
            return s.w * (0.06 + 0.88 * ((hNow - 6) / 12));
        }
        const nightProgress = hNow > 18 ? (hNow - 18) / 12 : (hNow + 6) / 12;
        return s.w * (0.10 + 0.80 * nightProgress);
    },

    /** Y-координата: полукруг над горизонтом, максимум в полдень/полночь. */
    sunY(s, tod, camY) {
        const horizon = s.horizon + camY;
        const hNow = tod.hours;
        let u;
        if (tod.isDay) u = (hNow - 6) / 12;
        else u = hNow > 18 ? (hNow - 18) / 12 : (hNow + 6) / 12;
        // sin-дуга: u=0 и u=1 у горизонта, u=0.5 в зените
        const arc = Math.sin(SS.clamp(u, 0, 1) * Math.PI);
        return horizon - arc * s.h * 0.50;
    },

    drawStars(s, tod, breath, camY) {
        const { ctx, w, t } = s;
        const vis = SS.clamp(1 - tod.daylight * 2.6, 0, 1);
        if (vis < 0.01) return;

        const horizon = s.horizon + camY;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            if (st.y > horizon - 10) continue;
            const tw = 0.5 + 0.5 * Math.sin(t * st.speed + st.phase);
            const fade = SS.clamp((horizon - st.y) / (s.h * 0.25), 0, 1);
            const a = tw * vis * fade * 0.95;
            if (a < 0.02) continue;
            ctx.fillStyle = st.warm
                ? 'rgba(255,234,206,' + a.toFixed(3) + ')'
                : 'rgba(208,228,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
            if (st.r > 1.25) SS.glow(ctx, st.x, st.y, st.r * 6, 'rgba(180,210,255,1)', a * 0.35);
        }
        ctx.restore();
    },

    drawSunMoon(s, tod, breath, camY) {
        const { ctx, w, h } = s;
        const x = this.sunX(s, tod);
        const y = this.sunY(s, tod, camY);
        const R = Math.min(w, h) * (tod.isDay ? 0.052 : 0.036);

        // На рассвете/закате солнце касается горизонта — приглушаем гало
        const edgeLight = SS.clamp(Math.abs(tod.sunUp - 0.5) * 2, 0, 1);
        const haloK = 0.55 + 0.45 * (1 - edgeLight);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        SS.glow(ctx, x, y, R * 9, tod.glow, (0.13 + 0.05 * breath) * haloK);
        SS.glow(ctx, x, y, R * 4, tod.glow, (0.20 + 0.06 * breath) * haloK);
        ctx.restore();

        if (tod.isDay) {
            // Солнце: плотный диск с ярким ядром
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.beginPath();
            ctx.arc(x, y, R, 0, SS.TAU);
            ctx.fillStyle = tod.sun;
            ctx.fill();
            SS.glow(ctx, x, y, R * 1.7, tod.sun, 0.50);
            ctx.restore();
        } else {
            // Луна: полный диск с притенённым краем и слабыми кратерами.
            // Серп здесь не годится: гало за диском просвечивает в вырез
            // и на превью читается как «два круга».
            ctx.save();
            const mg = ctx.createRadialGradient(
                x - R * 0.30, y - R * 0.34, R * 0.10,
                x, y, R * 1.05
            );
            mg.addColorStop(0, '#ffffff');
            mg.addColorStop(0.55, tod.sun);
            mg.addColorStop(1, 'rgba(170,188,224,1)');
            ctx.beginPath();
            ctx.arc(x, y, R, 0, SS.TAU);
            ctx.fillStyle = mg;
            ctx.fill();

            // Кратеры — приглушённые пятна внутри диска
            ctx.beginPath();
            ctx.arc(x, y, R, 0, SS.TAU);
            ctx.clip();
            const craters = [[0.34, -0.16, 0.22], [0.10, 0.34, 0.15], [0.48, 0.30, 0.12], [-0.30, 0.10, 0.10]];
            for (let i = 0; i < craters.length; i++) {
                const cr = craters[i];
                ctx.beginPath();
                ctx.arc(x + R * cr[0], y + R * cr[1], R * cr[2], 0, SS.TAU);
                ctx.fillStyle = 'rgba(150,168,204,0.30)';
                ctx.fill();
            }
            ctx.restore();

            // Пепельный ореол вокруг диска
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            SS.glow(ctx, x, y, R * 2.4, 'rgba(150,178,230,1)', 0.10);
            ctx.restore();
        }
    },

    drawClouds(s, tod, breath, camY) {
        const { ctx, w, h, t } = s;
        const horizon = s.horizon + camY;

        // Цвет облаков зависит от времени: днём белые, ночью тёмно-синие
        // с еле заметной подсветкой, на рассвете/закате — тёплые.
        const day = tod.daylight;
        const warm = 1 - Math.abs(tod.sunUp - 0.5) * 2;   // пик на горизонте
        const sunX = this.sunX(s, tod);

        for (let i = 0; i < s.clouds.length; i++) {
            const c = s.clouds[i];
            const drift = (c.x + t * c.speed * c.depth) % 1.15;
            const cx = (drift - 0.06) * w;
            const cy = c.y * horizon + Math.sin(t * 0.10 + c.phase) * h * 0.006;
            const cw = c.w * w;
            const ch = c.h * h;

            // Близость к светилу — облако подсвечено с его стороны
            const near = SS.clamp(1 - Math.abs(cx - sunX) / (w * 0.60), 0, 1);

            // Тёмная основа — из цвета неба
            const litR = Math.round(SS.lerp(150, 255, day) + warm * 26);
            const litG = Math.round(SS.lerp(168, 242, day) + warm * 14);
            const litB = Math.round(SS.lerp(205, 234, day) - warm * 26);
            const bodyA = (0.075 + 0.215 * day) * c.depth;

            ctx.save();

            // Тело облака: мягкие перекрывающиеся эллипсы без жёстких кромок
            for (let k = 0; k < c.puffs; k++) {
                const pk = c.puffs > 1 ? k / (c.puffs - 1) : 0.5;
                const px = cx + (pk - 0.5) * cw;
                const py = cy + Math.sin(pk * Math.PI * 2.1 + c.phase) * ch * 0.30;
                const pr = cw * (0.16 + 0.16 * Math.sin(pk * Math.PI + 0.2));
                const r = Math.max(3, pr);
                const g = ctx.createRadialGradient(px, py - r * 0.20, 0, px, py, r);
                // Ядро светлее, к краю уходит в прозрачность — облако мягкое
                const coreA = bodyA * (0.75 + 0.45 * near);
                g.addColorStop(0, 'rgba(' + litR + ',' + litG + ',' + litB + ',' + coreA.toFixed(3) + ')');
                g.addColorStop(0.35, 'rgba(' + litR + ',' + litG + ',' + litB + ',' + (coreA * 0.62).toFixed(3) + ')');
                g.addColorStop(0.72, 'rgba(' + litR + ',' + litG + ',' + litB + ',' + (coreA * 0.20).toFixed(3) + ')');
                g.addColorStop(1, 'rgba(' + litR + ',' + litG + ',' + litB + ',0)');
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.ellipse(px, py, r, r * 0.56, 0, 0, SS.TAU);
                ctx.fill();
            }
            ctx.restore();
        }
    },

    drawHills(s, tod, camY) {
        const { ctx, h } = s;
        const horizon = s.horizon + camY;
        // Силуэты темнее днём, почти чёрные ночью
        const dark = 1 - tod.daylight * 0.35;

        this.fillHill(s, s.farHill, horizon + h * 0.01, mixHex('#0e1420', '#243044', tod.daylight), 0.55, dark);
        this.fillHill(s, s.nearHill, horizon + h * 0.03, mixHex('#070a10', '#131a24', tod.daylight), 1, dark);
    },

    fillHill(s, hill, bottomY, color, alpha, dark) {
        const { ctx, w } = s;
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.beginPath();
        ctx.moveTo(0, bottomY + s.h);
        for (let i = 0; i < hill.length; i++) ctx.lineTo(hill[i].x, hill[i].y);
        ctx.lineTo(w, bottomY + s.h);
        ctx.closePath();

        const grad = ctx.createLinearGradient(0, bottomY - s.h * 0.10, 0, bottomY + s.h * 0.10);
        grad.addColorStop(0, color);
        grad.addColorStop(1, shadeHex(color, 0.45 * dark));
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.restore();
    },

    drawWater(s, tod, breath) {
        const { ctx, w, h, t } = s;
        const horizon = s.horizon;

        const water = ctx.createLinearGradient(0, horizon, 0, h);
        // Вода отражает небо: у горизонта почти цвет неба, к зрителю темнеет.
        water.addColorStop(0, mixHex(shadeHex(tod.sky[3], 0.78), shadeHex(tod.sky[2], 0.60), 0.45));
        water.addColorStop(0.28, mixHex(shadeHex(tod.sky[2], 0.52), '#0a1220', 0.45));
        water.addColorStop(0.68, mixHex(shadeHex(tod.sky[1], 0.30), '#060a12', 0.55));
        water.addColorStop(1, '#050a14');
        ctx.fillStyle = water;
        ctx.fillRect(0, horizon, w, h - horizon);

        // Отражение светящейся полосы неба — второй по яркости слой после неба
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const refl = ctx.createLinearGradient(0, horizon, 0, h);
        refl.addColorStop(0, 'rgba(150,190,235,' + (0.10 + 0.06 * (1 - tod.daylight)).toFixed(3) + ')');
        refl.addColorStop(0.35, 'rgba(110,150,200,' + (0.05 + 0.03 * (1 - tod.daylight)).toFixed(3) + ')');
        refl.addColorStop(1, 'rgba(80,110,170,0)');
        ctx.fillStyle = refl;
        ctx.fillRect(0, horizon, w, h - horizon);
        ctx.restore();

        // Солнечная дорожка на воде
        const sunX = this.sunX(s, tod);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 26; i++) {
            const p = i / 26;
            const y = horizon + Math.pow(p, 1.5) * (h - horizon);
            const spread = w * (0.012 + p * 0.075);
            const a = (0.16 + 0.10 * Math.sin(t * 1.05 + i * 0.8)) * (1 - p) * (0.35 + 0.65 * (1 - tod.sunUp * 0.4));
            const g = ctx.createLinearGradient(sunX - spread, y, sunX + spread, y);
            g.addColorStop(0, 'rgba(255,226,170,0)');
            g.addColorStop(0.5, 'rgba(255,232,180,' + a.toFixed(3) + ')');
            g.addColorStop(1, 'rgba(255,226,170,0)');
            ctx.fillStyle = g;
            ctx.fillRect(sunX - spread, y, spread * 2, 1.4 + p * 2.0);
        }

        // Рябь
        for (let i = 0; i < s.ripples.length; i++) {
            const rp = s.ripples[i];
            const a = 0.03 + 0.05 * (0.5 + 0.5 * Math.sin(t * rp.speed + rp.phase));
            ctx.strokeStyle = 'rgba(190,216,240,' + a.toFixed(3) + ')';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(rp.x, rp.y);
            ctx.lineTo(rp.x + rp.len, rp.y + Math.sin(t * 0.55 + rp.phase) * 1.6);
            ctx.stroke();
        }

        // Кромка воды
        const edge = ctx.createLinearGradient(0, horizon - 2, 0, horizon + 3);
        edge.addColorStop(0, 'rgba(255,240,214,0)');
        edge.addColorStop(0.5, 'rgba(255,244,222,' + (0.20 + 0.10 * breath).toFixed(3) + ')');
        edge.addColorStop(1, 'rgba(255,240,214,0)');
        ctx.fillStyle = edge;
        ctx.fillRect(0, horizon - 2, w, 5);
        ctx.restore();

        // Вода тоже получает дизеринг — иначе на градиенте видны полосы
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.16;
        ctx.drawImage(s.dither, 0, horizon, w, h - horizon, 0, horizon, w, h - horizon);
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Мелкие цифры времени и дата в углу. */
    drawClock(s, tod, breath) {
        const { ctx, w, h } = s;
        const now = new Date();
        const pad = (n) => (n < 10 ? '0' : '') + n;
        const time = pad(now.getHours()) + ':' + pad(now.getMinutes());

        const fs = Math.min(w, h) * 0.030;
        ctx.font = '300 ' + fs.toFixed(1) + 'px ui-monospace, Menlo, Consolas, monospace';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = 'rgba(255,252,245,' + (0.30 + 0.12 * breath).toFixed(3) + ')';
        ctx.fillText(time, w - fs * 1.4, h - fs * 1.5);

        const df = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', weekday: 'short' });
        let dateText = df.format(now);
        dateText = dateText.charAt(0).toUpperCase() + dateText.slice(1);
        ctx.font = '300 ' + (fs * 0.52).toFixed(1) + 'px ui-monospace, Menlo, Consolas, monospace';
        ctx.fillStyle = 'rgba(255,252,245,' + (0.18 + 0.08 * breath).toFixed(3) + ')';
        ctx.fillText(dateText, w - fs * 1.4, h - fs * 0.75);
    }
});

/* ---------------------------------------------------------------------- */
/* Цветовые утилиты                                                        */
/* ---------------------------------------------------------------------- */

/** '#rrggbb' → [r, g, b]. */
function hexToRgb(hex) {
    const v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/** [r, g, b] → '#rrggbb'. */
function rgbToHex(c) {
    const h = (n) => {
        const v = Math.round(SS.clamp(n, 0, 255));
        return (v < 16 ? '0' : '') + v.toString(16);
    };
    return '#' + h(c[0]) + h(c[1]) + h(c[2]);
}

/** Линейная интерполяция двух hex-цветов. */
function mixHex(a, b, t) {
    const ca = hexToRgb(a);
    const cb = hexToRgb(b);
    return rgbToHex([
        SS.lerp(ca[0], cb[0], t),
        SS.lerp(ca[1], cb[1], t),
        SS.lerp(ca[2], cb[2], t)
    ]);
}

/** Затемнение/осветление hex-цвета множителем. */
function shadeHex(hex, k) {
    const c = hexToRgb(hex);
    return rgbToHex([c[0] * k, c[1] * k, c[2] * k]);
}

/** Интерполяция двух rgba-строк через их числовые каналы. */
function mixGlow(a, b, t) {
    const pa = a.match(/[\d.]+/g).map(Number);
    const pb = b.match(/[\d.]+/g).map(Number);
    const r = Math.round(SS.lerp(pa[0], pb[0], t));
    const g = Math.round(SS.lerp(pa[1], pb[1], t));
    const bl = Math.round(SS.lerp(pa[2], pb[2], t));
    const al = SS.lerp(pa[3], pb[3], t);
    return 'rgba(' + r + ',' + g + ',' + bl + ',' + al + ')';
}

