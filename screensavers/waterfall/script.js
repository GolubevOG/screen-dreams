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
/* Waterfall — водопад в каменном ущелье.
 *
 * Слои (сзади вперёд):
 *   1. небо-градиент с холодной дымкой
 *   2. световой столб сверху (offscreen ½, blur)
 *   3. дальние скалы — мягкие, приглушённые, статичный слой из init
 *   4. масса падающей воды (offscreen ½, два прохода blur)
 *   5. бассейн с отражением и кругами от удара
 *   6. ближние скалы — резкая тёмная кромка и подсветка от воды
 *   7. ближние струи-нити (батчинг по цвету, тысячи сегментов)
 *   8. пена на гребне и у основания, брызги-частицы
 *   9. туман у основания (offscreen ½, blur) и радуга в нём
 *  10. виньетка
 */
SS.start({
    title: 'Waterfall',

    init(s) {
        s.noise = SS.makeNoise(911);
        s.noise2 = SS.makeNoise(1177);
        s.random = SS.rng(20261125);

        s.cx = s.w * 0.5;
        s.crestY = s.h * 0.085;   // гребень, откуда вырывается вода
        s.poolY = s.h * 0.795;    // поверхность бассейна
        s.halfTop = s.w * 0.068;  // половина ширины потока у гребня
        s.halfBot = s.w * 0.125;  // и у бассейна

        this.buildRocks(s);
        this.paintRocks(s);

        // Половинные слои для света, воды и тумана — дешевле в 4 раза
        s.hw = Math.max(2, Math.round(s.w / 2));
        s.hh = Math.max(2, Math.round(s.h / 2));
        s.waterCanvas = makeCanvas(s.hw, s.hh);
        s.waterCtx = s.waterCanvas.getContext('2d');
        s.lightCanvas = makeCanvas(s.hw, s.hh);
        s.lightCtx = s.lightCanvas.getContext('2d');
        s.mistCanvas = makeCanvas(s.hw, s.hh);
        s.mistCtx = s.mistCanvas.getContext('2d');

        this.buildStrands(s);
        this.buildSplashes(s);

        s.ripples = [];
        s.rippleTimer = 0;

        // Пятна тумана у основания: медленно вспухают и гаснут
        s.mistPuffs = [];
        for (let i = 0; i < 16; i++) {
            s.mistPuffs.push({
                x: s.random(),
                y: s.random(),
                r: 0.10 + s.random() * 0.17,
                phase: s.random() * SS.TAU,
                speed: 0.06 + s.random() * 0.16
            });
        }
    },

    /** Половина ширины потока на высоте y: колонна расширяется книзу. */
    halfAt(s, y) {
        const p = SS.clamp((y - s.crestY) / (s.poolY - s.crestY), 0, 1);
        return SS.lerp(s.halfTop, s.halfBot, Math.pow(p, 0.62));
    },

    /* ---------------- скалы ---------------- */

    /** Профили краёв: дальняя стена за потоком и ближние скалы по бокам. */
    buildRocks(s) {
        const step = 4;
        const n = Math.ceil(s.h / step) + 2;
        s.rockStep = step;
        s.rockN = n;
        s.farL = new Float32Array(n);
        s.farR = new Float32Array(n);
        s.nearL = new Float32Array(n);
        s.nearR = new Float32Array(n);

        for (let i = 0; i < n; i++) {
            const y = i * step;
            const half = this.halfAt(s, y);

            // Медленные изломы породы + мелкая фактура кромки
            const wob = s.noise(y * 0.0030, 5.5) - 0.5;
            const wob2 = s.noise2(y * 0.013, 2.2) - 0.5;

            /* Дальняя стена. Над гребнем смыкается почти вплотную:
             * остаётся узкая щель, откуда бьёт свет и вырывается вода. */
            const aboveCrest = s.crestY - y;
            const topGap = aboveCrest > 0
                ? SS.smoothstep(aboveCrest / (s.h * 0.10)) * s.w * 0.012
                : s.w * 0.012;
            const farGap = s.w * 0.012 + topGap + (wob2 * 0.010 + wob * 0.008) * s.w;
            s.farL[i] = s.cx - half - farGap;
            s.farR[i] = s.cx + half + farGap;

            /* Ближние скалы — тёмная рама кадра: массив от края экрана
             * внутрь на 16–30 % ширины, кромка гуляет по шуму.
             * Дальняя стена видна в просвете между рамой и водой. */
            const edgeL = (0.17 + (wob + 0.5) * 0.09 + wob2 * 0.030) * s.w;
            const edgeR = (0.17 + s.noise(y * 0.0031, 9.1) * 0.09
                + s.noise2(y * 0.012, 7.7) * 0.030) * s.w;
            s.nearL[i] = edgeL;
            s.nearR[i] = s.w - edgeR;
        }
    },

    /** Статичные слои камня рисуются один раз: фактура и трещины бесплатны. */
    paintRocks(s) {
        const W = s.w;
        const H = s.h;

        /* ---- дальние скалы: мягкие, приглушённые, на полтона светлее ---- */
        const farCanvas = makeCanvas(W, H);
        const fc = farCanvas.getContext('2d');
        fc.filter = 'blur(' + Math.max(1, Math.round(W * 0.005)) + 'px)';
        this.paintRockLayer(s, fc, s.farL, s.farR, {
            deep: '#040d15',
            body: '#071420',
            rim: 'rgba(96,150,185,0.16)',
            cracks: 18,
            crackAlpha: 0.10,
            light: 0.4,
            quiet: true
        });
        fc.filter = 'none';

        /* ---- ближние скалы: почти чёрный камень, свет живёт только на кромке ---- */
        const nearCanvas = makeCanvas(W, H);
        const nc = nearCanvas.getContext('2d');
        this.paintRockLayer(s, nc, s.nearL, s.nearR, {
            deep: '#000204',
            body: '#040c14',
            rim: 'rgba(205,244,255,0.72)',
            cracks: 90,
            crackAlpha: 0.55,
            light: 1
        });

        s.rockFar = farCanvas;
        s.rockNear = nearCanvas;
    },

    paintRockLayer(s, ctx, profL, profR, st) {
        const W = s.w;
        const H = s.h;
        const step = s.rockStep;
        const n = s.rockN;

        // Камень живёт только над водой: ниже начинается чаша бассейна
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, W, s.poolY + 2);
        ctx.clip();

        for (let side = 0; side < 2; side++) {
            const left = side === 0;
            const prof = left ? profL : profR;
            const dir = left ? -1 : 1;
            const rnd = SS.rng(left ? 313 : 727);

            // Тело: чёрное у края кадра, у воды появляется холодный отсвет
            sidePolygon(ctx, prof, s, left);
            const grad = left
                ? ctx.createLinearGradient(0, 0, W * 0.20, 0)
                : ctx.createLinearGradient(W, 0, W * 0.80, 0);
            grad.addColorStop(0, st.deep);
            grad.addColorStop(0.55, st.body);
            grad.addColorStop(0.93, st.body);
            grad.addColorStop(1, 'rgba(46,96,128,' + (0.42 * st.light).toFixed(3) + ')');
            ctx.fillStyle = grad;
            ctx.fill();

            // Вертикально: верх камня светлее (свет сверху)
            sidePolygon(ctx, prof, s, left);
            const vg = ctx.createLinearGradient(0, 0, 0, H * 0.95);
            vg.addColorStop(0, 'rgba(70,110,140,' + (0.16 * st.light).toFixed(3) + ')');
            vg.addColorStop(0.45, 'rgba(0,0,0,0)');
            vg.addColorStop(1, 'rgba(0,0,0,' + (0.55 * st.light).toFixed(3) + ')');
            ctx.fillStyle = vg;
            ctx.fill();

            ctx.save();
            sidePolygon(ctx, prof, s, left);
            ctx.clip();

            /* Фактура камня: мягкая пятнистость (крупные и мелкие пятна
             * бледного света и тени) + вертикальные потёки у кромки воды.
             * Никаких длинных линий — они читаются как царапины, а не камень. */
            const blobs = Math.round(H / 5) + 60;
            for (let i = 0; i < blobs; i++) {
                const y0 = rnd() * H;
                const idx = SS.clamp(Math.round(y0 / step), 0, n - 1);
                const edgeX = prof[idx];
                const depth = Math.pow(rnd(), 1.4) * W * (st.quiet ? 0.12 : 0.30);
                const cx2 = edgeX + dir * depth;
                const near = 1 - SS.clamp(depth / (W * 0.30), 0, 1);
                const r = 10 + rnd() * (st.quiet ? 30 : 90);
                const lit = rnd();

                if (lit > 0.62) {
                    const a = (0.02 + rnd() * 0.05) * st.light * (0.25 + near * 1.5);
                    SS.glow(ctx, cx2, y0, r * 0.8, 'rgba(96,148,182,0.85)', Math.min(0.09, a));
                } else {
                    const a = (0.10 + rnd() * 0.22) * st.light;
                    ctx.fillStyle = 'rgba(0,1,3,' + Math.min(0.42, a).toFixed(3) + ')';
                    ctx.beginPath();
                    ctx.ellipse(cx2, y0, r, r * (0.5 + rnd() * 0.7), rnd() * 3.14, 0, SS.TAU);
                    ctx.fill();
                }
            }

            // Трещины — короткие изломанные шрамы внутри массива
            for (let i = 0; i < Math.round(st.cracks * 0.4); i++) {
                const x0 = prof[SS.clamp(Math.round((rnd() * H) / step), 0, n - 1)] + dir * (4 + rnd() * W * 0.12);
                const y0 = rnd() * H;
                let px = x0;
                let py = y0;
                ctx.beginPath();
                ctx.moveTo(px, py);
                const segs = 2 + Math.floor(rnd() * 3);
                for (let k = 0; k < segs; k++) {
                    px += dir * (4 + rnd() * 18);
                    py += (rnd() - 0.5) * 26;
                    ctx.lineTo(px, py);
                }
                ctx.strokeStyle = 'rgba(0,1,3,' + (st.crackAlpha * (0.3 + rnd() * 0.55)).toFixed(3) + ')';
                ctx.lineWidth = 0.8 + rnd() * 2.2;
                ctx.stroke();
            }

            // Потёки воды: вертикальные штрихи, гуще у кромки
            for (let i = 0; i < (st.quiet ? 18 : 46); i++) {
                const y0 = rnd() * H * 0.9;
                const idx = SS.clamp(Math.round(y0 / step), 0, n - 1);
                const edgeX = prof[idx];
                const depth = Math.pow(rnd(), 1.9) * W * 0.10;
                const x = edgeX + dir * depth;
                const hgt = 40 + rnd() * H * 0.4;
                const near = 1 - SS.clamp(depth / (W * 0.10), 0, 1);
                const grad2 = ctx.createLinearGradient(0, y0, 0, y0 + hgt);
                grad2.addColorStop(0, 'rgba(165,210,235,0)');
                grad2.addColorStop(0.42, 'rgba(165,210,235,' + ((0.02 + near * 0.11) * st.light).toFixed(3) + ')');
                grad2.addColorStop(1, 'rgba(165,210,235,0)');
                ctx.fillStyle = grad2;
                ctx.fillRect(x - 0.7, y0, 1.2 + rnd() * 2.2, hgt);
            }

            /* Дальняя стена: только мягкая светлая кромка, без рёбер —
             * всё, что попадает за поток, читается грязными полосами. */
            if (st.quiet) {
                ctx.save();
                sidePolygon(ctx, prof, s, left);
                ctx.clip();
                ctx.beginPath();
                for (let i = 0; i < n; i++) {
                    if (i === 0) ctx.moveTo(prof[i], i * step);
                    else ctx.lineTo(prof[i], i * step);
                }
                ctx.strokeStyle = 'rgba(110,165,200,' + (0.14 * st.light).toFixed(3) + ')';
                ctx.lineWidth = 2.2;
                ctx.stroke();
                ctx.restore();
            }

            // Мокрая полоса у самой воды: камень блестит от брызг
            const wetY = s.poolY;
            const wet = ctx.createLinearGradient(0, wetY - H * 0.22, 0, wetY);
            wet.addColorStop(0, 'rgba(130,190,220,0)');
            wet.addColorStop(0.7, 'rgba(130,190,220,' + (0.12 * st.light).toFixed(3) + ')');
            wet.addColorStop(1, 'rgba(190,235,255,' + (0.26 * st.light).toFixed(3) + ')');
            ctx.fillStyle = wet;
            ctx.fillRect(left ? 0 : W * 0.3, wetY - H * 0.22, W * 0.7, H * 0.22);

            ctx.restore();

            /* Мокрая кромка: не сплошная линия, а рваная — сегменты разной
             * яркости с пропусками. Сплошная линия читается как контур. */
            for (let i = 0; i < n - 1; i++) {
                const y = i * step;
                if (y > s.poolY) break;
                const gate = s.noise(i * 0.09, left ? 3.3 : 8.8);
                if (gate < 0.36) continue;
                const a = SS.clamp((gate - 0.36) / 0.64, 0, 1);
                ctx.beginPath();
                ctx.moveTo(prof[i], y);
                ctx.lineTo(prof[i + 1], y + step);
                ctx.strokeStyle = st.rim.replace(/[\d.]+\)$/, (a * 0.9).toFixed(3) + ')');
                ctx.lineWidth = 1.0 + a * 1.6;
                ctx.stroke();
            }
        }
        ctx.restore();
    },

    /* ---------------- частицы ---------------- */

    buildStrands(s) {
        s.strands = [];
        const total = s.w > 1100 ? 1700 : 1200;
        for (let i = 0; i < total; i++) {
            s.strands.push(this.makeStrand(s, true));
        }
        // Бакеты для батчинга: 2 оттенка × 3 градации яркости
        s.buckets = [
            { color: 'rgba(235,250,255,', alpha: 0.55 },
            { color: 'rgba(235,250,255,', alpha: 0.26 },
            { color: 'rgba(235,250,255,', alpha: 0.12 },
            { color: 'rgba(150,215,245,', alpha: 0.40 },
            { color: 'rgba(150,215,245,', alpha: 0.18 },
            { color: 'rgba(105,180,220,', alpha: 0.26 }
        ];
    },

    makeStrand(s, anywhere) {
        const u = s.random() * 2 - 1;             // -1..1 поперёк потока
        const y = anywhere
            ? s.crestY + s.random() * (s.poolY - s.crestY)
            : s.crestY - s.random() * s.h * 0.05;
        const speed = 240 + s.random() * 430;
        return {
            u: u,
            y: y,
            speed: speed,
            len: 26 + s.random() * (s.h * 0.16),
            width: 0.7 + Math.pow(s.random(), 2.2) * 3.4,
            bucket: Math.floor(s.random() * 6),
            fall: s.random() * 0.8 + 0.6
        };
    },

    buildSplashes(s) {
        s.drops = [];
        const total = s.w > 1100 ? 420 : 300;
        for (let i = 0; i < total; i++) {
            s.drops.push(this.makeDrop(s, true));
        }
    },

    makeDrop(s, anywhere) {
        return {
            x: s.cx + (s.random() - 0.5) * s.w * 0.22,
            y: anywhere ? s.poolY - s.random() * s.h * 0.35 : s.poolY - 4,
            vx: (s.random() - 0.5) * 260,
            vy: -60 - s.random() * 320,
            r: 0.8 + s.random() * 2.4,
            life: anywhere ? s.random() * 1.4 : 0.5 + s.random() * 0.9,
            max: 1.4
        };
    },

    /* ---------------- кадр ---------------- */

    frame(s) {
        const { ctx, w, h, t } = s;
        // Дыхание: яркость воды и света ходит волной 8–25 с
        const breathe = 0.86 + 0.10 * Math.sin(t * 0.24) + 0.04 * Math.sin(t * 0.101 + 1.3);

        this.drawSky(s, breathe);
        this.drawLight(s, breathe);
        ctx.drawImage(s.rockFar, 0, 0, w, h);

        this.drawPool(s, breathe);
        this.drawWater(s, breathe);
        this.drawNearRocks(s, breathe);
        this.updateStrands(s);
        this.drawStrands(s);
        this.drawFoam(s, breathe);
        this.updateDrops(s);
        this.drawDrops(s);
        this.drawMist(s, breathe);
        this.drawRainbow(s, breathe);
        this.updateRipples(s);
        this.drawRipples(s);

        SS.vignette(ctx, w, h, 0.82);
    },

    drawSky(s, breathe) {
        const { ctx, w, h } = s;

        // Светящийся туман в глубине ущелья: центр кадра светлее,
        // к краям уходит в темноту. Именно на нём читается силуэт скал.
        const g = ctx.createRadialGradient(
            w * 0.5, h * 0.42, 0,
            w * 0.5, h * 0.5, Math.max(w, h) * 0.78
        );
        g.addColorStop(0, '#20465c');
        g.addColorStop(0.24, '#163547');
        g.addColorStop(0.52, '#0b1c28');
        g.addColorStop(0.80, '#040c14');
        g.addColorStop(1, '#010509');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);

        // Свет сверху: широкий конус от щели над гребнем
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, h * 0.04, w * 0.60, 'rgba(96,178,208,0.40)', 0.34 * breathe);
        SS.glow(ctx, w * 0.5, s.poolY, w * 0.34, 'rgba(80,160,190,0.35)', 0.16 * breathe);
        ctx.restore();
    },

    /** Свет сверху: широкое пятно + несколько лучей, половинный слой. */
    drawLight(s, breathe) {
        const g = s.lightCtx;
        const hw = s.hw;
        const hh = s.hh;
        g.clearRect(0, 0, hw, hh);
        g.globalCompositeOperation = 'lighter';

        const cx = hw * 0.5;
        const grad = g.createRadialGradient(cx, -hh * 0.06, 0, cx, -hh * 0.06, hw * 0.78);
        grad.addColorStop(0, 'rgba(190,240,255,' + (0.62 * breathe).toFixed(3) + ')');
        grad.addColorStop(0.30, 'rgba(120,195,230,' + (0.26 * breathe).toFixed(3) + ')');
        grad.addColorStop(0.70, 'rgba(60,120,160,' + (0.10 * breathe).toFixed(3) + ')');
        grad.addColorStop(1, 'rgba(20,50,80,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, hw, hh);

        // Лучей немного, но каждый длинный и мягкий. Узкие у истока,
        // широкие книзу — рассеянный свет, а не столб.
        for (let i = 0; i < 9; i++) {
            const p = (i + 0.5) / 9;
            const lean = Math.sin(s.t * 0.07 + i * 1.7) * 0.06;
            const x0 = hw * (0.5 + (p - 0.5) * 0.16);
            const x1 = hw * (0.5 + (p - 0.5) * 1.15 + lean);
            const ray = g.createLinearGradient(0, 0, 0, hh * 0.9);
            const a = (0.055 + 0.045 * Math.sin(s.t * 0.31 + i * 2.3)) * breathe;
            ray.addColorStop(0, 'rgba(190,240,255,' + a.toFixed(3) + ')');
            ray.addColorStop(0.45, 'rgba(120,190,225,' + (a * 0.30).toFixed(3) + ')');
            ray.addColorStop(1, 'rgba(60,120,160,0)');
            g.fillStyle = ray;
            g.beginPath();
            g.moveTo(x0 - hw * 0.006, 0);
            g.lineTo(x0 + hw * 0.006, 0);
            g.lineTo(x1 + hw * 0.15, hh * 0.92);
            g.lineTo(x1 - hw * 0.15, hh * 0.92);
            g.closePath();
            g.fill();
        }
        g.globalCompositeOperation = 'source-over';

        const ctx = s.ctx;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(16 * s.quality) + 'px)';
        ctx.globalAlpha = 0.80;
        ctx.drawImage(s.lightCanvas, 0, 0, s.hw, s.hh, 0, 0, s.w, s.h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Масса воды: полосы и шум на половинном слое, затем два прохода blur. */
    drawWater(s, breathe) {
        const g = s.waterCtx;
        const hw = s.hw;
        const hh = s.hh;
        const t = s.t;
        const noise = s.noise;
        const sc = hh / s.h;                       // логические → половинные
        const crestY = s.crestY * sc;
        const poolY = s.poolY * sc;
        const cx = hw * 0.5;

        g.clearRect(0, 0, hw, hh);
        g.globalCompositeOperation = 'lighter';

        // Основа колонны: 46 полос, у каждой своя яркость и фаза
        const strips = 46;
        for (let i = 0; i < strips; i++) {
            const u = i / (strips - 1);            // 0..1 поперёк
            const off = (u - 0.5) * 2;             // -1..1
            const halfTop = s.halfTop * sc;
            const halfBot = s.halfBot * sc;
            const edgeFade = 1 - Math.pow(Math.abs(off), 2.4);

            const n1 = noise(u * 7.3, t * 0.55);
            const n2 = noise(u * 23 + 11, t * 1.35);
            const shimmer = 0.55 + 0.45 * Math.sin(t * 2.1 + i * 1.13) * 0.5 + n2 * 0.4;
            const a = Math.pow(edgeFade, 1.25) * (0.10 + n1 * 0.30) * shimmer * breathe;
            if (a < 0.012) continue;

            const grad = g.createLinearGradient(0, crestY, 0, poolY);
            grad.addColorStop(0, 'rgba(230,250,255,' + Math.min(1, a * 1.7).toFixed(3) + ')');
            grad.addColorStop(0.28, 'rgba(185,235,255,' + a.toFixed(3) + ')');
            grad.addColorStop(0.72, 'rgba(135,205,240,' + (a * 0.85).toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(230,250,255,' + Math.min(1, a * 1.6).toFixed(3) + ')');
            g.fillStyle = grad;

            const x = cx + off * halfBot;
            const wTop = Math.max(1, (2 * halfTop) / strips) * (0.8 + n1 * 1.5);
            const wBot = Math.max(1, (2 * halfBot) / strips) * (0.8 + n1 * 1.2);
            g.beginPath();
            g.moveTo(cx + off * halfTop - wTop * 0.5, crestY);
            g.lineTo(cx + off * halfTop + wTop * 0.5, crestY);
            g.lineTo(cx + off * halfBot + wBot * 0.5, poolY);
            g.lineTo(cx + off * halfBot - wBot * 0.5, poolY);
            g.closePath();
            g.fill();
            void x;
        }

        // Рваные светлые пятна — «клочья» воды в свободном падении
        for (let i = 0; i < 90; i++) {
            const u = noise(i * 0.37, 3.7) * 2 - 1;
            const p = (noise(i * 1.9 + t * 0.16, 7.3) + t * 0.11 * (0.3 + noise(i, 1))) % 1;
            const y = crestY + p * (poolY - crestY);
            const half = SS.lerp(s.halfTop, s.halfBot, p) * sc;
            const x = cx + u * half;
            const r = (3 + noise(i * 3.3, 1.1) * 12) * (0.5 + sc);
            const a = 0.05 + noise(i * 5.1, t * 0.6) * 0.11;
            SS.glow(g, x, y, r, 'rgba(215,245,255,0.9)', a * breathe);
        }

        g.globalCompositeOperation = 'source-over';

        const ctx = s.ctx;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        // Мягкое тело
        ctx.filter = 'blur(' + Math.round(14 * s.quality) + 'px)';
        ctx.globalAlpha = 0.62;
        ctx.drawImage(s.waterCanvas, 0, 0, hw, hh, 0, 0, s.w, s.h);
        // Плотное ядро
        ctx.filter = 'blur(' + Math.round(4 * s.quality) + 'px)';
        ctx.globalAlpha = 0.46;
        ctx.drawImage(s.waterCanvas, 0, 0, hw, hh, 0, 0, s.w, s.h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    drawPool(s, breathe) {
        const { ctx, w, h, t } = s;
        const top = s.poolY;

        const g = ctx.createLinearGradient(0, top, 0, h);
        g.addColorStop(0, '#1a4a60');
        g.addColorStop(0.14, '#0e3048');
        g.addColorStop(0.5, '#071a2b');
        g.addColorStop(1, '#020a12');
        ctx.fillStyle = g;
        ctx.fillRect(0, top, w, h - top);

        // Отражение колонны: размытые вертикальные полосы у точки удара
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 26; i++) {
            const u = (i / 25 - 0.5) * 2;
            const n = s.noise2(i * 0.6, t * 0.5);
            const half = s.halfBot * (1 + (s.h - top) / (s.h * 2.6));
            const x = s.cx + u * half;
            const colH = (h - top) * (0.35 + n * 0.7);
            const a = (0.05 + n * 0.09) * (1 - Math.abs(u) * 0.7) * breathe;
            if (a < 0.008) continue;
            const grad = ctx.createLinearGradient(0, top, 0, top + colH);
            grad.addColorStop(0, 'rgba(170,230,250,' + a.toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(70,150,190,0)');
            ctx.fillStyle = grad;
            ctx.fillRect(x - 3 - n * 5, top, 6 + n * 10, colH);
        }
        ctx.restore();
    },

    /** Ближние скалы + дышащая подсветка кромки от воды. */
    drawNearRocks(s, breathe) {
        const { ctx, w, h } = s;
        ctx.drawImage(s.rockNear, 0, 0, w, h);

        const step = s.rockStep;
        const n = s.rockN;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(2 * s.quality) + 'px)';

        for (let side = 0; side < 2; side++) {
            const prof = side === 0 ? s.nearL : s.nearR;
            ctx.beginPath();
            for (let i = 0; i < n; i++) {
                const y = i * step;
                if (y > s.poolY + s.h * 0.02) break;
                if (i === 0) ctx.moveTo(prof[i], y);
                else ctx.lineTo(prof[i], y);
            }
            ctx.strokeStyle = 'rgba(150,215,240,' + (0.22 * breathe).toFixed(3) + ')';
            ctx.lineWidth = 1.8;
            ctx.stroke();
        }
        ctx.filter = 'none';
        ctx.restore();
    },

    updateStrands(s) {
        const { t, dt } = s;
        const crest = s.crestY;
        const pool = s.poolY;

        for (let i = 0; i < s.strands.length; i++) {
            const st = s.strands[i];
            // Ускорение свободного падения: чем ниже, тем быстрее
            const p = SS.clamp((st.y - crest) / (pool - crest), 0, 1);
            st.y += st.speed * (0.55 + p * 1.25) * st.fall * dt;
            if (st.y > pool + 4) {
                s.strands[i] = this.makeStrand(s, false);
                continue;
            }
            // Лёгкое покачивание нити в полёте
            st.drift = Math.sin(t * 1.3 + i * 0.7) * 0.006;
        }
    },

    drawStrands(s) {
        const { ctx, t } = s;
        const crest = s.crestY;
        const pool = s.poolY;

        for (let b = 0; b < s.buckets.length; b++) {
            const bucket = s.buckets[b];
            ctx.beginPath();
            for (let i = b; i < s.strands.length; i += s.buckets.length) {
                const st = s.strands[i];
                // Нить живёт только ниже гребня: над ним ничего не летит
                if (st.y < crest) continue;
                const yEnd = Math.min(st.y, pool);
                const p = SS.clamp((yEnd - crest) / (pool - crest), 0, 1);
                const half = this.halfAt(s, yEnd);
                const x = s.cx + (st.u + st.drift) * half;
                const len = st.len * (0.6 + p * 0.9);
                const yStart = Math.max(crest, yEnd - len);
                if (yStart >= yEnd) continue;
                ctx.moveTo(x, yStart);
                ctx.lineTo(x, yEnd);
            }
            ctx.strokeStyle = bucket.color + bucket.alpha.toFixed(3) + ')';
            ctx.lineWidth = 1.15;
            ctx.stroke();
        }

        // Несколько совсем толстых ярких прядей — читаемость силуэта
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 22; i++) {
            const u = (i / 21 - 0.5) * 1.7 + Math.sin(t * 0.4 + i) * 0.03;
            const x0 = s.cx + u * s.halfTop;
            const x1 = s.cx + u * s.halfBot;
            const grad = ctx.createLinearGradient(0, crest, 0, pool);
            grad.addColorStop(0, 'rgba(245,253,255,0.42)');
            grad.addColorStop(0.4, 'rgba(215,245,255,0.20)');
            grad.addColorStop(1, 'rgba(190,235,255,0.10)');
            ctx.strokeStyle = grad;
            ctx.lineWidth = 1.6 + (i % 4);
            ctx.beginPath();
            ctx.moveTo(x0, crest);
            ctx.bezierCurveTo(
                x0 + Math.sin(t * 0.9 + i) * s.w * 0.004, crest + (pool - crest) * 0.4,
                x1 - Math.sin(t * 1.1 + i * 2) * s.w * 0.004, crest + (pool - crest) * 0.75,
                x1, pool
            );
            ctx.stroke();
        }
        ctx.restore();
    },

    /** Пена: гребень (вода вырывается) и основание (удар о бассейн). */
    drawFoam(s, breathe) {
        const { ctx, w, h, t } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        // Гребень — плотное белое облако с рваной кромкой
        const crest = s.crestY;
        for (let i = 0; i < 46; i++) {
            const u = (i / 45 - 0.5) * 2;
            const n = s.noise(i * 0.9, t * 0.85);
            const half = s.halfTop * (0.75 + n * 0.55);
            const x = s.cx + u * half;
            const y = crest + Math.sin(t * 1.6 + i * 0.8) * 3 + n * 6;
            const r = 12 + n * 26;
            SS.glow(ctx, x, y, r, 'rgba(240,252,255,0.9)', (0.10 + n * 0.16) * breathe);
        }
        // Светлая линия среза воды на гребне
        ctx.fillStyle = 'rgba(255,255,255,' + (0.24 * breathe).toFixed(3) + ')';
        ctx.fillRect(s.cx - s.halfTop * 0.9, crest - 2, s.halfTop * 1.8, 2.2);

        // Основание — пена шириной с расширенный поток
        const pool = s.poolY;
        for (let i = 0; i < 90; i++) {
            const u = (i / 89 - 0.5) * 2;
            const n = s.noise2(i * 0.7, t * 0.9 + 5);
            const half = s.halfBot * (1.05 + n * 0.75);
            const x = s.cx + u * half * (0.4 + n * 0.9);
            const y = pool - 6 + n * 16;
            const r = (10 + n * 30) * (0.7 + breathe * 0.5);
            SS.glow(ctx, x, y, r, 'rgba(235,250,255,0.85)', 0.055 + n * 0.11);
        }
        ctx.restore();
    },

    updateDrops(s) {
        const { dt, h } = s;
        const grav = 900;
        for (let i = 0; i < s.drops.length; i++) {
            const d = s.drops[i];
            d.life -= dt;
            if (d.life <= 0 || d.y > s.poolY + 10) {
                s.drops[i] = this.makeDrop(s, false);
                continue;
            }
            d.vy += grav * dt;
            d.x += d.vx * dt;
            d.y += d.vy * dt;
        }
    },

    drawDrops(s) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.drops.length; i++) {
            const d = s.drops[i];
            const a = SS.clamp(d.life / 0.85, 0, 1) * 0.8;
            if (a < 0.02) continue;
            ctx.fillStyle = 'rgba(232,248,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(d.x, d.y, d.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /** Туман у основания: пятна на половинном слое, растянутые с blur. */
    drawMist(s, breathe) {
        const g = s.mistCtx;
        const hw = s.hw;
        const hh = s.hh;
        g.clearRect(0, 0, hw, hh);
        g.globalCompositeOperation = 'lighter';

        const baseY = (s.poolY + s.h * 0.03) * (hh / s.h);
        for (let i = 0; i < s.mistPuffs.length; i++) {
            const p = s.mistPuffs[i];
            const pulse = 0.5 + 0.5 * Math.sin(s.t * p.speed + p.phase);
            const x = (p.x * 0.8 + 0.1) * hw;
            const y = baseY + (p.y - 0.5) * hh * 0.16;
            const r = (p.r + pulse * 0.05) * hw * 1.5;
            SS.glow(g, x, y, r, 'rgba(200,235,250,0.75)', (0.05 + pulse * 0.09) * breathe);
        }
        g.globalCompositeOperation = 'source-over';

        const ctx = s.ctx;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(24 * s.quality) + 'px)';
        ctx.globalAlpha = 0.85;
        ctx.drawImage(s.mistCanvas, 0, 0, hw, hh, 0, 0, s.w, s.h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Радуга в брызгах: узкая спектральная дуга над точкой удара. */
    drawRainbow(s, breathe) {
        const { ctx } = s;
        const R = Math.min(s.w, s.h) * 0.335;
        const cy = s.poolY + R * 0.22;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(5 * s.quality) + 'px)';
        const bands = 11;
        for (let i = 0; i < bands; i++) {
            const hue = 358 - i * 28;              // внешний красный → внутренний фиолетовый
            const rr = R - i * (R * 0.058);
            ctx.beginPath();
            ctx.arc(s.cx, cy, rr, Math.PI * 1.06, Math.PI * 1.94);
            ctx.strokeStyle = 'hsla(' + hue + ',95%,64%,' + (0.20 * breathe).toFixed(3) + ')';
            ctx.lineWidth = Math.max(2.5, R * 0.050);
            ctx.stroke();
        }
        ctx.filter = 'none';
        ctx.restore();
    },

    updateRipples(s) {
        s.rippleTimer -= s.dt;
        if (s.rippleTimer <= 0) {
            s.rippleTimer = 0.16 + s.random() * 0.22;
            s.ripples.push({
                x: s.cx + (s.random() - 0.5) * s.halfBot * 2.1,
                y: s.poolY + 6 + s.random() * s.h * 0.10,
                r: 2 + s.random() * 6,
                w: 0.9 + s.random() * 1.6,
                life: 1
            });
        }
        for (let i = s.ripples.length - 1; i >= 0; i--) {
            const rp = s.ripples[i];
            rp.r += (26 + rp.r * 1.4) * s.dt;
            rp.life -= s.dt * 0.42;
            if (rp.life <= 0) s.ripples.splice(i, 1);
        }
    },

    drawRipples(s) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.ripples.length; i++) {
            const rp = s.ripples[i];
            const a = Math.max(0, rp.life) * 0.20;
            if (a < 0.01) continue;
            ctx.beginPath();
            ctx.ellipse(rp.x, rp.y, rp.r, rp.r * 0.26, 0, 0, SS.TAU);
            ctx.strokeStyle = 'rgba(190,235,250,' + a.toFixed(3) + ')';
            ctx.lineWidth = rp.w;
            ctx.stroke();
        }
        ctx.restore();
    }
});

/* ------------------------------------------------------------------ */
/* Вспомогательное                                                     */
/* ------------------------------------------------------------------ */

function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(2, w);
    c.height = Math.max(2, h);
    return c;
}

/** Полигон скалы: от внешнего края кадра по профилю и обратно. */
function sidePolygon(ctx, prof, s, left) {
    const W = s.w;
    const H = s.h;
    const step = s.rockStep;
    const n = s.rockN;

    ctx.beginPath();
    if (left) {
        ctx.moveTo(-40, -40);
        for (let i = 0; i < n; i++) ctx.lineTo(prof[i], i * step);
        ctx.lineTo(-40, H + 40);
    } else {
        ctx.moveTo(W + 40, -40);
        for (let i = 0; i < n; i++) ctx.lineTo(prof[i], i * step);
        ctx.lineTo(W + 40, H + 40);
    }
    ctx.closePath();
}
