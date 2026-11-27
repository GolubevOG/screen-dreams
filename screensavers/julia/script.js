/* Julia — фрактал Жюлиа с медленно меняющимся параметром c.
 *
 * Параметр c не гуляет случайно, а плавно перетекает между «красивыми»
 * точками комплексной плоскости (диск Зигеля, дендрит, спираль, кролик).
 * Каждая пара форм морфит друг в друга через smoothstep, поэтому картинка
 * меняется непрерывно: облако → спиральные рукава → дендрит → пыль → облако.
 *
 * Расчёт z ← z² + c на сетке ~460×260 в ImageData, построчно с бюджетом
 * итераций. Пока новый буфер считается, на экран идёт предыдущий.
 *
 * Слои: тёмный фон → тело фрактала → размытое свечение → зерно → виньетка.
 */
SS.start({
    title: 'Julia',

    init(s) {
        const base = s.isPreview ? 400 : 540;
        s.gh = base;
        s.gw = Math.max(120, Math.round((base * s.w) / s.h));

        s.bufs = [];
        for (let i = 0; i < 2; i++) {
            const cv = document.createElement('canvas');
            cv.width = s.gw;
            cv.height = s.gh;
            const cx = cv.getContext('2d');
            s.bufs.push({
                canvas: cv,
                ctx: cx,
                image: cx.createImageData(s.gw, s.gh),
                ready: false,
                cr: 999,
                ci: 999
            });
        }
        s.curBuf = 0;
        s.wrkBuf = 1;
        s.row = 0;
        s.wrkValid = false;

        s.palette = buildPalette();
        s.grain = makeGrain(256);

        // Опорные формы: [cr, ci]. Подобраны так, чтобы у каждой было
        // плотное тело и тонкая кромка — узор читается, а не рассыпается в пыль.
        s.keys = [
            [-0.400, 0.600],    // диск Зигеля: гладкие завитки
            [-0.123, 0.745],    // кролик: круглые бугры
            [-0.700, 0.27015],  // классическая спираль
            [-0.540, 0.540],    // двойная спираль
            [-0.7269, 0.1889],  // широкие рукава
            [-0.390, -0.587],   // зеркальная спираль
            [0.300, 0.500],     // плотное ядро с прожилками
            [-0.040, 0.660]     // пушистое облако
        ];
        s.segLen = 16;          // секунд на переход между формами
        s.maxIter = s.isPreview ? 110 : 140;
    },

    frame(s) {
        const { ctx, w, h } = s;

        // Морф между двумя соседними опорными точками
        const total = s.t / s.segLen;
        const i0 = Math.floor(total) % s.keys.length;
        const i1 = (i0 + 1) % s.keys.length;
        const f = SS.smoothstep(((total % 1) - 0.25) / 0.5);
        const cr = SS.lerp(s.keys[i0][0], s.keys[i1][0], f);
        const ci = SS.lerp(s.keys[i0][1], s.keys[i1][1], f);

        // Дыхание масштаба 4%: фигура «наполняется» и опадает
        const zoom = 1.34 + 0.05 * Math.sin(s.t * 0.36);

        const cur = s.bufs[s.curBuf];
        const moved = Math.abs(cr - cur.cr) + Math.abs(ci - cur.ci);
        const stale = !cur.ready || moved > 0.022;

        if (stale && !s.wrkValid) {
            const wrk = s.bufs[s.wrkBuf];
            wrk.cr = cr;
            wrk.ci = ci;
            s.row = 0;
            s.wrkValid = true;
        }

        if (s.wrkValid) {
            const budget = s.frameCount <= 1 ? Infinity : 1.5e6 * s.quality * (s.isPreview ? 0.6 : 1);
            this.fillRows(s, s.bufs[s.wrkBuf], cr, ci, zoom, budget);

            if (s.row >= s.gh) {
                const wrk = s.bufs[s.wrkBuf];
                wrk.ctx.putImageData(wrk.image, 0, 0);
                wrk.ready = true;
                s.wrkValid = false;
                s.curBuf = s.wrkBuf;
                s.wrkBuf = 1 - s.wrkBuf;
            }
        }

        /* ---- Фон ---- */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.8);
        bg.addColorStop(0, '#0a0d28');
        bg.addColorStop(0.55, '#050818');
        bg.addColorStop(1, '#020309');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* ---- Фрактал ---- */
        const shown = s.bufs[s.curBuf];
        if (shown.ready) {
            ctx.save();
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(shown.canvas, 0, 0, s.gw, s.gh, 0, 0, w, h);
            ctx.restore();

            // Свечение тела — размытая копия аддитивно
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.filter = 'blur(' + Math.round(14 * s.quality) + 'px)';
            ctx.globalAlpha = 0.42;
            ctx.drawImage(shown.canvas, 0, 0, s.gw, s.gh, 0, 0, w, h);
            ctx.filter = 'none';
            ctx.restore();
        }

        /* ---- Зерно ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.030;
        ctx.drawImage(s.grain, 0, 0, s.grain.width, s.grain.height, 0, 0, w, h);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.74);
    },

    /** Считает строки фрактала Жюлиа: z ← z² + c, z0 — точка экрана. */
    fillRows(s, buf, cr, ci, zoom, budget) {
        const { gw, gh, palette } = s;
        const spanY = 2.55 / zoom;
        const spanX = spanY * (gw / gh);
        const maxIter = s.maxIter;
        const data = buf.image.data;
        const pn = palette.n;
        const rgbTab = palette.rgb;
        const shift = s.t * 0.02;

        let work = budget;

        while (s.row < gh) {
            const gy = s.row;
            const zy0 = -((gy + 0.5) / gh - 0.5) * spanY;
            let idx = gy * gw * 4;
            let used = 0;

            for (let gx = 0; gx < gw; gx++) {
                const zx0 = ((gx + 0.5) / gw - 0.5) * spanX;

                let zx = zx0;
                let zy = zy0;
                let zx2 = zx * zx;
                let zy2 = zy * zy;
                let i = 0;

                while (i < maxIter && zx2 + zy2 <= 4) {
                    zy = 2 * zx * zy + ci;
                    zx = zx2 - zy2 + cr;
                    zx2 = zx * zx;
                    zy2 = zy * zy;
                    i++;
                }
                used += i;

                if (i >= maxIter) {
                    // Внутренние области — глубокий индиго, светлее вверху
                    const shade = 5 + 18 * (1 - gy / gh);
                    data[idx] = shade * 0.60;
                    data[idx + 1] = shade * 0.72;
                    data[idx + 2] = shade * 2.0;
                } else {
                    const m = i + 1 - Math.log(0.5 * Math.log(zx2 + zy2)) / Math.LN2;
                    // Широкие цветовые полосы: цвет плывёт медленно, без «гороха»
                    let u = m * 0.017 + shift;
                    u -= Math.floor(u);
                    const pi = ((u * pn) | 0) * 3;
                    // Яркость растёт к границе: тело плотное, фон растворяется
                    const near = Math.pow(SS.clamp(m / (maxIter * 0.75), 0, 1), 0.85);
                    const wgt = 0.22 + 0.92 * near;
                    data[idx] = 3 + rgbTab[pi] * wgt;
                    data[idx + 1] = 6 + rgbTab[pi + 1] * wgt;
                    data[idx + 2] = 18 + rgbTab[pi + 2] * wgt;
                }
                data[idx + 3] = 255;
                idx += 4;
            }

            s.row++;
            work -= used;
            if (work <= 0) break;
        }
    }
});

