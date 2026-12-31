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
/* Tetris — тетрис, который складывает себя сам.
 *
 * Слои (сзади вперёд):
 *   1. фон: тёмно-синий градиент с объёмным свечением
 *   2. стакан: колодец с подсвеченными стенками и сеткой
 *   3. сложенные блоки: объёмные плашки с бликом и гранью
 *   4. призрачная тень фигуры в месте падения
 *   5. падающая фигура с ореолом
 *   6. вспышка и разлёт искр при сборе линии
 *   7. счёт, следующий блок, виньетка
 *
 * ИИ: для каждой фигуры перебираем все повороты и все колонки,
 * каждую позицию оцениваем эвристикой (дырки, суммарная высота,
 * неровность поверхности, число собранных линий) — берём лучшую.
 * Ход проигрывается анимацией: фигура сначала едет по горизонтали,
 * потом падает, как у настоящего игрока.
 */
SS.start({
    title: 'Tetris',

    init(s) {
        s.random = SS.rng(44921);

        // Размер клетки: колодец 10×16, вписанный в экран по высоте
        const maxWellH = s.h * 0.80;
        s.cell = Math.max(8, Math.floor(maxWellH / 16));
        s.cols = 10;
        s.rows = 16;
        s.wellW = s.cell * s.cols;
        s.wellH = s.cell * s.rows;
        s.wellL = Math.round((s.w - s.wellW) * 0.5);
        s.wellT = Math.round((s.h - s.wellH) * 0.5) + s.h * 0.012;

        // Поле: 0 — пусто, иначе индекс цвета
        s.grid = new Uint8Array(s.cols * s.rows);

        // Счёт и статистика
        s.score = 0;
        s.lines = 0;
        s.level = 1;
        s.clears = [];    // анимации собранных линий
        s.flash = 0;
        s.shake = 0;

        // Текущая фигура
        s.piece = null;
        s.ghostY = 0;
        s.fallTimer = 0;
        s.moveTimer = 0;
        s.lockDelay = 0;

        s.nextType = this.randomType(s);
        this.spawn(s, true);

        // Пыль в объёме
        s.dust = [];
        for (let i = 0; i < 70; i++) {
            s.dust.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.5 + s.random() * 1.5,
                vy: -6 - s.random() * 16,
                phase: s.random() * SS.TAU,
                a: 0.06 + s.random() * 0.14
            });
        }

        // Прогрев: ИИ набивает стакан, чтобы к первому кадру там была жизнь
        this.prewarm(s);

        // Туманность в фоне: цветовое поле низкого разрешения
        s.nebW = 160;
        s.nebH = Math.max(8, Math.round((160 * s.h) / s.w));
        s.neb = document.createElement('canvas');
        s.neb.width = s.nebW;
        s.neb.height = s.nebH;
        s.nebCtx = s.neb.getContext('2d');
        s.nebImg = s.nebCtx.createImageData(s.nebW, s.nebH);
        s.nebNoise = SS.makeNoise(7788);
        s.nebTimer = 0;
        this.buildNebula(s, 0);
    },

    /** Пересчёт цветового поля фона (делается редко). */
    buildNebula(s, time) {
        const W = s.nebW;
        const H = s.nebH;
        const d = s.nebImg.data;
        const n = s.nebNoise;
        for (let y = 0; y < H; y++) {
            const v = y / H;
            for (let x = 0; x < W; x++) {
                const u = x / W;
                const a = n.fbm(u * 2.4 + time, v * 2.0 - time * 0.6, 4, 2.1, 0.55);
                const b = n.fbm(u * 5.0 - time * 0.5 + 9, v * 4.4 + time * 0.4, 3, 2.3, 0.5);
                const dens = Math.pow(a, 2.0) * (0.5 + b * 1.2);
                // Холодная гамма: индиго → синий → бирюза (без ухода в магента)
                const hue = 190 + a * 62 + b * 24 + v * 14;
                const l = 3 + Math.pow(dens, 0.85) * 62;
                const sat = 0.86 - Math.pow(dens, 3.0) * 0.45;
                const k = (y * W + x) * 4;
                const rgb = hueToRgb(hue, sat, l / 100);
                d[k] = rgb[0];
                d[k + 1] = rgb[1];
                d[k + 2] = rgb[2];
                d[k + 3] = 255;
            }
        }
        s.nebCtx.putImageData(s.nebImg, 0, 0);
    },

    /* ------------- фигуры ------------- */

    shapes: {
        I: [[0, 0, 0, 0], [1, 1, 1, 1], [0, 0, 0, 0], [0, 0, 0, 0]],
        J: [[1, 0, 0], [1, 1, 1], [0, 0, 0]],
        L: [[0, 0, 1], [1, 1, 1], [0, 0, 0]],
        O: [[1, 1], [1, 1]],
        S: [[0, 1, 1], [1, 1, 0], [0, 0, 0]],
        T: [[0, 1, 0], [1, 1, 1], [0, 0, 0]],
        Z: [[1, 1, 0], [0, 1, 1], [0, 0, 0]]
    },

    /** Цвета фигур — три родственных тона: бирюза → лазурь → индиго. */
    colors: {
        I: [186, 90, 64],
        J: [206, 90, 60],
        L: [226, 88, 64],
        O: [196, 92, 58],
        S: [216, 90, 68],
        T: [238, 84, 62],
        Z: [206, 88, 52]
    },

    randomType(s) {
        const types = ['I', 'J', 'L', 'O', 'S', 'T', 'Z'];
        // Лёгкий перекос в пользу I и L: они дают красивые ровные линии
        const r = s.random();
        if (r < 0.20) return 'I';
        if (r < 0.34) return 'L';
        return types[Math.floor(s.random() * types.length)];
    },

    /** Поворот матрицы по часовой. */
    rotate(matrix) {
        const n = matrix.length;
        const out = [];
        for (let y = 0; y < n; y++) {
            out.push([]);
            for (let x = 0; x < n; x++) out[y].push(matrix[n - 1 - x][y]);
        }
        return out;
    },

    /** Все уникальные повороты фигуры. */
    rotations(type) {
        const base = this.shapes[type];
        const list = [base];
        let cur = base;
        for (let i = 0; i < 3; i++) {
            cur = this.rotate(cur);
            // Отсекаем повторы (у O и I их мало)
            const same = list.some((m) => this.sameShape(m, cur));
            if (!same) list.push(cur);
        }
        return list;
    },

    sameShape(a, b) {
        if (a.length !== b.length) return false;
        for (let y = 0; y < a.length; y++) {
            for (let x = 0; x < a.length; x++) {
                if (a[y][x] !== b[y][x]) return false;
            }
        }
        return true;
    },

    spawn(s, first) {
        const type = s.nextType;
        s.nextType = this.randomType(s);
        const rots = this.rotations(type);
        const matrix = rots[0];
        const colorIdx = Object.keys(this.colors).indexOf(type) + 1;

        const piece = {
            type: type,
            matrix: matrix,
            x: Math.floor((s.cols - matrix.length) * 0.5),
            y: 0,
            color: this.colors[type],
            colorIdx: colorIdx,
            targetX: 0,
            targetRot: 0,
            planned: false
        };

        // Планируем лучший ход сразу — на первом кадре тень уже на месте
        this.planMove(s, piece);
        s.piece = piece;
        s.fallTimer = 0;
        s.moveTimer = 0;
        s.lockDelay = 0;
        s.ghostY = this.dropY(s, piece.matrix, piece.x);
        if (!first) s.spawnFlash = 0.5;
    },

    /* ------------- ИИ ------------- */

    /** Перебор: все повороты × все колонки, оценка эвристикой. */
    planMove(s, piece) {
        const rots = this.rotations(piece.type);
        let best = null;
        let bestScore = -Infinity;

        for (let r = 0; r < rots.length; r++) {
            const m = rots[r];
            const width = m[0].length;
            for (let x = -1; x <= s.cols - width + 1; x++) {
                if (!this.fits(s, m, x, 0)) continue;
                const landing = this.simulate(s, m, x);
                if (!landing) continue;
                const score = this.evaluate(s, landing.grid, landing.lines);
                // Меньше поворотов — проще и быстрее выглядит
                const total = score - r * 0.6 + s.random() * 0.9;
                if (total > bestScore) {
                    bestScore = total;
                    best = { x: x, rot: r, y: landing.y };
                }
            }
        }

        if (best) {
            piece.targetX = best.x;
            piece.targetRot = best.rot;
            piece.matrix = rots[best.rot];
            piece.planned = true;
        }
    },

    /** Кладём фигуру до упора на копию сетки. */
    simulate(s, matrix, x) {
        let y = 0;
        if (!this.fits(s, matrix, x, y)) return null;
        while (this.fits(s, matrix, x, y + 1)) y++;
        const copy = new Uint8Array(s.grid);
        const idx = 1;
        for (let my = 0; my < matrix.length; my++) {
            for (let mx = 0; mx < matrix.length; mx++) {
                if (!matrix[my][mx]) continue;
                copy[(y + my) * s.cols + (x + mx)] = idx;
            }
        }
        // Считаем собранные линии
        let lines = 0;
        for (let r = 0; r < s.rows; r++) {
            let full = true;
            for (let c = 0; c < s.cols; c++) {
                if (!copy[r * s.cols + c]) {
                    full = false;
                    break;
                }
            }
            if (full) lines++;
        }
        return { grid: copy, y: y, lines: lines };
    },

    /** Классическая эвристика тетриса (Деллахер–Ливейн, упрощённая). */
    evaluate(s, grid, lines) {
        const W = s.cols;
        const H = s.rows;

        // Высоты колонок
        const heights = new Int16Array(W);
        for (let c = 0; c < W; c++) {
            let h = 0;
            for (let r = 0; r < H; r++) {
                if (grid[r * W + c]) {
                    h = H - r;
                    break;
                }
            }
            heights[c] = h;
        }

        let aggregate = 0;
        let holes = 0;
        let bump = 0;
        let maxH = 0;

        for (let c = 0; c < W; c++) {
            aggregate += heights[c];
            if (heights[c] > maxH) maxH = heights[c];
            if (c > 0) bump += Math.abs(heights[c] - heights[c - 1]);
        }

        // Дырки: пустые клетки под заполненными
        for (let c = 0; c < W; c++) {
            let seenBlock = false;
            for (let r = 0; r < H; r++) {
                if (grid[r * W + c]) seenBlock = true;
                else if (seenBlock) holes++;
            }
        }

        // Собирать линии — главная цель; дырки — главный штраф
        let score = lines * 22;
        score -= holes * 14;
        score -= aggregate * 0.52;
        score -= bump * 0.38;
        score -= maxH * 0.18;
        return score;
    },

    fits(s, matrix, x, y) {
        for (let my = 0; my < matrix.length; my++) {
            for (let mx = 0; mx < matrix.length; mx++) {
                if (!matrix[my][mx]) continue;
                const gx = x + mx;
                const gy = y + my;
                if (gx < 0 || gx >= s.cols) return false;
                if (gy >= s.rows) return false;
                if (gy >= 0 && s.grid[gy * s.cols + gx]) return false;
            }
        }
        return true;
    },

    dropY(s, matrix, x) {
        let y = 0;
        if (!this.fits(s, matrix, x, y)) return 0;
        while (this.fits(s, matrix, x, y + 1)) y++;
        return y;
    },

    /** Прогрев: плотная «история партии» — ровный низ со ступеньками. */
    prewarm(s) {
        const W = s.cols;
        const H = s.rows;
        const baseRows = Math.round(H * 0.50);

        // Профиль поверхности: несколько плато со ступеньками
        const plateau = [];
        let level = baseRows;
        for (let c = 0; c < W; c++) {
            if (c > 0 && s.random() < 0.34) {
                level += Math.floor(s.random() * 3) - 1;
                level = Math.max(3, Math.min(baseRows + 4, level));
            }
            plateau.push(level);
        }

        // Цвета по «фигурам»: кладём тетромино-блоками, а не случайной кашей
        const shapes = ['I', 'J', 'L', 'O', 'S', 'T', 'Z'];
        for (let c = 0; c < W; c++) {
            for (let i = 0; i < plateau[c]; i++) {
                const r = H - 1 - i;
                if (r < 0) break;
                // Цвет зависит от «слоя»: соседние клетки в одном слое одного цвета
                const layer = Math.floor(i / 2) + Math.floor(c / 2) * 3;
                const type = shapes[layer % shapes.length];
                s.grid[r * W + c] = Object.keys(this.colors).indexOf(type) + 1;
            }
        }

        // Единичные дырки внутри массива — как в реальной партии
        for (let i = 0; i < 6; i++) {
            const c = Math.floor(s.random() * W);
            const r = H - 1 - Math.floor(s.random() * plateau[c] * 0.7);
            if (r >= 0 && r < H) s.grid[r * W + c] = 0;
        }

        // Ни один ряд не полный, иначе он исчезнет на первом кадре
        for (let r = 0; r < H; r++) {
            let full = true;
            for (let c = 0; c < W; c++) {
                if (!s.grid[r * W + c]) {
                    full = false;
                    break;
                }
            }
            if (full) {
                const holes = 1 + Math.floor(s.random() * 2);
                for (let h = 0; h < holes; h++) {
                    s.grid[r * W + Math.floor(s.random() * W)] = 0;
                }
            }
        }

        // Не оставляем столб до самого верха
        s.nextType = this.randomType(s);
        this.spawn(s, true);
        // Стартовая фигура уже висит в воздухе — первое движение видно сразу
        s.piece.y = 2;
        s.ghostY = this.dropY(s, s.piece.matrix, s.piece.x);
        // Партия «уже идёт»: счёт и линии не нулевые
        s.lines = 12 + Math.floor(s.random() * 14);
        s.score = 1840 + Math.floor(s.random() * 2600);
        s.level = 1 + Math.floor(s.lines / 8);
    },

    /** Средняя высота заполнения — мера «насколько полон стакан». */
    avgHeight(s) {
        let sum = 0;
        for (let c = 0; c < s.cols; c++) {
            for (let r = 0; r < s.rows; r++) {
                if (s.grid[r * s.cols + c]) {
                    sum += s.rows - r;
                    break;
                }
            }
        }
        return sum / s.cols;
    },

    /** Один ход ИИ без анимации. Возвращает false, если поставить некуда. */
    dropOnce(s) {
        const type = this.randomType(s);
        const piece = {
            type: type,
            matrix: this.shapes[type],
            x: Math.floor((s.cols - this.shapes[type].length) * 0.5),
            y: 0
        };
        this.planMove(s, piece);
        const rots = this.rotations(type);
        const m = rots[piece.targetRot];
        let y = 0;
        if (!this.fits(s, m, piece.targetX, y)) return false;
        while (this.fits(s, m, piece.targetX, y + 1)) y++;
        const idx = Object.keys(this.colors).indexOf(type) + 1;
        for (let my = 0; my < m.length; my++) {
            for (let mx = 0; mx < m.length; mx++) {
                if (!m[my][mx]) continue;
                const gy = y + my;
                const gx = piece.targetX + mx;
                if (gy < s.rows && gx >= 0 && gx < s.cols) s.grid[gy * s.cols + gx] = idx;
            }
        }
        const before = s.grid.slice();
        this.clearLinesInstant(s);
        // Считаем, сколько линий ушло
        this.countCleared(s, before);
        return true;
    },

    /** Сколько линий исчезло между двумя состояниями сетки. */
    countCleared(s, before) {
        let full = 0;
        for (let r = 0; r < s.rows; r++) {
            let ok = true;
            for (let c = 0; c < s.cols; c++) {
                if (!before[r * s.cols + c]) {
                    ok = false;
                    break;
                }
            }
            if (ok) full++;
        }
        if (full > 0) {
            s.lines += full;
            s.score += [0, 100, 300, 500, 800][Math.min(4, full)];
        }
    },

    /** Убирает полные линии без эффектов — только для прогрева. */
    clearLinesInstant(s) {
        let keep = [];
        for (let r = 0; r < s.rows; r++) {
            let full = true;
            for (let c = 0; c < s.cols; c++) {
                if (!s.grid[r * s.cols + c]) {
                    full = false;
                    break;
                }
            }
            if (!full) {
                for (let c = 0; c < s.cols; c++) keep.push(s.grid[r * s.cols + c]);
            }
        }
        const empty = s.cols * s.rows - keep.length;
        s.grid.fill(0);
        for (let i = 0; i < keep.length; i++) s.grid[empty + i] = keep[i];
    },

    /* ------------- управление ------------- */

    onPointerDown(p, s) {
        // Клик сбрасывает фигуру вниз — «помощь» игроку и всплеск искр
        if (!s.piece) return;
        s.lockDelay = 0;
        s.hardDrop = true;
        for (let i = 0; i < 20; i++) {
            const a = s.random() * SS.TAU;
            s.clears.push({
                type: 'spark',
                x: p.x, y: p.y,
                vx: Math.cos(a) * 220 * (0.3 + s.random()),
                vy: Math.sin(a) * 220 * (0.3 + s.random()),
                life: 0.5,
                max: 0.5,
                hue: 210 + s.random() * 120
            });
        }
    },

    /* ------------- кадр ------------- */

    frame(s) {
        const dt = s.dt;
        this.step(s, dt);
        this.draw(s);
    },

    step(s, dt) {
        const piece = s.piece;
        const speed = Math.min(7, 2.6 + s.level * 0.45);   // клеток в секунду

        if (piece) {
            // Горизонтальное доведение до целевой колонки
            if (piece.x !== piece.targetX) {
                s.moveTimer += dt;
                if (s.moveTimer > 0.045) {
                    s.moveTimer = 0;
                    const dir = piece.targetX > piece.x ? 1 : -1;
                    if (this.fits(s, piece.matrix, piece.x + dir, piece.y)) {
                        piece.x += dir;
                    } else {
                        piece.x = piece.targetX;
                    }
                }
            }

            // Падение
            s.fallTimer += dt * speed;
            const steps = Math.floor(s.fallTimer);
            if (steps > 0) {
                s.fallTimer -= steps;
                for (let i = 0; i < steps; i++) {
                    if (this.fits(s, piece.matrix, piece.x, piece.y + 1)) {
                        piece.y++;
                        s.lockDelay = 0;
                    } else {
                        s.lockDelay += dt * speed;
                        if (s.lockDelay > 0.25 || s.hardDrop) {
                            this.lock(s, piece);
                            break;
                        }
                    }
                }
            }
            s.hardDrop = false;

            if (s.piece === piece) {
                s.ghostY = this.dropY(s, piece.matrix, piece.x);
            }
        }

        // Эффекты линий
        for (let i = s.clears.length - 1; i >= 0; i--) {
            const e = s.clears[i];
            e.life -= dt;
            if (e.type === 'spark') {
                e.x += e.vx * dt;
                e.y += e.vy * dt;
                e.vy += 620 * dt;
                e.vx *= 1 - 2.2 * dt;
            }
            if (e.life <= 0) s.clears.splice(i, 1);
        }

        s.flash = Math.max(0, s.flash - dt * 2.4);
        s.shake = Math.max(0, s.shake - dt * 3.2);
        s.spawnFlash = Math.max(0, (s.spawnFlash || 0) - dt * 3);

        // Пыль
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            d.y += d.vy * dt;
            d.x += Math.sin(s.t * 0.6 + d.phase) * 8 * dt;
            if (d.y < -8) {
                d.y = s.h + 8;
                d.x = s.random() * s.w;
            }
        }
    },

    /** Фиксация фигуры в сетке, проверка линий. */
    lock(s, piece) {
        const m = piece.matrix;
        let overflow = false;
        for (let my = 0; my < m.length; my++) {
            for (let mx = 0; mx < m.length; mx++) {
                if (!m[my][mx]) continue;
                const gx = piece.x + mx;
                const gy = piece.y + my;
                if (gy < 0) {
                    overflow = true;
                    continue;
                }
                if (gy < s.rows && gx >= 0 && gx < s.cols) {
                    s.grid[gy * s.cols + gx] = piece.colorIdx;
                }
            }
        }

        s.piece = null;
        this.resolveLines(s);

        // Переполнение — стакан чистим, но мягко: сцена продолжается
        if (overflow || this.topOut(s)) {
            s.shake = 0.7;
            s.flash = 0.5;
            this.cleanTop(s);
            s.score = Math.max(0, s.score - 200);
        }

        this.spawn(s, false);
    },

    /** Стакан доверху — освобождаем верхние три ряда. */
    topOut(s) {
        for (let c = 0; c < s.cols; c++) {
            if (s.grid[c]) return true;
        }
        return false;
    },

    cleanTop(s) {
        for (let r = 0; r < 3; r++) {
            for (let c = 0; c < s.cols; c++) s.grid[r * s.cols + c] = 0;
        }
        // Опускаем остатки вниз
        this.clearLinesInstant(s);
    },

    /** Ищем полные линии, убираем с анимацией. */
    resolveLines(s) {
        const full = [];
        for (let r = 0; r < s.rows; r++) {
            let ok = true;
            for (let c = 0; c < s.cols; c++) {
                if (!s.grid[r * s.cols + c]) {
                    ok = false;
                    break;
                }
            }
            if (ok) full.push(r);
        }
        if (full.length === 0) return;

        // Убираем линии: сдвигаем всё выше вниз
        for (let i = 0; i < full.length; i++) {
            const row = full[i];
            for (let r = row; r > 0; r--) {
                for (let c = 0; c < s.cols; c++) {
                    s.grid[r * s.cols + c] = s.grid[(r - 1) * s.cols + c];
                }
            }
            for (let c = 0; c < s.cols; c++) s.grid[c] = 0;
        }

        // Эффекты: белая полоса по всей ширине и искры
        for (let i = 0; i < full.length; i++) {
            const row = full[i];
            s.clears.push({
                type: 'line',
                row: row,
                life: 0.55,
                max: 0.55
            });
            for (let k = 0; k < 14; k++) {
                const a = s.random() * SS.TAU;
                s.clears.push({
                    type: 'spark',
                    x: s.wellL + s.random() * s.wellW,
                    y: s.wellT + (row + 0.5) * s.cell,
                    vx: Math.cos(a) * 180 * (0.3 + s.random()),
                    vy: Math.sin(a) * 180 * (0.3 + s.random()) - 60,
                    life: 0.4 + s.random() * 0.4,
                    max: 0.8,
                    hue: 195 + s.random() * 130
                });
            }
        }

        const points = [0, 100, 300, 500, 800];
        s.score += points[Math.min(4, full.length)] * s.level;
        s.lines += full.length;
        s.level = 1 + Math.floor(s.lines / 8);
        s.flash = Math.min(1, 0.35 + full.length * 0.18);
        s.shake = Math.min(0.8, 0.18 + full.length * 0.12);
    },

    /* ------------- отрисовка ------------- */

    draw(s) {
        const { ctx, w, h, t } = s;

        ctx.save();
        if (s.shake > 0.01) {
            const m = s.shake * s.h * 0.008;
            ctx.translate((s.random() - 0.5) * m, (s.random() - 0.5) * m);
        }

        // 1. Фон
        const bg = ctx.createLinearGradient(0, 0, w * 0.2, h);
        bg.addColorStop(0, '#080b22');
        bg.addColorStop(0.35, '#070a1c');
        bg.addColorStop(0.7, '#050714');
        bg.addColorStop(1, '#02030a');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        const breathe = 0.5 + 0.5 * Math.sin(t * 0.23);

        // Туманность: медленно перестраивается, даёт цвет всему кадру
        s.nebTimer += s.dt;
        if (s.nebTimer > 1 / 5) {
            s.nebTimer = 0;
            this.buildNebula(s, t * 0.05);
        }
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        ctx.globalAlpha = 0.34;
        ctx.drawImage(s.neb, 0, 0, s.nebW, s.nebH, 0, 0, w, h);
        ctx.globalAlpha = 1;
        ctx.restore();

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, s.wellL + s.wellW * 0.5, s.wellT + s.wellH * 0.45, s.wellW * 1.5, 'rgba(60,120,220,0.55)', 0.15 + breathe * 0.08);
        SS.glow(ctx, w * 0.14, h * 0.82, w * 0.38, 'rgba(60,90,200,0.5)', 0.08 + breathe * 0.05);
        SS.glow(ctx, w * 0.88, h * 0.20, w * 0.34, 'rgba(30,150,180,0.45)', 0.07 + breathe * 0.04);
        ctx.restore();

        // Нижняя треть уходит в темноту — стакан «стоит» на полу
        const floor = ctx.createLinearGradient(0, h * 0.55, 0, h);
        floor.addColorStop(0, 'rgba(2,3,10,0)');
        floor.addColorStop(1, 'rgba(2,3,10,0.72)');
        ctx.fillStyle = floor;
        ctx.fillRect(0, h * 0.55, w, h * 0.45);

        // 2. Пыль
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            const a = d.a * (0.6 + 0.4 * Math.sin(t * 1.4 + d.phase));
            ctx.fillStyle = 'rgba(150,200,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(d.x, d.y, d.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        // 3. Стакан
        this.drawWell(s);

        // 4. Сложенные блоки
        this.drawStack(s);

        // 5. Тень и фигура
        this.drawGhost(s);
        this.drawPiece(s);

        // 6. Эффекты
        this.drawEffects(s);

        // 7. Интерфейс
        this.drawHud(s);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.70);
    },

    drawWell(s) {
        const { ctx } = s;
        const L = s.wellL;
        const T = s.wellT;
        const W = s.wellW;
        const H = s.wellH;

        // Внутренний градиент: у дна темнее, сверху прохладный свет
        const inner = ctx.createLinearGradient(0, T, 0, T + H);
        inner.addColorStop(0, 'rgba(20,36,68,0.85)');
        inner.addColorStop(0.45, 'rgba(9,18,38,0.9)');
        inner.addColorStop(1, 'rgba(3,7,18,0.95)');
        ctx.fillStyle = inner;
        ctx.fillRect(L, T, W, H);

        // Сетка
        ctx.save();
        ctx.strokeStyle = 'rgba(110,170,255,0.05)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let c = 1; c < s.cols; c++) {
            const x = Math.round(L + c * s.cell) + 0.5;
            ctx.moveTo(x, T);
            ctx.lineTo(x, T + H);
        }
        for (let r = 1; r < s.rows; r++) {
            const y = Math.round(T + r * s.cell) + 0.5;
            ctx.moveTo(L, y);
            ctx.lineTo(L + W, y);
        }
        ctx.stroke();

        // Светящиеся стенки
        ctx.globalCompositeOperation = 'lighter';
        const pulse = 0.5 + 0.5 * Math.sin(s.t * 0.5);
        const a = 0.22 + pulse * 0.12;
        const left = ctx.createLinearGradient(L - 5, 0, L + 2, 0);
        left.addColorStop(0, 'rgba(60,140,255,0)');
        left.addColorStop(1, 'rgba(90,180,255,' + a.toFixed(3) + ')');
        ctx.fillStyle = left;
        ctx.fillRect(L - 5, T, 7, H);

        const right = ctx.createLinearGradient(L + W + 5, 0, L + W - 2, 0);
        right.addColorStop(0, 'rgba(60,140,255,0)');
        right.addColorStop(1, 'rgba(120,140,255,' + a.toFixed(3) + ')');
        ctx.fillStyle = right;
        ctx.fillRect(L + W - 2, T, 7, H);

        // Кромка сверху
        const topG = ctx.createLinearGradient(L, 0, L + W, 0);
        topG.addColorStop(0, 'rgba(90,180,255,0.10)');
        topG.addColorStop(0.5, 'rgba(160,210,255,' + (a * 1.3).toFixed(3) + ')');
        topG.addColorStop(1, 'rgba(130,140,255,0.10)');
        ctx.fillStyle = topG;
        ctx.fillRect(L, T - 2, W, 2.5);

        // Дно
        ctx.fillStyle = 'rgba(80,150,255,0.16)';
        ctx.fillRect(L, T + H, W, 2);
        ctx.restore();
    },

    drawStack(s) {
        const { ctx } = s;
        for (let r = 0; r < s.rows; r++) {
            for (let c = 0; c < s.cols; c++) {
                const v = s.grid[r * s.cols + c];
                if (!v) continue;
                const type = Object.keys(this.colors)[v - 1];
                this.drawBlock(s, s.wellL + c * s.cell, s.wellT + r * s.cell, s.cell, this.colors[type], 1);
            }
        }
    },

    /** Одна объёмная плашка: тело, верхний блик, нижняя тень. */
    drawBlock(s, x, y, size, col, alpha) {
        const ctx = s.ctx;
        const hue = col[0];
        const sat = col[1];
        const light = col[2];
        const gap = Math.max(1, size * 0.055);
        const bx = x + gap;
        const by = y + gap;
        const bw = size - gap * 2;
        const r = Math.max(1.5, size * 0.13);

        ctx.save();
        ctx.globalAlpha = alpha;

        const grad = ctx.createLinearGradient(bx, by, bx + bw * 0.4, by + bw);
        grad.addColorStop(0, SS.hsl(hue, sat, Math.min(88, light + 22)));
        grad.addColorStop(0.5, SS.hsl(hue, sat, light));
        grad.addColorStop(1, SS.hsl(hue - 6, sat - 6, Math.max(16, light - 20)));
        ctx.fillStyle = grad;
        ctx.beginPath();
        this.roundRect(ctx, bx, by, bw, bw, r);
        ctx.fill();

        // Верхний блик
        ctx.fillStyle = SS.hsl(hue, 100, 88, 0.30);
        ctx.beginPath();
        this.roundRect(ctx, bx + bw * 0.12, by + bw * 0.10, bw * 0.76, bw * 0.18, r * 0.5);
        ctx.fill();

        // Тёмная кромка снизу
        ctx.fillStyle = 'rgba(0,0,0,0.24)';
        ctx.beginPath();
        this.roundRect(ctx, bx + bw * 0.10, by + bw * 0.80, bw * 0.80, bw * 0.12, r * 0.4);
        ctx.fill();

        ctx.restore();
    },

    drawGhost(s) {
        const piece = s.piece;
        if (!piece) return;
        const ctx = s.ctx;
        const m = piece.matrix;
        const gy = s.ghostY;

        // Тень только если она заметно ниже фигуры
        if (gy - piece.y < 3) return;

        ctx.save();
        ctx.globalAlpha = 0.30;
        for (let my = 0; my < m.length; my++) {
            for (let mx = 0; mx < m.length; mx++) {
                if (!m[my][mx]) continue;
                const x = s.wellL + (piece.x + mx) * s.cell;
                const y = s.wellT + (gy + my) * s.cell;
                ctx.strokeStyle = SS.hsl(piece.color[0], 90, 70, 0.55);
                ctx.lineWidth = Math.max(1, s.cell * 0.06);
                ctx.beginPath();
                this.roundRect(ctx, x + s.cell * 0.16, y + s.cell * 0.16, s.cell * 0.68, s.cell * 0.68, s.cell * 0.12);
                ctx.stroke();

                const fill = ctx.createLinearGradient(x, y, x, y + s.cell);
                fill.addColorStop(0, SS.hsl(piece.color[0], 90, 60, 0.10));
                fill.addColorStop(1, SS.hsl(piece.color[0], 90, 50, 0.02));
                ctx.fillStyle = fill;
                ctx.beginPath();
                this.roundRect(ctx, x + s.cell * 0.16, y + s.cell * 0.16, s.cell * 0.68, s.cell * 0.68, s.cell * 0.12);
                ctx.fill();
            }
        }
        ctx.restore();

        // Тонкая вертикальная линия от фигуры к тени
        if (gy - piece.y > 2) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.strokeStyle = SS.hsl(piece.color[0], 90, 70, 0.10);
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 6]);
            for (let mx = 0; mx < m.length; mx++) {
                if (!m[0][mx]) continue;
                const x = s.wellL + (piece.x + mx + 0.5) * s.cell;
                ctx.beginPath();
                ctx.moveTo(x, s.wellT + (piece.y + 1) * s.cell);
                ctx.lineTo(x, s.wellT + gy * s.cell);
                ctx.stroke();
            }
            ctx.setLineDash([]);
            ctx.restore();
        }
    },

    drawPiece(s) {
        const piece = s.piece;
        if (!piece) return;
        const ctx = s.ctx;
        const m = piece.matrix;

        // Ореол вокруг фигуры
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        let cx = 0;
        let cy = 0;
        let n = 0;
        for (let my = 0; my < m.length; my++) {
            for (let mx = 0; mx < m.length; mx++) {
                if (!m[my][mx]) continue;
                cx += s.wellL + (piece.x + mx + 0.5) * s.cell;
                cy += s.wellT + (piece.y + my + 0.5) * s.cell;
                n++;
            }
        }
        if (n > 0) {
            cx /= n;
            cy /= n;
            const pulse = 0.75 + 0.25 * Math.sin(s.t * 2.2);
            SS.glow(ctx, cx, cy, s.cell * 3.6, SS.hsl(piece.color[0], 95, 62, 0.8), 0.16 * pulse);
        }
        ctx.restore();

        for (let my = 0; my < m.length; my++) {
            for (let mx = 0; mx < m.length; mx++) {
                if (!m[my][mx]) continue;
                this.drawBlock(s,
                    s.wellL + (piece.x + mx) * s.cell,
                    s.wellT + (piece.y + my) * s.cell,
                    s.cell, piece.color, 1);
            }
        }
    },

    drawEffects(s) {
        const ctx = s.ctx;

        // Полосы собранных линий
        for (let i = 0; i < s.clears.length; i++) {
            const e = s.clears[i];
            if (e.type !== 'line') continue;
            const a = e.life / e.max;
            const y = s.wellT + (e.row + 0.5) * s.cell;
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            const g = ctx.createLinearGradient(s.wellL, 0, s.wellL + s.wellW, 0);
            g.addColorStop(0, 'rgba(160,220,255,0)');
            g.addColorStop(0.5, 'rgba(220,245,255,' + (a * 0.8).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(160,220,255,0)');
            ctx.fillStyle = g;
            const thick = s.cell * (1.2 - a * 0.4);
            ctx.fillRect(s.wellL, y - thick * 0.5, s.wellW, thick);
            ctx.restore();
        }

        // Искры
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.clears.length; i++) {
            const e = s.clears[i];
            if (e.type !== 'spark') continue;
            const a = Math.max(0, e.life / e.max);
            ctx.fillStyle = SS.hsl(e.hue, 95, 70, a);
            ctx.beginPath();
            ctx.arc(e.x, e.y, 1.6 * (0.4 + a), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        // Общая вспышка при сборе
        if (s.flash > 0.01) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            const g = ctx.createRadialGradient(
                s.wellL + s.wellW * 0.5, s.wellT + s.wellH * 0.6, 0,
                s.wellL + s.wellW * 0.5, s.wellT + s.wellH * 0.6, s.wellW * 1.4
            );
            g.addColorStop(0, 'rgba(140,200,255,' + (s.flash * 0.16).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(80,120,220,0)');
            ctx.fillStyle = g;
            ctx.fillRect(0, 0, s.w, s.h);
            ctx.restore();
        }
    },

    drawHud(s) {
        const ctx = s.ctx;
        ctx.save();
        ctx.textBaseline = 'top';

        // Счёт слева от стакана
        const leftX = s.wellL - s.w * 0.02;
        ctx.textAlign = 'right';
        ctx.font = '600 ' + Math.round(s.h * 0.026) + 'px ui-monospace, "Courier New", monospace';
        ctx.fillStyle = 'rgba(180,215,255,0.68)';
        ctx.fillText(String(s.score).padStart(6, '0'), leftX, s.wellT + s.h * 0.01);

        ctx.font = '500 ' + Math.round(s.h * 0.015) + 'px ui-monospace, "Courier New", monospace';
        ctx.fillStyle = 'rgba(150,190,240,0.32)';
        ctx.fillText('LINES ' + s.lines, leftX, s.wellT + s.h * 0.055);
        ctx.fillText('LEVEL ' + s.level, leftX, s.wellT + s.h * 0.082);

        // Следующая фигура справа
        const rightX = s.wellL + s.wellW + s.w * 0.02;
        const cellSmall = s.cell * 0.62;
        ctx.textAlign = 'left';
        ctx.font = '500 ' + Math.round(s.h * 0.014) + 'px ui-monospace, "Courier New", monospace';
        ctx.fillStyle = 'rgba(150,190,240,0.32)';
        ctx.fillText('NEXT', rightX, s.wellT + s.h * 0.01);

        const nt = s.nextType;
        const nm = this.shapes[nt];
        const ncol = this.colors[nt];
        const offsetX = rightX;
        const offsetY = s.wellT + s.h * 0.042;
        for (let my = 0; my < nm.length; my++) {
            for (let mx = 0; mx < nm.length; mx++) {
                if (!nm[my][mx]) continue;
                this.drawBlock(s, offsetX + mx * cellSmall, offsetY + my * cellSmall, cellSmall, ncol, 0.85);
            }
        }
        ctx.restore();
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
