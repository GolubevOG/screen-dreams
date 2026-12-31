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
/* Tornado — смерч над равниной.
 *
 * Композиция построена на контрасте: светлое пыльно-грозовое небо и
 * почти чёрный силуэт воронки. Так смерч читается в превью с первого взгляда.
 *
 * Слои (сзади вперёд):
 *   1. небо: холодный графит сверху → тёплый пыльный просвет у горизонта
 *   2. слоистые облака, ползущие по небу, вспышки молний внутри
 *   3. стена дождя у горизонта — размытая штриховка
 *   4. дальняя равнина с редкими силуэтами
 *   5. воронка: тёмное тело + светлая пыль на поверхности + обломки на орбите
 *   6. облако пыли у основания, из которого воронка «пьёт» землю
 *   7. передний план: трава, гнущаяся от ветра
 *   8. молнии, виньетка
 *
 * Свет: вспышки молний внутри воронки + пыльный просвет у горизонта.
 */
/**
 * Фаза поворота «освещённой» стороны воронки на высоте u.
 * Вращение идёт быстрее внизу — как сохранение момента у настоящего смерча.
 */
function u0Spin(u, t) {
    return t * (0.9 + (1 - u) * 1.5) + u * 7.5;
}

SS.start({
    title: 'Tornado',

    init(s) {
        s.noise = SS.makeNoise(5151);
        s.random = SS.rng(1313);

        s.gw = Math.max(2, Math.round(s.w / 2));
        s.gh = Math.max(2, Math.round(s.h / 2));
        s.lightCv = document.createElement('canvas');
        s.lightCv.width = s.gw;
        s.lightCv.height = s.gh;
        s.lightCtx = s.lightCv.getContext('2d');

        s.groundY = s.h * 0.84;

        // Ось воронки: раструб в облаке, тонкий хобот у земли
        s.funnel = {
            topX: s.w * 0.54,
            topY: s.h * 0.150,
            botX: s.w * 0.34,
            botY: s.groundY + s.h * 0.005,
            topR: s.w * 0.105,
            botR: s.w * 0.014
        };

        // Второй, дальний смерч — для глубины
        s.funnel2 = {
            topX: s.w * 0.87,
            topY: s.h * 0.185,
            botX: s.w * 0.80,
            botY: s.groundY - s.h * 0.005,
            topR: s.w * 0.042,
            botR: s.w * 0.008
        };

        // Плёночное зерно: тонкий шум поверх кадра, оживляет градиенты
        s.grain = document.createElement('canvas');
        s.grain.width = 256;
        s.grain.height = 256;
        const gctx = s.grain.getContext('2d');
        const gimg = gctx.createImageData(256, 256);
        for (let i = 0; i < gimg.data.length; i += 4) {
            const v = 118 + (s.random() - 0.5) * 120;
            gimg.data[i] = v;
            gimg.data[i + 1] = v + (s.random() - 0.5) * 26;
            gimg.data[i + 2] = v + (s.random() - 0.5) * 40;
            gimg.data[i + 3] = 255;
        }
        gctx.putImageData(gimg, 0, 0);

        // Пылинки воронки
        s.dust = [];
        for (let i = 0; i < 1400; i++) {
            const u = Math.pow(s.random(), 0.72);
            s.dust.push({
                u: u,
                ang: s.random() * SS.TAU,
                speed: (0.55 + s.random() * 0.75) * (1.15 - u * 0.55),
                rj: 0.30 + s.random() * 0.85,
                sz: 0.6 + s.random() * 2.6,
                a: 0.22 + s.random() * 0.60,
                wob: s.random() * SS.TAU,
                vup: (s.random() - 0.5) * 0.035
            });
        }

        // Крупные клочья пыли на воронке
        s.clumps = [];
        for (let i = 0; i < 120; i++) {
            s.clumps.push({
                u: Math.pow(s.random(), 0.7),
                ang: s.random() * SS.TAU,
                speed: 0.28 + s.random() * 0.42,
                rj: 0.40 + s.random() * 0.90,
                sz: 0.045 + s.random() * 0.12,
                a: 0.08 + s.random() * 0.18
            });
        }

        // Обломки: доски и ветки на орбите
        s.debris = [];
        for (let i = 0; i < 46; i++) {
            s.debris.push({
                u: 0.06 + s.random() * 0.78,
                ang: s.random() * SS.TAU,
                speed: 0.4 + s.random() * 0.7,
                rj: 0.80 + s.random() * 0.75,
                len: 5 + s.random() * 20,
                thick: 1.4 + s.random() * 3,
                spin: (s.random() - 0.5) * 7,
                rot: s.random() * SS.TAU
            });
        }

        // Пыль у основания
        s.baseDust = [];
        for (let i = 0; i < 240; i++) {
            s.baseDust.push({
                ang: s.random() * SS.TAU,
                rad: 0.12 + s.random() * 1.0,
                y: (s.random() - 0.25) * 0.55,
                sz: 0.020 + s.random() * 0.085,
                a: 0.10 + s.random() * 0.22,
                speed: 0.2 + s.random() * 0.6
            });
        }

        // Трава переднего плана
        s.grass = [];
        for (let i = 0; i < 200; i++) {
            const u = i / 200;
            s.grass.push({
                x: u * s.w * 1.06 - s.w * 0.03,
                h0: s.h * (0.05 + s.random() * 0.14),
                lean: (s.random() - 0.5) * 0.5,
                phase: s.random() * SS.TAU,
                w: 1 + s.random() * 2.6,
                shade: s.random()
            });
        }

        // Молнии
        s.bolts = [];
        s.flashPower = 0;
        for (let i = 0; i < 3; i++) s.bolts.push(this.makeBolt(s, s.random() * 5));
    },

    /** Ломаная из 12 сегментов — разряд внутри облака. */
    makeBolt(s, delay) {
        const pts = [];
        let x = s.w * (0.06 + s.random() * 0.88);
        let y = s.h * (0.01 + s.random() * 0.10);
        const len = s.h * (0.16 + s.random() * 0.30);
        const steps = 12;
        for (let i = 0; i <= steps; i++) {
            pts.push({ x: x, y: y });
            x += (s.random() - 0.5) * s.w * 0.05;
            y += len / steps;
        }
        return {
            pts: pts,
            life: 0,
            maxLife: 0.16 + s.random() * 0.22,
            active: false,
            next: (delay === undefined ? 0 : delay) + 1.2 + s.random() * 4.5
        };
    },

    frame(s) {
        const { ctx, w, h } = s;

        this.updateFlash(s);
        this.drawSky(s);
        this.drawCloudBase(s);
        this.drawRainWall(s);
        this.drawFarPlain(s);
        this.buildLight(s);
        this.blitLight(s);
        this.drawFarFunnel(s);
        this.drawFunnel(s);
        this.drawBaseDust(s);
        this.drawDebris(s);
        this.drawGrass(s);
        this.drawBolts(s);
        this.drawGrain(s);
        SS.vignette(ctx, w, h, 0.80);
    },

    /** Тёмная облачная масса наверху, из которой свисает воронка. */
    drawCloudBase(s) {
        const { ctx, w, h, t } = s;
        const f = s.funnel;
        const flash = this.flashAmount(s);

        // Плотное облако: несколько перекрывающихся эллипсов в верхней трети
        ctx.save();
        for (let i = 0; i < 22; i++) {
            const u = i / 21;
            const x = f.topX + (u - 0.5) * w * 1.05 + Math.sin(t * 0.06 + i) * w * 0.03;
            const y = f.topY - h * (0.035 + Math.sin(i * 1.7) * 0.045);
            const rx = w * (0.13 + s.noise(i * 2.3, 1.1) * 0.20);
            const ry = h * (0.055 + s.noise(i * 3.1, 4.4) * 0.055);
            const g = ctx.createRadialGradient(x, y, 0, x, y, rx);
            g.addColorStop(0, 'rgba(' + Math.round(26 + flash * 70) + ',' +
                Math.round(28 + flash * 74) + ',' + Math.round(34 + flash * 82) + ',0.90)');
            g.addColorStop(0.55, 'rgba(' + Math.round(34 + flash * 60) + ',' +
                Math.round(36 + flash * 62) + ',' + Math.round(44 + flash * 70) + ',0.55)');
            g.addColorStop(1, 'rgba(30,32,38,0)');
            ctx.fillStyle = g;
            ctx.save();
            ctx.translate(x, y);
            ctx.scale(1, ry / rx);
            ctx.beginPath();
            ctx.arc(0, 0, rx, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }
        ctx.restore();

        // Светлая кайма под облаком — просвет между облаком и землёй
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const rim = ctx.createLinearGradient(0, f.topY + h * 0.02, 0, f.topY + h * 0.10);
        rim.addColorStop(0, 'rgba(190,176,152,0)');
        rim.addColorStop(0.5, 'rgba(206,190,164,0.22)');
        rim.addColorStop(1, 'rgba(190,176,152,0)');
        ctx.fillStyle = rim;
        ctx.fillRect(0, f.topY + h * 0.02, w, h * 0.08);
        ctx.restore();
    },

    /** Зерно поверх кадра: убирает «ступеньки» градиентов и оживляет цвет. */
    drawGrain(s) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'overlay';
        ctx.globalAlpha = 0.16;
        const ox = -((s.t * 37) % 256);
        const oy = -((s.t * 61) % 256);
        for (let y = oy; y < h; y += 256) {
            for (let x = ox; x < w; x += 256) {
                ctx.drawImage(s.grain, x, y, 256, 256);
            }
        }
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    updateFlash(s) {
        for (let i = 0; i < s.bolts.length; i++) {
            const b = s.bolts[i];
            if (!b.active) {
                b.next -= s.dt;
                if (b.next <= 0) {
                    s.bolts[i] = this.makeBolt(s, 0);
                    s.bolts[i].active = true;
                    s.bolts[i].life = 0;
                    s.bolts[i].next = 2.6 + s.random() * 5.5;
                    s.flashPower = 0.7 + s.random() * 0.4;
                }
            } else {
                b.life += s.dt;
                if (b.life > b.maxLife) {
                    b.active = false;
                    b.next = 2.2 + s.random() * 6.0;
                }
            }
        }
        if (s.flashPower > 0) s.flashPower = Math.max(0, s.flashPower - s.dt * 3.4);
    },

    flashAmount(s) {
        let a = s.flashPower;
        for (let i = 0; i < s.bolts.length; i++) {
            const b = s.bolts[i];
            if (!b.active) continue;
            const p = b.life / b.maxLife;
            a += Math.sin(p * Math.PI) * (0.55 + 0.45 * Math.sin(p * 34)) * 1.1;
        }
        return SS.clamp(a, 0, 1.6);
    },

    drawSky(s) {
        const { ctx, w, h } = s;
        const flash = this.flashAmount(s);

        // Светлое грозовое небо — основа контраста с чёрной воронкой
        const sky = ctx.createLinearGradient(0, 0, 0, s.groundY);
        sky.addColorStop(0, '#232a38');
        sky.addColorStop(0.14, '#2e3646');
        sky.addColorStop(0.34, '#434a56');
        sky.addColorStop(0.54, '#5b5c60');
        sky.addColorStop(0.72, '#77706a');
        sky.addColorStop(0.88, '#8d8172');
        sky.addColorStop(1, '#9a8b74');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, s.groundY);

        // Тёплый просвет справа — там пробивается солнце сквозь пыль
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const hole = ctx.createRadialGradient(w * 0.20, s.groundY * 0.85, 0,
            w * 0.20, s.groundY * 0.85, w * 0.62);
        hole.addColorStop(0, 'rgba(255,222,168,0.34)');
        hole.addColorStop(0.30, 'rgba(230,186,130,0.16)');
        hole.addColorStop(0.65, 'rgba(160,130,96,0.06)');
        hole.addColorStop(1, 'rgba(100,84,66,0)');
        ctx.fillStyle = hole;
        ctx.fillRect(0, 0, w, s.groundY);
        ctx.restore();

        // Слоистые облака
        ctx.save();
        for (let i = 0; i < 24; i++) {
            const ny = 0.02 + (i / 24) * 0.66;
            const y = h * ny;
            const cw = w * (0.34 + Math.sin(i * 1.9) * 0.24);
            const drift = s.t * (2.4 + (i % 4));
            const x = ((i * 223 + drift) % (w + cw)) - cw * 0.5;
            const dark = 1 - ny * 0.6;
            const a = 0.10 + (1 - ny) * 0.16;
            const g = ctx.createLinearGradient(0, y - h * 0.045, 0, y + h * 0.065);
            g.addColorStop(0, 'rgba(30,36,48,0)');
            g.addColorStop(0.45, 'rgba(' + Math.round(46 * dark + flash * 120) + ',' +
                Math.round(52 * dark + flash * 118) + ',' + Math.round(66 * dark + flash * 122) + ',' + a.toFixed(3) + ')');
            g.addColorStop(1, 'rgba(40,42,50,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.ellipse(x, y, cw * 0.5, h * 0.055, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        // Пыльная дымка у горизонта — смягчает переход к земле
        ctx.save();
        const hz = ctx.createLinearGradient(0, s.groundY - h * 0.30, 0, s.groundY + 2);
        hz.addColorStop(0, 'rgba(150,133,110,0)');
        hz.addColorStop(1, 'rgba(168,147,118,0.42)');
        ctx.fillStyle = hz;
        ctx.fillRect(0, s.groundY - h * 0.30, w, h * 0.30);
        ctx.restore();

        // Вспышка молнии заливает небо
        if (flash > 0.01) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.fillStyle = 'rgba(180,196,230,' + (flash * 0.20).toFixed(3) + ')';
            ctx.fillRect(0, 0, w, s.groundY);
            ctx.restore();
        }
    },

    drawRainWall(s) {
        const { ctx, w, h, t } = s;
        ctx.save();
        ctx.filter = 'blur(' + Math.round(2.5 * s.quality) + 'px)';
        for (let i = 0; i < 160; i++) {
            const n = s.noise(i * 1.7, 3.3);
            const x = (n * w + t * (14 + n * 20)) % (w + 40) - 20;
            const y0 = s.groundY - h * (0.02 + s.noise(i * 2.9, 8.8) * 0.34);
            const len = h * (0.05 + s.noise(i * 4.1, 1.9) * 0.14);
            ctx.strokeStyle = 'rgba(196,190,180,' + (0.04 + n * 0.07).toFixed(3) + ')';
            ctx.lineWidth = 1 + n * 1.8;
            ctx.beginPath();
            ctx.moveTo(x, y0);
            ctx.lineTo(x - 7, y0 + len);
            ctx.stroke();
        }
        ctx.restore();
    },

    drawFarPlain(s) {
        const { ctx, w, h } = s;
        ctx.beginPath();
        ctx.moveTo(-10, h);
        for (let x = -10; x <= w + 10; x += 8) {
            const n = s.noise.fbm(x * 0.0016, 9.1, 4, 2.1, 0.5);
            ctx.lineTo(x, s.groundY - n * s.h * 0.040 + s.h * 0.008);
        }
        ctx.lineTo(w + 10, h);
        ctx.closePath();
        const g = ctx.createLinearGradient(0, s.groundY - s.h * 0.05, 0, h);
        g.addColorStop(0, '#3a342c');
        g.addColorStop(0.30, '#26221d');
        g.addColorStop(1, '#0c0b0c');
        ctx.fillStyle = g;
        ctx.fill();

        // Дальние силуэты: амбар и столбы на горизонте
        ctx.fillStyle = 'rgba(22,20,18,0.92)';
        const bx = w * 0.86;
        const by = s.groundY - s.h * 0.006;
        const bw = w * 0.036;
        const bh = s.h * 0.030;
        ctx.beginPath();
        ctx.moveTo(bx - bw * 0.5, by);
        ctx.lineTo(bx - bw * 0.5, by - bh * 0.7);
        ctx.lineTo(bx - bw * 0.30, by - bh * 1.35);
        ctx.lineTo(bx + bw * 0.30, by - bh * 1.35);
        ctx.lineTo(bx + bw * 0.5, by - bh * 0.7);
        ctx.lineTo(bx + bw * 0.5, by);
        ctx.closePath();
        ctx.fill();
        // Столбы ЛЭП, наклонённые ветром
        ctx.strokeStyle = 'rgba(20,18,16,0.85)';
        for (let i = 0; i < 5; i++) {
            const px = w * (0.03 + i * 0.10);
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(px, by);
            ctx.lineTo(px - s.w * 0.004, by - s.h * 0.042);
            ctx.stroke();
        }
    },

    /** Свет: вспышки внутри воронки и пыльный просвет. */
    buildLight(s) {
        const { lightCtx, gw, gh, w, h } = s;
        const f = s.funnel;
        const flash = this.flashAmount(s);
        const kx = gw / w;
        const ky = gh / h;

        lightCtx.clearRect(0, 0, gw, gh);
        lightCtx.globalCompositeOperation = 'lighter';

        if (flash > 0.01) {
            const cx = (f.topX * 0.45 + f.botX * 0.55) * kx;
            const cy = (f.topY + (f.botY - f.topY) * 0.30) * ky;
            SS.glow(lightCtx, cx, cy, w * 0.28 * kx, 'rgba(180,198,235,0.85)', 0.40 * flash);
            SS.glow(lightCtx, cx, cy, w * 0.11 * kx, 'rgba(226,238,255,0.9)', 0.32 * flash);
        }

        // Тёплый просвет у горизонта
        SS.glow(lightCtx, w * 0.20 * kx, s.groundY * 0.80 * ky, w * 0.45 * kx,
            'rgba(226,190,138,0.7)', 0.20);
        // Пыльное зарево у основания воронки
        SS.glow(lightCtx, f.botX * kx, f.botY * ky, w * 0.20 * kx, 'rgba(184,158,116,0.7)', 0.18);
        SS.glow(lightCtx, f.botX * kx, (f.botY - h * 0.09) * ky, w * 0.10 * kx, 'rgba(200,172,130,0.7)', 0.14);

        lightCtx.globalCompositeOperation = 'source-over';
    },

    blitLight(s) {
        const { ctx, w, h, gw, gh } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(24 * s.quality) + 'px)';
        ctx.globalAlpha = 0.55;
        ctx.drawImage(s.lightCv, 0, 0, gw, gh, 0, 0, w, h);
        ctx.filter = 'blur(' + Math.round(6 * s.quality) + 'px)';
        ctx.globalAlpha = 0.38;
        ctx.drawImage(s.lightCv, 0, 0, gw, gh, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Точка на оси воронки и радиус на высоте u (0 — верх, 1 — земля). */
    axisAt(s, u, fn) {
        const f = fn || s.funnel;
        const bend = Math.sin(u * Math.PI * 1.25 + 0.35) * f.topR * 0.42;
        const x = SS.lerp(f.topX, f.botX, Math.pow(u, 0.82)) + bend * (1 - u * 0.6);
        const y = SS.lerp(f.topY, f.botY, u);
        // Внизу радиус падает нелинейно — получается тонкий хобот
        const r = SS.lerp(f.topR, f.botR, Math.pow(u, 0.55));
        return { x: x, y: y, r: r };
    },

    /** Дальний смерч: тонкий силуэт без частиц, для глубины сцены. */
    drawFarFunnel(s) {
        const { ctx, w } = s;
        const f = s.funnel2;
        const N = 18;
        ctx.save();
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        for (let i = 0; i <= N; i++) {
            const a = this.axisAt(s, i / N, f);
            const rr = a.r * (1 + Math.sin(s.t * 0.7 + i) * 0.05);
            if (i === 0) ctx.moveTo(a.x - rr, a.y);
            else ctx.lineTo(a.x - rr, a.y);
        }
        for (let i = N; i >= 0; i--) {
            const a = this.axisAt(s, i / N, f);
            const rr = a.r * (1 + Math.sin(s.t * 0.7 + i) * 0.05);
            ctx.lineTo(a.x + rr, a.y);
        }
        ctx.closePath();
        const g = ctx.createLinearGradient(0, f.topY, 0, f.botY);
        g.addColorStop(0, 'rgba(32,30,30,0.85)');
        g.addColorStop(0.7, 'rgba(60,54,46,0.55)');
        g.addColorStop(1, 'rgba(120,104,84,0.25)');
        ctx.fillStyle = g;
        ctx.fill();
        ctx.restore();
    },

    drawFunnel(s) {
        const { ctx, t } = s;
        const flash = this.flashAmount(s);
        const f = s.funnel;

        const N = 96;
        const axis = [];
        for (let i = 0; i <= N; i++) {
            const u = i / N;
            const a = this.axisAt(s, u);
            // Живое биение кромки
            const rr = a.r * (1 + Math.sin(t * 0.55 + u * 6.5) * 0.06
                + Math.sin(t * 1.3 + u * 13) * 0.025);
            axis.push({ x: a.x, y: a.y, r: rr, u: u });
        }

        /* 1. Тело воронки: горизонтальные срезы-эллипсы.
         * Срез с вертикальным радиусом 0.30 от горизонтального читается как
         * объёмная труба, а не как плоский клин. Рисуем сверху вниз —
         * нижние срезы перекрывают верхние, создавая перспективу. */
        for (let i = 0; i < axis.length; i++) {
            const a = axis[i];
            const ry = a.r * 0.30;
            // Спиральная полоса: тёмная и светлая сторона медленно обходят ось
            const spin = u0Spin(a.u, t);
            const lx = Math.cos(spin);
            const grad = ctx.createLinearGradient(a.x - a.r, a.y - ry, a.x + a.r, a.y + ry);
            const shade = 0.5 + 0.5 * lx;
            // Верх воронки тонет в облаке — там силуэт мягче
            const topFade = 1 - Math.pow(1 - a.u, 3) * 0.35;
            grad.addColorStop(0, 'rgba(' + Math.round(8 + shade * 10) + ',' +
                Math.round(8 + shade * 9) + ',' + Math.round(10 + shade * 11) + ',' + (0.97 * topFade).toFixed(3) + ')');
            grad.addColorStop(0.22, 'rgba(' + Math.round(14 + shade * 22 + flash * 26) + ',' +
                Math.round(13 + shade * 20 + flash * 26) + ',' + Math.round(15 + shade * 20 + flash * 32) + ',' +
                (0.96 * topFade).toFixed(3) + ')');
            grad.addColorStop(0.52, 'rgba(' + Math.round(22 + shade * 30 + flash * 52) + ',' +
                Math.round(20 + shade * 26 + flash * 52) + ',' + Math.round(22 + shade * 24 + flash * 60) + ',' +
                (0.95 * topFade).toFixed(3) + ')');
            grad.addColorStop(0.80, 'rgba(' + Math.round(52 + shade * 46 + flash * 78) + ',' +
                Math.round(44 + shade * 40 + flash * 78) + ',' + Math.round(38 + shade * 34 + flash * 86) + ',' +
                (0.92 * topFade).toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(' + Math.round(74 + shade * 52 + flash * 78) + ',' +
                Math.round(62 + shade * 44 + flash * 78) + ',' + Math.round(50 + shade * 36 + flash * 86) + ',' +
                (0.74 * topFade).toFixed(3) + ')');
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.ellipse(a.x, a.y, a.r, ry, 0, 0, SS.TAU);
            ctx.fill();
        }

        /* 2. Спиральные вихри пыли поверх тела: короткие дуги по срезу */
        ctx.save();
        for (let i = 0; i < 52; i++) {
            const u0 = (i / 52 + t * 0.014) % 1;
            const a = this.axisAt(s, u0);
            const ry = a.r * 0.30;
            const spin = u0Spin(u0, t) + i * 0.4;
            const side = Math.cos(spin) > 0 ? 1 : -1;
            const lit = 0.12 + flash * 0.34 + 0.06 * Math.sin(t * 1.2 + i);
            const g = ctx.createLinearGradient(a.x, a.y - ry, a.x, a.y + ry);
            g.addColorStop(0, 'rgba(180,164,142,0)');
            g.addColorStop(0.45, 'rgba(' + Math.round(198 + flash * 40) + ',' +
                Math.round(180 + flash * 40) + ',' + Math.round(152 + flash * 46) + ',' + lit.toFixed(3) + ')');
            g.addColorStop(1, 'rgba(180,164,142,0)');
            ctx.strokeStyle = g;
            ctx.lineWidth = ry * (0.35 + 0.4 * Math.abs(Math.sin(spin)));
            ctx.beginPath();
            ctx.ellipse(a.x, a.y, a.r * 0.92, ry * 0.92,
                side > 0 ? 0.10 : -0.10, Math.PI * 0.05, Math.PI * 0.95);
            ctx.stroke();
        }
        ctx.restore();

        /* 3. Спиральные пылинки — вращение и объём */
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            d.ang += d.speed * s.dt * (1.7 + flash * 1.5);
            d.u += d.vup * s.dt;
            if (d.u > 1) d.u -= 1;
            if (d.u < 0) d.u += 1;

            const a = this.axisAt(s, d.u);
            const wob = Math.sin(t * 1.5 + d.wob) * 0.09;
            const rr = a.r * (d.rj + wob);
            const px = a.x + Math.cos(d.ang) * rr;
            const py = a.y + Math.sin(d.ang) * rr * 0.30;

            // Частицы на освещённой стороне — светлые, в тени растворяются
            const facing = 0.5 + 0.5 * Math.cos(d.ang);
            const al = d.a * (0.14 + facing * 0.95) * (0.85 + flash * 0.85);
            if (al < 0.02) continue;
            const sz = d.sz * (1 + (1 - d.u) * 0.7);
            ctx.fillStyle = 'rgba(' + Math.round(176 + facing * 52 + flash * 30) + ',' +
                Math.round(160 + facing * 48 + flash * 32) + ',' + Math.round(134 + facing * 46 + flash * 38) + ',' +
                Math.min(0.92, al).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(px, py, sz, 0, SS.TAU);
            ctx.fill();
        }

        /* 4. Крупные клочья — объём */
        for (let i = 0; i < s.clumps.length; i++) {
            const c = s.clumps[i];
            c.ang += c.speed * s.dt;
            const a = this.axisAt(s, c.u);
            const rr = a.r * c.rj;
            const px = a.x + Math.cos(c.ang) * rr;
            const py = a.y + Math.sin(c.ang) * rr * 0.30;
            const R = c.sz * s.h * (0.8 + 0.4 * Math.sin(t * 0.8 + i));
            const facing = 0.5 + 0.5 * Math.cos(c.ang);
            const al = c.a * (0.30 + facing * 0.95);
            const g = ctx.createRadialGradient(px, py, 0, px, py, R);
            g.addColorStop(0, 'rgba(' + Math.round(140 + facing * 66 + flash * 40) + ',' +
                Math.round(126 + facing * 60 + flash * 42) + ',' + Math.round(104 + facing * 52 + flash * 48) + ',' +
                al.toFixed(3) + ')');
            g.addColorStop(0.55, 'rgba(112,100,84,' + (al * 0.45).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(90,80,68,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(px, py, R, 0, SS.TAU);
            ctx.fill();
        }

        /* 5. Светлая кромка у земли — пыль, поднятая трением */
        ctx.save();
        ctx.beginPath();
        for (let i = 0; i < axis.length; i++) {
            const a = axis[i];
            const px = a.x - a.r * (0.88 + Math.sin(t * 0.5 + a.u * 7) * 0.05);
            if (i === 0) ctx.moveTo(px, a.y);
            else ctx.lineTo(px, a.y);
        }
        ctx.strokeStyle = 'rgba(226,208,178,' + (0.10 + flash * 0.22).toFixed(3) + ')';
        ctx.lineWidth = Math.max(1, s.w * 0.0016);
        ctx.stroke();
        ctx.restore();
    },

    drawBaseDust(s) {
        const { ctx, t } = s;
        const f = s.funnel;
        const flash = this.flashAmount(s);

        ctx.save();
        for (let i = 0; i < s.baseDust.length; i++) {
            const d = s.baseDust[i];
            d.ang += d.speed * s.dt * 0.5;
            const R = f.botR * (2.4 + d.rad * 6.5);
            const px = f.botX + Math.cos(d.ang) * R * 1.9;
            const py = f.botY + d.y * s.h * 0.15 + Math.sin(d.ang) * R * 0.32;
            const Rr = d.sz * s.h * 1.5;
            const al = d.a * (0.55 + 0.45 * Math.sin(t * 0.7 + i)) * (0.85 + flash * 0.4);
            const g = ctx.createRadialGradient(px, py, 0, px, py, Rr);
            g.addColorStop(0, 'rgba(' + Math.round(160 + flash * 50) + ',' + Math.round(142 + flash * 48) +
                ',' + Math.round(114 + flash * 52) + ',' + al.toFixed(3) + ')');
            g.addColorStop(1, 'rgba(110,96,78,0)');
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.ellipse(px, py, Rr, Rr * 0.62, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawDebris(s) {
        const { ctx } = s;
        const flash = this.flashAmount(s);

        ctx.save();
        for (let i = 0; i < s.debris.length; i++) {
            const d = s.debris[i];
            d.ang += d.speed * s.dt * 1.5;
            d.rot += d.spin * s.dt;
            const a = this.axisAt(s, d.u);
            const rr = a.r * d.rj * 1.4;
            const px = a.x + Math.cos(d.ang) * rr;
            const py = a.y + Math.sin(d.ang) * rr * 0.30;
            const facing = 0.5 + 0.5 * Math.cos(d.ang);
            const al = 0.34 + facing * 0.62;

            ctx.save();
            ctx.translate(px, py);
            ctx.rotate(d.rot);
            // Тёмный обломок с подсвеченной гранью
            ctx.fillStyle = 'rgba(' + Math.round(16 + facing * 40 + flash * 50) + ',' +
                Math.round(14 + facing * 36 + flash * 52) + ',' + Math.round(12 + facing * 30 + flash * 58) + ',' +
                al.toFixed(3) + ')';
            ctx.fillRect(-d.len * 0.5, -d.thick * 0.5, d.len, d.thick);
            ctx.fillStyle = 'rgba(' + Math.round(190 + facing * 50 + flash * 30) + ',' +
                Math.round(174 + facing * 46 + flash * 30) + ',' + Math.round(148 + facing * 40 + flash * 32) + ',' +
                (al * 0.42).toFixed(3) + ')';
            ctx.fillRect(-d.len * 0.5, -d.thick * 0.5, d.len, Math.max(0.6, d.thick * 0.32));
            ctx.restore();
        }
        ctx.restore();
    },

    drawGrass(s) {
        const { ctx, w, h, t } = s;
        const wind = 0.5 + 0.5 * Math.sin(t * 0.55);
        // Ветер гнёт траву в сторону воронки
        const dir = -1;

        ctx.save();
        for (let i = 0; i < s.grass.length; i++) {
            const g = s.grass[i];
            const baseY = h + 2;
            const sway = Math.sin(t * 1.5 + g.phase) * 0.22 + wind * 0.42 * dir;
            const tipX = g.x + g.lean * g.h0 * 0.4 + sway * g.h0 * 0.55;
            // Силуэт травы темнее земли, но с тёплым краем от просвета
            ctx.strokeStyle = 'rgba(' + Math.round(9 + g.shade * 8) + ',' + Math.round(9 + g.shade * 7) +
                ',' + Math.round(8 + g.shade * 6) + ',0.94)';
            ctx.lineWidth = g.w;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(g.x, baseY);
            ctx.quadraticCurveTo(g.x + sway * g.h0 * 0.18, baseY - g.h0 * 0.6, tipX, baseY - g.h0);
            ctx.stroke();
        }
        ctx.restore();

        // Земля под травой
        const gd = ctx.createLinearGradient(0, h - s.h * 0.06, 0, h);
        gd.addColorStop(0, 'rgba(12,11,10,0)');
        gd.addColorStop(1, 'rgba(7,6,6,0.96)');
        ctx.fillStyle = gd;
        ctx.fillRect(0, h - s.h * 0.06, w, s.h * 0.06);
    },

    drawBolts(s) {
        const { ctx, w } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        for (let i = 0; i < s.bolts.length; i++) {
            const b = s.bolts[i];
            if (!b.active) continue;
            const p = b.life / b.maxLife;
            const a = Math.sin(p * Math.PI) * (0.55 + 0.45 * Math.sin(p * 40));

            const passes = [
                { w: 8, col: 'rgba(150,180,255,' + (a * 0.14).toFixed(3) + ')' },
                { w: 2.8, col: 'rgba(200,220,255,' + (a * 0.40).toFixed(3) + ')' },
                { w: 1.1, col: 'rgba(255,255,255,' + a.toFixed(3) + ')' }
            ];
            for (let q = 0; q < passes.length; q++) {
                ctx.beginPath();
                for (let k = 0; k < b.pts.length; k++) {
                    if (k === 0) ctx.moveTo(b.pts[k].x, b.pts[k].y);
                    else ctx.lineTo(b.pts[k].x, b.pts[k].y);
                }
                ctx.strokeStyle = passes[q].col;
                ctx.lineWidth = passes[q].w;
                ctx.stroke();
            }

            // Ответвления
            for (let k = 2; k < b.pts.length - 2; k += 3) {
                const pp = b.pts[k];
                ctx.beginPath();
                ctx.moveTo(pp.x, pp.y);
                ctx.lineTo(pp.x + (k % 2 ? 1 : -1) * w * 0.022, pp.y + s.h * 0.05);
                ctx.strokeStyle = 'rgba(214,228,255,' + (a * 0.34).toFixed(3) + ')';
                ctx.lineWidth = 1.1;
                ctx.stroke();
            }
        }
        ctx.restore();
    }
});