/** Палитра: индиго → слива → медь → золото → белое золото → индиго. */
function buildPalette() {
    const stops = [
        [0.00, 4, 5, 18],
        [0.16, 12, 10, 42],
        [0.30, 32, 18, 74],
        [0.44, 66, 30, 104],
        [0.57, 118, 52, 118],
        [0.68, 172, 88, 110],
        [0.78, 218, 136, 92],
        [0.86, 246, 186, 108],
        [0.92, 254, 222, 158],
        [0.96, 246, 240, 214],
        [1.00, 4, 5, 18]
    ];
    const size = 512;
    const rgb = new Uint8ClampedArray(size * 3);
    for (let i = 0; i < size; i++) {
        const t = i / size;
        let a = stops[0];
        let b = stops[stops.length - 1];
        for (let k = 0; k < stops.length - 1; k++) {
            if (t >= stops[k][0] && t <= stops[k + 1][0]) {
                a = stops[k];
                b = stops[k + 1];
                break;
            }
        }
        const f = SS.smoothstep((t - a[0]) / Math.max(1e-6, b[0] - a[0]));
        rgb[i * 3] = SS.lerp(a[1], b[1], f);
        rgb[i * 3 + 1] = SS.lerp(a[2], b[2], f);
        rgb[i * 3 + 2] = SS.lerp(a[3], b[3], f);
    }
    return { rgb: rgb, n: size };
}

/** Квадратный тайл шума — вуаль зерна поверх градиентов. */
function makeGrain(size) {
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const g = cv.getContext('2d');
    const img = g.createImageData(size, size);
    const d = img.data;
    const rnd = SS.rng(4711);
    for (let i = 0; i < d.length; i += 4) {
        const v = rnd() * 255;
        d[i] = v;
        d[i + 1] = v;
        d[i + 2] = v;
        d[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return cv;
}
