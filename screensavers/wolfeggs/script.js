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



/* Wolf & Eggs — электронная игра «Ну, погоди!» на ЖК-экране.
 *
 * Слои: серо-зелёный ЖК-экран → тёмные жидкокристаллические сегменты →
 * верхняя строка с цифровым временем → четыре жёлоба с курами → яйца,
 * катящиеся вниз → волк, который бегает за ними по четырём позициям →
 * счёт и подписи режимов.
 *
 * Приём советской электроники: никакого свечения и градиентов. Только
 * тёмно-серые сегменты на мутно-зелёном поле, как в игре «Электроника
 * ИМ-02». Волк не картинка, а набор прямоугольников, и его «бег» — это
 * перескок между четырьмя позициями, как в той самой игре.
 */
SS.start({
    title: 'Wolf & Eggs',

    init(s) {
        s.rand = SS.rng(1984);

        /* Волк: индекс позиции 0..3 и дробный сдвиг для плавности */
        s.wolfPos = 1;
        s.wolfVisual = 1;
        s.laneTarget = 1;

        /* Яйца: у каждого свой жёлоб, y от 0 до 1 и скорость */
        s.eggs = [];
        s.spawn = 0;

        /* Счёт: пойманные и пропущенные */
        s.caught = 0;
        s.missed = 0;

        /* Курсор выбора жёлоба у волка — ближайшее яйцо */
        s.look = 0;
    },

    layout(s) {
        const pad = Math.min(s.w, s.h) * 0.06;
        s.screenX = pad;
        s.screenY = pad;
        s.screenW = s.w - pad * 2;
        s.screenH = s.h - pad * 2;

        /* Верхняя строка времени занимает ~18% высоты */
        s.clockH = s.screenH * 0.19;
        s.fieldY = s.screenY + s.clockH + s.screenH * 0.03;
        s.fieldH = s.screenY + s.screenH - s.fieldY - s.screenH * 0.10;

        /* Четыре жёлоба */
        s.lanes = 4;
        s.laneGap = s.screenW * 0.02;
        s.laneW = (s.screenW - s.laneGap * (s.lanes + 1)) / s.lanes;
        s.laneX = (i) => s.screenX + s.laneGap + i * (s.laneW + s.laneGap);
        s.laneCx = (i) => s.laneX(i) + s.laneW * 0.5;

        /* Волк внизу: высота его фигуры */
        s.wolfH = s.fieldH * 0.30;
        s.wolfY = s.fieldY + s.fieldH - s.wolfH;
        s.eggR = s.laneW * 0.105;
    },

    frame(s) {
        const { ctx, w, h } = s;
        this.layout(s);

        const now = new Date();
        const hh = String(now.getHours()).padStart(2, '0');
        const mm = String(now.getMinutes()).padStart(2, '0');
        const ss = String(now.getSeconds()).padStart(2, '0');

        this.drawScreen(s);
        this.drawClockRow(s, hh, mm, ss);
        this.updateGame(s);
        this.drawHens(s);
        this.drawEggs(s);
        this.drawWolf(s);
        this.drawHud(s, hh, mm, ss);

        SS.vignette(ctx, w, h, 0.35, 'rgba(20,24,16,0.5)');
    },

    /* ------------------------------------------------------------------ */
    /* ЖК-поле                                                             */
    /* ------------------------------------------------------------------ */

    /** Мутно-зелёный экран с лёгкими пятнами и грязцой по краям. */
    drawScreen(s) {
        const { ctx } = s;
        const x = s.screenX;
        const y = s.screenY;
        const w = s.screenW;
        const h = s.screenH;

        /* Подсветка ЖК: чуть светлее в центре */
        const g = ctx.createLinearGradient(x, y, x, y + h);
        g.addColorStop(0, '#b6c2a2');
        g.addColorStop(0.4, '#a4b390');
        g.addColorStop(1, '#8d9d7a');
        ctx.fillStyle = g;
        this.roundRect(ctx, x, y, w, h, h * 0.02);
        ctx.fill();

        /* Пятна на подложке */
        ctx.fillStyle = 'rgba(70,84,58,0.045)';
        for (let i = 0; i < 26; i++) {
            const px = x + s.rand() * w;
            const py = y + s.rand() * h;
            ctx.beginPath();
            ctx.arc(px, py, 8 + s.rand() * 40, 0, SS.TAU);
            ctx.fill();
        }

        /* Внутренняя рамка корпуса */
        ctx.strokeStyle = 'rgba(40,50,32,0.35)';
        ctx.lineWidth = Math.max(2, h * 0.006);
        this.roundRect(ctx, x, y, w, h, h * 0.02);
        ctx.stroke();
    },

    /** Верхняя строка: время семисегментным ЖК-шрифтом. */
    drawClockRow(s, hh, mm, ss) {
        const { ctx } = s;
        const y = s.screenY + s.screenH * 0.015;
        const digH = s.clockH * 0.88;
        const digW = digH * 0.60;
        const gap = digW * 0.26;
        const colonW = digW * 0.36;
        const total = 6 * digW + 5 * gap + 2 * colonW;
        let x = s.screenX + (s.screenW - total) * 0.5;
        const cy = y + digH * 0.5;

        const chars = [hh[0], hh[1], ':', mm[0], mm[1], ':', ss[0], ss[1]];
        for (let i = 0; i < chars.length; i++) {
            if (chars[i] === ':') {
                this.lcdColon(s, x + colonW * 0.5, cy, digH, s.t);
                x += colonW + gap;
            } else {
                this.lcdDigit(s, x, y, digW, digH, chars[i]);
                x += digW + gap;
            }
        }
    },

    /** Семисегментная цифра в ЖК-стиле: сегменты — тёмные скруглённые полосы. */
    lcdDigit(s, x, y, dw, dh, char) {
        const { ctx } = s;
        const map = this.SEGS[Number(char)];
        const th = dh * 0.115;
        const inset = th * 0.34;

        const segs = [
            [x + inset + th * 0.6, y + inset, dw - inset * 2 - th * 1.2, th, 'h'],
            [x + dw - inset - th, y + inset + th * 0.6, dh * 0.5 - th - inset, th, 'v'],
            [x + dw - inset - th, y + dh * 0.5 + th * 0.4, dh * 0.5 - th - inset, th, 'v'],
            [x + inset + th * 0.6, y + dh - inset - th, dw - inset * 2 - th * 1.2, th, 'h'],
            [x + inset, y + dh * 0.5 + th * 0.4, dh * 0.5 - th - inset, th, 'v'],
            [x + inset, y + inset + th * 0.6, dh * 0.5 - th - inset, th, 'v'],
            [x + inset + th * 0.6, y + dh * 0.5 - th * 0.5, dw - inset * 2 - th * 1.2, th, 'h']
        ];

        for (let k = 0; k < 7; k++) {
            this.lcdSeg(ctx, segs[k], map[k] === 1, th);
        }
    },

    /** Один ЖК-сегмент: если включён — плотный графит, если нет — еле заметен. */
    lcdSeg(ctx, sd, on, th) {
        const [sx, sy, sw, sh, dir] = sd;
        const r = sh * 0.45;
        let x1, y1, x2, y2;
        if (dir === 'h') {
            x1 = sx + r; y1 = sy + r; x2 = sx + sw - r; y2 = sy + r;
        } else {
            x1 = sx + r; y1 = sy; x2 = sx + r; y2 = sy + sw;
        }
        ctx.strokeStyle = on ? 'rgba(38,46,32,0.92)' : 'rgba(70,84,58,0.10)';
        ctx.lineWidth = sh * (on ? 0.92 : 0.8);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
    },

    lcdColon(s, x, cy, dh, t) {
        const { ctx } = s;
        /* Точки двоеточия мигают раз в секунду — как в настоящей игре */
        const on = Math.sin(t * Math.PI) > -0.35;
        ctx.fillStyle = on ? 'rgba(38,46,32,0.92)' : 'rgba(70,84,58,0.10)';
        const r = dh * 0.055;
        for (const fy of [-0.16, 0.16]) {
            ctx.beginPath();
            ctx.arc(x, cy + dh * fy, r, 0, SS.TAU);
            ctx.fill();
        }
    },

    /* ------------------------------------------------------------------ */
    /* Игра                                                                */
    /* ------------------------------------------------------------------ */

    updateGame(s) {
        const dt = s.dt;

        /* Раз в ~0.85 секунды в случайном жёлобе появляется яйцо */
        s.spawn -= dt;
        if (s.spawn <= 0) {
            s.spawn = 0.72 + s.rand() * 0.5;
            const lane = Math.floor(s.rand() * 4);
            s.eggs.push({ lane: lane, y: -0.1, v: 0.34 + s.rand() * 0.16, spin: 0 });
        }

        /* Волк смотрит на ближайшее к земле яйцо */
        let best = -1;
        let bestY = -1;
        for (const e of s.eggs) {
            if (e.dead) continue;
            if (e.y > bestY) { bestY = e.y; best = e.lane; }
        }
        if (best >= 0) s.laneTarget = best;

        /* Бег волка: плавное скольжение к целевому жёлобу */
        s.wolfVisual += (s.laneTarget - s.wolfVisual) * Math.min(1, dt * 7);

        /* Падение яиц и поимка */
        for (const e of s.eggs) {
            if (e.dead) continue;
            e.y += e.v * dt;
            e.spin += dt * 4;
            /* Дошло до уровня волка */
            if (e.y > 0.86) {
                const wolfLane = Math.round(s.wolfVisual);
                if (wolfLane === e.lane) {
                    e.dead = true;
                    s.caught++;
                } else if (e.y > 1.02) {
                    e.dead = true;
                    s.missed++;
                }
            }
        }
        /* Убираем мёртвые яйца */
        if (s.eggs.length > 40) s.eggs = s.eggs.filter((e) => !e.dead);
        else {
            for (let i = s.eggs.length - 1; i >= 0; i--) if (s.eggs[i].dead) s.eggs.splice(i, 1);
        }
    },

    /** Куры вверху жёлобов: силуэт с гребешком, клювом и хвостом. */
    drawHens(s) {
        const { ctx } = s;
        const henH = s.fieldH * 0.16;
        const col = 'rgba(40,48,34,0.82)';
        for (let i = 0; i < s.lanes; i++) {
            const cx = s.laneCx(i);
            const y = s.fieldY + henH * 0.10;
            const bw = s.laneW * 0.52;

            ctx.fillStyle = col;

            /* Тело: овал, посаженный чуть наклонно */
            ctx.beginPath();
            ctx.ellipse(cx - bw * 0.06, y + henH * 0.58, bw * 0.44, henH * 0.30, -0.16, 0, SS.TAU);
            ctx.fill();

            /* Шея и голова: поднимаются вправо */
            ctx.beginPath();
            ctx.moveTo(cx + bw * 0.10, y + henH * 0.44);
            ctx.quadraticCurveTo(cx + bw * 0.30, y + henH * 0.24, cx + bw * 0.28, y + henH * 0.14);
            ctx.lineTo(cx + bw * 0.13, y + henH * 0.30);
            ctx.closePath();
            ctx.fill();
            ctx.beginPath();
            ctx.arc(cx + bw * 0.26, y + henH * 0.14, henH * 0.13, 0, SS.TAU);
            ctx.fill();

            /* Гребень: три зубца */
            ctx.beginPath();
            ctx.moveTo(cx + bw * 0.16, y + henH * 0.06);
            ctx.lineTo(cx + bw * 0.18, y - henH * 0.08);
            ctx.lineTo(cx + bw * 0.23, y + henH * 0.00);
            ctx.lineTo(cx + bw * 0.27, y - henH * 0.10);
            ctx.lineTo(cx + bw * 0.31, y + henH * 0.02);
            ctx.lineTo(cx + bw * 0.35, y - henH * 0.05);
            ctx.lineTo(cx + bw * 0.38, y + henH * 0.08);
            ctx.closePath();
            ctx.fill();

            /* Клюв */
            ctx.beginPath();
            ctx.moveTo(cx + bw * 0.36, y + henH * 0.12);
            ctx.lineTo(cx + bw * 0.48, y + henH * 0.17);
            ctx.lineTo(cx + bw * 0.36, y + henH * 0.21);
            ctx.closePath();
            ctx.fill();

            /* Хвост: три пера торчком влево-вверх */
            for (let f = 0; f < 3; f++) {
                const a = -2.35 + f * 0.22;
                ctx.beginPath();
                ctx.moveTo(cx - bw * 0.40, y + henH * 0.52);
                ctx.lineTo(cx - bw * 0.40 + Math.cos(a) * bw * 0.46, y + henH * 0.52 + Math.sin(a) * bw * 0.38);
                ctx.lineTo(cx - bw * 0.40 + Math.cos(a + 0.16) * bw * 0.40, y + henH * 0.52 + Math.sin(a + 0.16) * bw * 0.34);
                ctx.closePath();
                ctx.fill();
            }

            /* Лапки */
            ctx.fillRect(cx - bw * 0.16, y + henH * 0.84, bw * 0.05, henH * 0.12);
            ctx.fillRect(cx + bw * 0.06, y + henH * 0.84, bw * 0.05, henH * 0.12);
            ctx.fillRect(cx - bw * 0.20, y + henH * 0.94, bw * 0.14, henH * 0.04);
            ctx.fillRect(cx + bw * 0.02, y + henH * 0.94, bw * 0.14, henH * 0.04);

            /* Глаз — светлая выключенная точка */
            ctx.fillStyle = 'rgba(150,168,132,0.55)';
            ctx.beginPath();
            ctx.arc(cx + bw * 0.30, y + henH * 0.11, henH * 0.022, 0, SS.TAU);
            ctx.fill();
        }
    },

    /** Яйца: тёмный ЖК-овал с бликом-сегментом. */
    drawEggs(s) {
        const { ctx } = s;
        /* Старт ниже уровня кур: иначе первое яйцо появляется прямо на птице */
        const top = s.fieldY + s.fieldH * 0.30;
        const bot = s.fieldY + s.fieldH * 0.90;
        for (const e of s.eggs) {
            if (e.dead) continue;
            const y = top + (bot - top) * e.y;
            const x = s.laneCx(e.lane);
            const r = s.eggR;
            ctx.save();
            ctx.translate(x, y);
            ctx.rotate(Math.sin(e.spin) * 0.12);
            ctx.fillStyle = 'rgba(38,46,32,0.90)';
            ctx.beginPath();
            ctx.ellipse(0, 0, r * 0.85, r * 1.12, 0, 0, SS.TAU);
            ctx.fill();
            /* ЖК-блик: светлая выключенная точка */
            ctx.fillStyle = 'rgba(150,168,132,0.55)';
            ctx.beginPath();
            ctx.ellipse(-r * 0.24, -r * 0.30, r * 0.22, r * 0.30, -0.4, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }
    },

    /** Волк: узнаваемый силуэт с вытянутой мордой, ушами и корзиной. */
    drawWolf(s) {
        const { ctx } = s;
        const laneX = s.laneCx(0) + (s.laneCx(1) - s.laneCx(0)) * s.wolfVisual;
        const baseY = s.wolfY + s.wolfH;
        const H = s.wolfH;
        const W = s.laneW * 0.62;
        const col = 'rgba(32,40,26,0.95)';

        ctx.save();
        ctx.translate(laneX, baseY);
        ctx.fillStyle = col;

        /* Ноги: две короткие стойки с лапами */
        const legH = H * 0.26;
        ctx.fillRect(-W * 0.30, -legH, W * 0.13, legH);
        ctx.fillRect(W * 0.17, -legH, W * 0.13, legH);
        ctx.fillRect(-W * 0.38, -legH * 0.14, W * 0.26, legH * 0.14);
        ctx.fillRect(W * 0.10, -legH * 0.14, W * 0.26, legH * 0.14);

        /* Туловище: трапеция, шире снизу */
        const bodyTop = -legH - H * 0.34;
        ctx.beginPath();
        ctx.moveTo(-W * 0.26, bodyTop);
        ctx.lineTo(W * 0.26, bodyTop);
        ctx.lineTo(W * 0.34, -legH);
        ctx.lineTo(-W * 0.34, -legH);
        ctx.closePath();
        ctx.fill();

        /* Руки с корзиной перед собой */
        ctx.fillRect(-W * 0.48, bodyTop + H * 0.10, W * 0.20, H * 0.05);
        ctx.fillRect(W * 0.28, bodyTop + H * 0.10, W * 0.20, H * 0.05);
        /* Корзина */
        ctx.beginPath();
        ctx.moveTo(-W * 0.46, bodyTop + H * 0.13);
        ctx.lineTo(W * 0.46, bodyTop + H * 0.13);
        ctx.lineTo(W * 0.36, bodyTop + H * 0.30);
        ctx.lineTo(-W * 0.36, bodyTop + H * 0.30);
        ctx.closePath();
        ctx.fill();
        /* Прутья корзины светлыми полосками */
        ctx.fillStyle = 'rgba(150,168,132,0.28)';
        for (let i = 0; i < 5; i++) {
            const bx = -W * 0.38 + i * W * 0.19;
            ctx.fillRect(bx, bodyTop + H * 0.14, W * 0.03, H * 0.15);
        }
        ctx.fillStyle = col;

        /* Голова: крупная, посажена на широкую шею */
        const headCy = bodyTop - H * 0.04;
        ctx.beginPath();
        ctx.ellipse(0, headCy, W * 0.30, H * 0.17, 0, 0, SS.TAU);
        ctx.fill();

        /* Уши: высокие треугольники */
        ctx.beginPath();
        ctx.moveTo(-W * 0.26, headCy - H * 0.06);
        ctx.lineTo(-W * 0.20, headCy - H * 0.30);
        ctx.lineTo(-W * 0.04, headCy - H * 0.12);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(W * 0.04, headCy - H * 0.12);
        ctx.lineTo(W * 0.20, headCy - H * 0.30);
        ctx.lineTo(W * 0.26, headCy - H * 0.06);
        ctx.closePath();
        ctx.fill();

        /* Морда: вытянута вбок и вниз, с приоткрытой пастью */
        ctx.beginPath();
        ctx.moveTo(W * 0.16, headCy - H * 0.06);
        ctx.lineTo(W * 0.54, headCy + H * 0.02);
        ctx.lineTo(W * 0.50, headCy + H * 0.07);
        ctx.lineTo(W * 0.30, headCy + H * 0.08);
        ctx.lineTo(W * 0.16, headCy + H * 0.10);
        ctx.closePath();
        ctx.fill();

        /* Зубы: два светлых треугольника в пасти */
        ctx.fillStyle = 'rgba(170,186,150,0.75)';
        ctx.beginPath();
        ctx.moveTo(W * 0.32, headCy + H * 0.04);
        ctx.lineTo(W * 0.36, headCy + H * 0.10);
        ctx.lineTo(W * 0.40, headCy + H * 0.04);
        ctx.closePath();
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(W * 0.42, headCy + H * 0.04);
        ctx.lineTo(W * 0.46, headCy + H * 0.10);
        ctx.lineTo(W * 0.50, headCy + H * 0.04);
        ctx.closePath();
        ctx.fill();

        /* Глаз: выключенный сегмент (светлое пятно) */
        ctx.fillStyle = 'rgba(160,178,140,0.85)';
        ctx.beginPath();
        ctx.ellipse(W * 0.08, headCy - H * 0.05, W * 0.045, H * 0.028, 0, 0, SS.TAU);
        ctx.fill();

        ctx.restore();
    },

    /* ------------------------------------------------------------------ */
    /* Подписи                                                             */
    /* ------------------------------------------------------------------ */

    drawHud(s, hh, mm, ss) {
        const { ctx } = s;
        const y = s.screenY + s.screenH * 0.985;
        const fs = Math.max(8, s.screenH * 0.028);
        ctx.textBaseline = 'middle';
        ctx.font = fs.toFixed(1) + 'px ui-monospace, monospace';

        /* Слева: режим игры и счёт */
        ctx.textAlign = 'left';
        ctx.fillStyle = 'rgba(38,46,32,0.62)';
        ctx.fillText('ИГРА', s.screenX + s.screenW * 0.02, y);
        ctx.fillText('СЧЁТ ' + String(s.caught).padStart(2, '0') + ' : ' + String(s.missed).padStart(2, '0'),
            s.screenX + s.screenW * 0.14, y);

        /* Справа: дата и подпись модели */
        ctx.textAlign = 'right';
        ctx.fillStyle = 'rgba(38,46,32,0.45)';
        const dd = String(new Date().getDate()).padStart(2, '0');
        const mo = String(new Date().getMonth() + 1).padStart(2, '0');
        ctx.fillText('ЭЛЕКТРОНИКА ИМ-02 · ' + dd + '.' + mo, s.screenX + s.screenW * 0.98, y);
    },

    /* Семисегментная карта цифр */
    SEGS: [
        [1, 1, 1, 1, 1, 1, 0],
        [0, 1, 1, 0, 0, 0, 0],
        [1, 1, 0, 1, 1, 0, 1],
        [1, 1, 1, 1, 0, 0, 1],
        [0, 1, 1, 0, 0, 1, 1],
        [1, 0, 1, 1, 0, 1, 1],
        [1, 0, 1, 1, 1, 1, 1],
        [1, 1, 1, 0, 0, 0, 0],
        [1, 1, 1, 1, 1, 1, 1],
        [1, 1, 1, 1, 0, 1, 1]
    ],

    roundRect(ctx, x, y, w, h, r) {
        const rr = Math.min(r, Math.abs(w) * 0.5, Math.abs(h) * 0.5);
        ctx.beginPath();
        ctx.moveTo(x + rr, y);
        ctx.arcTo(x + w, y, x + w, y + h, rr);
        ctx.arcTo(x + w, y + h, x, y + h, rr);
        ctx.arcTo(x, y + h, x, y, rr);
        ctx.arcTo(x, y, x + w, y, rr);
        ctx.closePath();
    }
});
