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
/* Wormhole — полёт внутри изогнутого туннеля.
 *
 * Проекция честная перспективная: кольцо туннеля на расстоянии d видно
 * как эллипс радиуса f/d. Расстояния распределены логарифмически
 * (d = dMin * (dMax/dMin)^u), поэтому кольца на экране идут ровным шагом
 * и сгущаются к центру. u уменьшается со временем — кольца летят на камеру,
 * самое близкое уходит за край и возвращается далёким у точки схода.
 * Ось туннеля вдали изгибается: смещение растёт с d, поэтому вход и выход
 * не совпадают — это и делает туннель «червоточиной».
 *
 * Слои (сзади вперёд):
 *   1. фон: вертикальный градиент + две туманности
 *   2. звёздная пыль за стенками с параллаксом
 *   3. стенки на offscreen-слое половинного разрешения, растянутые с blur
 *   4. резкие кольца и продольные волокна
 *   5. стрики пыли, летящие на камеру
 *   6. яркое ядро у точки схода и виньетка
 */
SS.start({
    title: 'Wormhole',

    init(s) {
        s.rng = SS.rng(90210);

        s.low = document.createElement('canvas');
        s.low.width = Math.max(2, Math.round(s.w / 2));
        s.low.height = Math.max(2, Math.round(s.h / 2));
        s.lowCtx = s.low.getContext('2d');

        s.cx = s.w * 0.5;
        s.cy = s.h * 0.5;
        s.focal = Math.min(s.w, s.h) * 0.92;

        s.dMin = 0.52;   // у самой камеры — кольцо во весь кадр
        s.dMax = 17.0;   // точка схода
        s.ratio = s.dMax / s.dMin;

        s.rings = 56;
        s.speed = 0.055;   // долей шкалы в секунду
        s.viewTilt = 0.74; // наклон камеры: эллипсы сжаты по вертикали
        s.roll = 0.12;     // поворот кадра вокруг оси
        s.lightAngle = -2.2; // откуда падает свет на стенки

        // Стрики пыли: угол в туннеле и расстояние
        s.dust = [];
        for (let i = 0; i < 240; i++) {
            s.dust.push({
                a: s.rng() * SS.TAU,
                u: s.rng(),
                speed: 0.6 + s.rng() * 2.2,
                len: 0.010 + s.rng() * 0.028,
                w: 0.5 + s.rng() * 1.1,
                warm: s.rng() > 0.87
            });
        }

        s.stars = [];
        const n = Math.round((s.w * s.h) / 4600);
        for (let i = 0; i < n; i++) {
            s.stars.push({
                x: s.rng() * s.w,
                y: s.rng() * s.h,
                r: 0.3 + s.rng() * 1.3,
                phase: s.rng() * SS.TAU,
                sp: 0.3 + s.rng() * 1.5,
                depth: 0.3 + s.rng() * 0.7
            });
        }
    },

    frame(s) {
        const { w, h, t } = s;
        const breathe = 0.5 + 0.5 * Math.sin(t * 0.25);

        this.drawDepth(s, breathe);
        this.drawStars(s, t);
        this.buildWalls(s, t, breathe);
        this.compositeWalls(s);
        this.drawRings(s, t, breathe);
        this.drawDust(s, t);
        this.drawCore(s, breathe);
        SS.vignette(s.ctx, w, h, 0.85);
    },

    drawDepth(s, breathe) {
        const { ctx, w, h } = s;

        const bg = ctx.createLinearGradient(0, 0, w * 0.25, h);
        bg.addColorStop(0, '#040714');
        bg.addColorStop(0.40, '#070e24');
        bg.addColorStop(0.74, '#050a19');
        bg.addColorStop(1, '#02030a');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Куда смотрит туннель — туда и смещён свет
        const far = this.axis(s, s.dMax);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, far.x, far.y, Math.max(w, h) * 0.52, 'rgba(38,64,146,0.55)', 0.30 + breathe * 0.09);
        SS.glow(ctx, w * 0.16, h * 0.82, Math.max(w, h) * 0.50, 'rgba(74,36,120,0.55)', 0.22 + breathe * 0.07);
        SS.glow(ctx, w * 0.86, h * 0.14, Math.max(w, h) * 0.42, 'rgba(20,72,128,0.55)', 0.20 + breathe * 0.06);
        ctx.restore();
    },

    drawStars(s, t) {
        const { ctx } = s;
        const far = this.axis(s, s.dMax);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const tw = 0.45 + 0.55 * Math.sin(t * st.sp + st.phase);
            const a = tw * st.depth * 0.7;
            if (a < 0.03) continue;
            const px = st.x + (far.x - s.cx) * st.depth * 0.28;
            const py = st.y + (far.y - s.cy) * st.depth * 0.28;
            ctx.fillStyle = st.depth > 0.7
                ? 'rgba(208,228,255,' + a.toFixed(3) + ')'
                : 'rgba(138,170,232,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(px, py, st.r * st.depth, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /** Центр туннеля на расстоянии d. Близко — в центре кадра, вдали — уводит вбок. */
    axis(s, d) {
        const k = 1 - Math.exp(-d * 0.16);
        const ampX = s.w * (0.045 + 0.012 * Math.sin(s.t * 0.09));
        const ampY = s.h * (0.028 + 0.008 * Math.cos(s.t * 0.07));
        return {
            x: s.cx + Math.sin(d * 0.52 + s.t * 0.10) * ampX * k,
            y: s.cy + Math.cos(d * 0.41 + s.t * 0.08) * ampY * k
        };
    },

    /** Точка на кольце: расстояние d, угол a. Возвращает экранные координаты. */
    point(s, d, a) {
        const o = this.axis(s, d);
        const r = s.focal / d;
        const ang = a + s.roll + d * 0.035; // лёгкая закрутка с глубиной
        // Стенка дышит: каждая глубина искажена своей фазой шума
        const wob = 1 + 0.11 * Math.sin(ang * 3 + d * 1.7 + s.t * 0.42)
                      + 0.05 * Math.sin(ang * 5 - d * 2.4 - s.t * 0.31);
        const px = Math.cos(ang) * r * wob;
        const py = Math.sin(ang) * r * s.viewTilt * wob;
        return { x: o.x + px, y: o.y + py, r: r, ox: o.x, oy: o.y, ang: ang };
    },

    buildWalls(s, t, breathe) {
        const { lowCtx, w } = s;
        const sc = s.low.width / w;
        const N = s.rings;

        lowCtx.setTransform(1, 0, 0, 1, 0, 0);
        lowCtx.clearRect(0, 0, s.low.width, s.low.height);
        lowCtx.save();
        lowCtx.scale(sc, sc);
        lowCtx.globalCompositeOperation = 'lighter';

        // Пояса между соседними кольцами — тело стенок
        for (let i = 0; i < N; i++) {
            const u = ((i / N - t * s.speed) % 1 + 1) % 1;
            const dA = s.dMin * Math.pow(s.ratio, u);
            const dB = s.dMin * Math.pow(s.ratio, Math.min(1, u + 1.6 / N));
            const depth = u;
            const alpha = (0.15 * Math.pow(1 - depth, 1.2) + 0.018) * (0.6 + breathe * 0.8);
            if (alpha < 0.004) continue;

            const steps = 34;
            lowCtx.beginPath();
            for (let p = 0; p <= steps; p++) {
                const a = (p / steps) * SS.TAU;
                const q = this.point(s, dA, a);
                if (p === 0) lowCtx.moveTo(q.x, q.y);
                else lowCtx.lineTo(q.x, q.y);
            }
            for (let p = steps; p >= 0; p--) {
                const a = (p / steps) * SS.TAU;
                const q = this.point(s, dB, a);
                lowCtx.lineTo(q.x, q.y);
            }
            lowCtx.closePath();
            // Цвет пояса зависит от того, освещена ли эта сторона стенки
            const litWave = 0.5 + 0.5 * Math.cos(s.lightAngle - (depth * 2.2));
            lowCtx.fillStyle = SS.hsl(246 - depth * 52 + litWave * 22, 86, 30 + litWave * 26 + (1 - depth) * 14, alpha);
            lowCtx.fill();
        }

        lowCtx.restore();
    },

    compositeWalls(s) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(18 * s.quality) + 'px)';
        ctx.globalAlpha = 0.9;
        ctx.drawImage(s.low, 0, 0, s.low.width, s.low.height, 0, 0, w, h);
        ctx.filter = 'blur(' + Math.round(5 * s.quality) + 'px)';
        ctx.globalAlpha = 0.5;
        ctx.drawImage(s.low, 0, 0, s.low.width, s.low.height, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    drawRings(s, t, breathe) {
        const { ctx } = s;
        const N = s.rings;

        // Продольные волокна — прямые образующие цилиндра
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        const strands = 34;
        for (let k = 0; k < strands; k++) {
            const a0 = (k / strands) * SS.TAU;
            const bright = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(k * 2.3), 2);
            ctx.beginPath();
            for (let j = 0; j <= 24; j++) {
                const u = 0.02 + (j / 24) * 0.96;
                const d = s.dMin * Math.pow(s.ratio, u);
                const q = this.point(s, d, a0);
                if (j === 0) ctx.moveTo(q.x, q.y);
                else ctx.lineTo(q.x, q.y);
            }
            ctx.strokeStyle = 'rgba(104,158,244,' + (0.045 * bright * (0.7 + breathe * 0.6)).toFixed(3) + ')';
            ctx.lineWidth = 1.1;
            ctx.stroke();
        }
        ctx.restore();

        // Кольца
        for (let i = 0; i < N; i++) {
            const u = ((i / N - t * s.speed) % 1 + 1) % 1;
            const depth = u;
            if (depth < 0.004) continue;
            const d = s.dMin * Math.pow(s.ratio, u);
            const hue = 246 - depth * 56;
            const alpha = Math.pow(1 - depth, 1.5) * 0.82 + 0.02;
            const lw = 0.5 + Math.pow(1 - depth, 2.4) * 4.2;

            ctx.beginPath();
            const steps = 60;
            for (let p = 0; p <= steps; p++) {
                const a = (p / steps) * SS.TAU;
                const q = this.point(s, d, a);
                if (p === 0) ctx.moveTo(q.x, q.y);
                else ctx.lineTo(q.x, q.y);
            }
            ctx.closePath();
            ctx.strokeStyle = SS.hsl(hue, 84 + depth * 14, 44 + (1 - depth) * 18, Math.min(1, alpha));
            ctx.lineWidth = lw;
            ctx.stroke();

            // Освещённая дуга: стенка ловит свет с одной стороны и становится теплее
            ctx.beginPath();
            const arcFrom = s.lightAngle - 1.15;
            const arcTo = s.lightAngle + 1.15;
            for (let p = 0; p <= 22; p++) {
                const a = arcFrom + (p / 22) * (arcTo - arcFrom);
                const q = this.point(s, d, a);
                if (p === 0) ctx.moveTo(q.x, q.y);
                else ctx.lineTo(q.x, q.y);
            }
            const lit = Math.pow(1 - depth, 0.8) * 0.85;
            ctx.strokeStyle = SS.hsl(hue + 26, 92, 68, Math.min(1, lit));
            ctx.lineWidth = Math.max(0.7, lw * 1.7);
            ctx.stroke();

            // Тонкая бликующая нить по кромке кольца
            if (depth < 0.4) {
                ctx.strokeStyle = 'rgba(214,238,255,' + ((1 - depth * 2.5) * 0.30).toFixed(3) + ')';
                ctx.lineWidth = Math.max(0.7, lw * 0.8);
                ctx.stroke();
            }
        }
    },

    drawDust(s, t) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        for (let i = 0; i < s.dust.length; i++) {
            const p = s.dust[i];
            const u = ((p.u - t * s.speed * p.speed) % 1 + 1) % 1;
            const u2 = Math.min(0.999, u + p.len);
            const d1 = s.dMin * Math.pow(s.ratio, u);
            const d2 = s.dMin * Math.pow(s.ratio, u2);
            const q1 = this.point(s, d1, p.a);
            const q2 = this.point(s, d2, p.a);
            const alpha = Math.pow(1 - u, 1.2) * 0.8;
            if (alpha < 0.02) continue;
            ctx.strokeStyle = p.warm
                ? 'rgba(255,226,192,' + alpha.toFixed(3) + ')'
                : 'rgba(198,230,255,' + alpha.toFixed(3) + ')';
            ctx.lineWidth = p.w * (0.5 + (1 - u) * 2.2);
            ctx.beginPath();
            ctx.moveTo(q1.x, q1.y);
            ctx.lineTo(q2.x, q2.y);
            ctx.stroke();
        }
        ctx.restore();
    },

    drawCore(s, breathe) {
        const { ctx } = s;
        const far = this.axis(s, s.dMax);
        const R = Math.min(s.w, s.h) * 0.030;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const pulse = 0.85 + 0.15 * Math.sin(s.t * 0.52);
        SS.glow(ctx, far.x, far.y, R * 11, 'rgba(88,150,255,0.5)', 0.34 * pulse);
        SS.glow(ctx, far.x, far.y, R * 4.4, 'rgba(162,206,255,0.7)', 0.50 * pulse);
        SS.glow(ctx, far.x, far.y, R * 1.7, 'rgba(255,255,255,0.95)', 0.85 * pulse * (0.88 + breathe * 0.24));
        ctx.restore();
    }
});
