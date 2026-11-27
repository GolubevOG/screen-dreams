/* Pipes — полёт внутри изогнутого тоннеля.
 *
 * Тоннель строится в координатах камеры: камера всегда в начале
 * координат и смотрит вдоль +Z. Кольца стоят на фиксированных глубинах
 * (от 0.6 до 60), а их смещение по X и Y задаётся синусоидами от
 * «мировой» глубины d + пройденный путь. Из-за этого кольца уезжают
 * вбок, пока не уйдут за кадр, а спереди всё время появляются новые:
 * получается именно изгибающийся тоннель, а не труба в стороне.
 *
 * Это принципиально надёжнее, чем строить путь в мировых координатах:
 * камера не может «потерять» тоннель, потому что тоннель считается
 * относительно неё.
 *
 * Каждое кольцо — 18 точек по окружности. Между соседними кольцами
 * заливаются полосы: цилиндр получается из плоских четырёхугольников.
 * Освещение — по углу точки на окружности: свет сверху-слева.
 *
 * Слои: фон → залитые секции от дальних к ближним → рёбра колец → свечение
 * в глубине → виньетка.
 */
SS.start({
    title: 'Pipes',

    init(s) {
        s.random = SS.rng(7391);

        s.speed = 2.4;           // скорость полёта, единиц глубины в секунду
        s.traveled = 0;
        s.segs = 32;             // точек в кольце
        s.R = 1.40;              // радиус тоннеля (в единицах глубины)
        s.hueBase = 205;         // холодная сине-стальная гамма

        s._w = 0;
        s._h = 0;
    },

    /** Изгиб оси тоннеля. Возвращает смещение центра кольца на экране
     * в долях фокусного расстояния. Растёт с глубиной: близкие кольца
     * стоят по центру, далёкие уводятся вбок — так читается изгиб. */
    bend(s, d) {
        /* Насыщение: смещение не уходит в бесконечность на больших d */
        const grow = 1 - Math.exp(-d / 11);
        const x = grow * (0.34 * Math.sin(d * 0.055) + 0.18 * Math.sin(d * 0.021 + 1.7));
        const y = grow * (0.26 * Math.cos(d * 0.043 + 0.8) + 0.13 * Math.sin(d * 0.026 + 2.9));
        return [x, y];
    },

    frame(s) {
        const { ctx, w, h, dt } = s;
        if (s._w !== w || s._h !== h) {
            s._w = w;
            s._h = h;
        }

        s.traveled += s.speed * dt;

        /* --- Фон --- */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.8);
        bg.addColorStop(0, '#0b1a1c');
        bg.addColorStop(0.45, '#061012');
        bg.addColorStop(1, '#010304');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        const f = Math.min(w, h) * 0.66;
        const cx = w * 0.5;
        const cy = h * 0.5;

        /* Кольца на глубинах. Ближайшее кольцо — заведомо больше кадра:
         * камера внутри тоннеля, поэтому его стенки уходят за все четыре
         * края экрана. Шаг растёт по экспоненте — кольца сгущаются у
         * горизонта, как и положено при перспективе. */
        const NEAR = 0.45;
        const FAR = 42;
        const RINGS = 34;

        const rings = [];
        for (let i = 0; i < RINGS; i++) {
            const tt = i / (RINGS - 1);
            const d = NEAR * Math.pow(FAR / NEAR, tt);

            /* Мировая глубина: сдвигается со временем, поэтому кольца
             * «приближаются», а вдали рождаются новые. */
            const worldD = d + s.traveled;
            const b = this.bend(s, worldD);

            /* Радиус кольца на экране: перспективное деление */
            const rad = (s.R / d) * f;

            const fade = SS.clamp(1.35 - (d - NEAR) / (FAR - NEAR) * 1.1, 0, 1);
            rings.push({
                d: d,
                sx: cx + b[0] * f,
                sy: cy + b[1] * f,
                rad: rad,
                fade: fade,
                worldD: worldD
            });
        }

        /* --- Точки колец в экранных координатах --- */
        const ringPts = [];
        for (let i = 0; i < rings.length; i++) {
            const rg = rings[i];
            const pts = [];
            for (let k = 0; k < s.segs; k++) {
                const ang = (k / s.segs) * SS.TAU;
                pts.push({
                    x: rg.sx + Math.cos(ang) * rg.rad,
                    y: rg.sy + Math.sin(ang) * rg.rad
                });
            }
            ringPts.push(pts);
        }

        /* --- Секции: заливаем между соседними кольцами --- */
        ctx.save();
        ctx.lineJoin = 'round';

        /* Порядок важен: rings[] идёт от ближнего к дальнему, а рисовать
         * надо наоборот — дальние первыми, ближние поверх. Иначе стенки
         * дальних колец ложатся поверх ближних, и тоннель просвечивает. */
        for (let i = ringPts.length - 2; i >= 0; i--) {
            const A = ringPts[i + 1];   // дальнее
            const B = ringPts[i];       // ближнее
            const fA = rings[i + 1].fade;
            const fB = rings[i].fade;
            const fog = (fA + fB) * 0.5;

            if (fog < 0.02) continue;

            /* Оттенок плывёт по глубине: тоннель переливается */
            const hue = (s.hueBase + rings[i].worldD * 1.6) % 360;

            for (let k = 0; k < s.segs; k++) {
                const k2 = (k + 1) % s.segs;

                /* Свет сверху-слева: угол точки на окружности */
                const ang = ((k + 0.5) / s.segs) * SS.TAU;
                const toLight = Math.cos(ang - 2.3);
                const lit = 0.10 + 0.90 * Math.pow(Math.max(0, toLight), 1.7);

                const L = (6 + lit * 56) * (0.16 + fog * 0.84);
                const sat = (25 + lit * 50) * (0.30 + fog * 0.70);

                /* Заливка непрозрачна у ближних колец: иначе задние
                 * кольца просвечивают сквозь передние, и тоннель
                 * выглядит решёткой, а не трубой. */
                ctx.fillStyle = SS.hsl(hue, sat, L, 0.55 + fog * 0.45);
                ctx.beginPath();
                ctx.moveTo(A[k].x, A[k].y);
                ctx.lineTo(A[k2].x, A[k2].y);
                ctx.lineTo(B[k2].x, B[k2].y);
                ctx.lineTo(B[k].x, B[k].y);
                ctx.closePath();
                ctx.fill();

                /* Продольный шов: секции трубы разделены. Только на
                 * освещённой стороне — иначе швы звенят по всему кадру. */
                if (lit > 0.6 && fog > 0.15) {
                    ctx.strokeStyle = SS.hsl(hue + 10, 30, 12 + fog * 14, 0.45 * fog);
                    ctx.lineWidth = Math.max(0.6, f * 0.004 / rings[i].d);
                    ctx.beginPath();
                    ctx.moveTo(A[k].x, A[k].y);
                    ctx.lineTo(B[k].x, B[k].y);
                    ctx.stroke();
                }
            }
        }

        /* --- Ребра колец: поперечные стыки секций --- */
        for (let i = 0; i < ringPts.length; i++) {
            const pts = ringPts[i];
            const rg = rings[i];
            if (rg.fade < 0.06) continue;

            /* Ближние кольца рисуются толще: перспектива */
            const wPeak = Math.max(0.5, (f * 0.012) / rg.d);
            const hue = (s.hueBase + rg.worldD * 1.6) % 360;

            ctx.strokeStyle = SS.hsl(hue, 42, 46 + rg.fade * 22, 0.30 * rg.fade);
            ctx.lineWidth = wPeak;
            ctx.beginPath();
            ctx.moveTo(pts[0].x, pts[0].y);
            for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
            ctx.closePath();
            ctx.stroke();
        }
        ctx.restore();

        /* --- Свечение в глубине тоннеля --- */
        const deep = this.bend(s, s.traveled + FAR * 0.7);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, cx + deep[0] * f, cy + deep[1] * f,
            Math.min(w, h) * 0.18, 'rgba(150,200,255,0.9)', 0.26);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.86);
    }
});
