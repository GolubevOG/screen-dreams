/* Harmonograph — рисунок, который вычерчивают затухающие маятники.
 *
 * Физика настоящего гармонографа: два маятника качают перо по X, два — по Y.
 * Координата пера — сумма двух синусоид с близкими частотами, каждая со
 * своим затуханием. Из-за разности частот получается биение: фигура
 * медленно раскрывается, закручивается и умирает в центре.
 *
 * Кривая не перерисовывается каждый кадр, а дорисовывается: у нас есть
 * отдельный холст-«бумага», на который мы докладываем следующий кусочек
 * линии. Так сохраняется вся история движения и не тратится время на
 * пересчёт тысяч точек.
 *
 * Цикл: рисунок растёт ~30 с → стоит пару секунд → выцветает → новый
 * набор частот и фаз.
 *
 * Слои: фон → след пера (накопленный) → перо → виньетка.
 */
SS.start({
    title: 'Harmonograph',

    init(s) {
        s.random = SS.rng(3141);

        /* Холст-бумага: след живёт здесь, на экран попадает копией */
        s.paper = document.createElement('canvas');
        s.pctx = s.paper.getContext('2d');

        /* Состояние цикла */
        s.u = 0;              // параметр времени маятников
        s.lastU = 0;
        s.phase = 'draw';     // draw | hold | fade
        s.holdT = 0;
        s.fadeA = 0;

        s._w = 0;
        s._h = 0;

        this.newFigure(s);
        this.resizePaper(s);
    },

    /** Новый набор частот, фаз и затуханий — новая фигура. */
    newFigure(s) {
        const r = s.random;

        /* Частоты — малые целые числа от общей базы. Классические
         * гармонографы строят фигуры именно так: если все четыре частоты
         * кратны одной, кривая замыкается в розетку за один период.
         * Раскладка [nX1, nX2, nY1, nY2] проверена на живых приборах. */
        const layouts = [
            [2, 3, 3, 2],
            [3, 2, 2, 3],
            [1, 2, 3, 2],
            [2, 3, 1, 2],
            [3, 4, 2, 3],
            [2, 1, 3, 2],
            [4, 3, 3, 2],
            [1, 3, 2, 3]
        ];
        const L = layouts[Math.floor(r() * layouts.length)];
        const unit = 0.55;                 // базовая круговая частота, рад/с
        /* Совсем малое расстройство: фигура почти замыкается, но медленно
         * прецессирует, иначе розетка стоит как напечатанная. */
        const detune = 0.0018 + r() * 0.0022;

        const wx1 = unit * L[0];
        const wx2 = unit * L[1] * (1 + detune);
        const wy1 = unit * L[2];
        const wy2 = unit * L[3] * (1 - detune);

        s.fig = {
            w1: wx1,
            w2: wx2,
            w3: wy1,
            w4: wy2,
            /* Фазы. Все маятники стартуют почти синхронно — тогда перо
             * выходит из центра и рисунок раскрывается симметрично вокруг
             * него. Большой случайный сдвиг фазы уводит фигуру в сторону
             * от центра кадра, поэтому добавляем лишь небольшой разброс. */
            p1: (r() - 0.5) * 0.35,
            p2: (r() - 0.5) * 0.35,
            p3: (r() - 0.5) * 0.35,
            p4: (r() - 0.5) * 0.35,
            /* Затухание: чем больше, тем быстрее фигура сожмётся к центру */
            d1: 0.0013 + r() * 0.0006,
            d2: 0.0015 + r() * 0.0006,
            d3: 0.0012 + r() * 0.0006,
            d4: 0.0016 + r() * 0.0006,
            /* Соотношение вкладов: один маятник ведущий, второй подмешивает */
            a1: 0.55 + r() * 0.20,
            a2: 0.35 + r() * 0.20,
            a3: 0.55 + r() * 0.20,
            a4: 0.35 + r() * 0.20,
            /* Поворот всей фигуры — не все рисунки стоят ровно */
            rot: (r() - 0.5) * 0.7,
            /* Оттенок */
            hue: r() * 360,
            hueSpan: 40 + r() * 120,
            /* Предел роста: когда амплитуда упала, дальше рисовать нечего */
            uMax: 1300 + r() * 600
        };

        s.u = 0;
        s.lastU = 0;
        s.phase = 'draw';
        s.holdT = 0;
        s.fadeA = 0;

        this.computeBounds(s);

        if (s.pctx) {
            s.pctx.clearRect(0, 0, s.paper.width, s.paper.height);
        }
    },

    resizePaper(s) {
        if (s._w === s.w && s._h === s.h) return;
        s._w = s.w;
        s._h = s.h;
        /* Половина разрешения: линия всё равно мягкая, а памяти вчетверо меньше */
        s.paper.width = Math.max(2, Math.round(s.w * 0.75));
        s.paper.height = Math.max(2, Math.round(s.h * 0.75));
        s.pctx = s.paper.getContext('2d');
        s.pctx.lineCap = 'round';
        s.pctx.lineJoin = 'round';
        s.pctx.clearRect(0, 0, s.paper.width, s.paper.height);
        s.lastU = 0;
        s.phase = 'draw';
    },

    /** Сырая координата фигуры в единичном масштабе (без привязки к холсту). */
    rawAt(s, u) {
        const f = s.fig;

        const e1 = Math.exp(-f.d1 * u);
        const e2 = Math.exp(-f.d2 * u);
        const e3 = Math.exp(-f.d3 * u);
        const e4 = Math.exp(-f.d4 * u);

        const x = f.a1 * Math.sin(f.w1 * u + f.p1) * e1 +
                  f.a2 * Math.sin(f.w2 * u + f.p2) * e2;
        const y = f.a3 * Math.sin(f.w3 * u + f.p3) * e3 +
                  f.a4 * Math.sin(f.w4 * u + f.p4) * e4;

        /* Поворот */
        const c = Math.cos(f.rot);
        const si = Math.sin(f.rot);

        return {
            x: x * c - y * si,
            y: x * si + y * c,
            energy: Math.max(e1, e3)
        };
    },

    /**
     * Предрасчёт рамки: проходим фигуру заранее, находим настоящий
     * габарит и центр. Без этого рисунок «уезжал» в угол — сумма
     * синусоид не обязана быть симметричной относительно нуля.
     */
    computeBounds(s) {
        let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
        const N = 2400;
        const f = s.fig;
        for (let i = 0; i <= N; i++) {
            const u = (i / N) * f.uMax;
            const p = this.rawAt(s, u);
            if (p.x < minX) minX = p.x;
            if (p.x > maxX) maxX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.y > maxY) maxY = p.y;
        }
        const spanX = Math.max(1e-6, maxX - minX);
        const spanY = Math.max(1e-6, maxY - minY);

        s.bounds = {
            cx: (minX + maxX) * 0.5,
            cy: (minY + maxY) * 0.5,
            spanX: spanX,
            spanY: spanY
        };
    },

    /** Точка фигуры в параметре u (в координатах бумаги). */
    pointAt(s, u) {
        const f = s.fig;
        const bx = s.paper.width * 0.5;
        const by = s.paper.height * 0.5;

        const p = this.rawAt(s, u);
        const b = s.bounds;

        /* Единый масштаб по обеим осям — пропорции фигуры не искажаются */
        const pad = 0.86;
        const R = Math.min(
            (s.paper.width * pad) / b.spanX,
            (s.paper.height * pad) / b.spanY
        );

        return {
            x: bx + (p.x - b.cx) * R,
            y: by + (p.y - b.cy) * R,
            energy: p.energy
        };
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.resizePaper(s);

        if (s.phase === 'draw') {
            this.drawStep(s, dt);
        } else if (s.phase === 'hold') {
            s.holdT -= dt;
            if (s.holdT <= 0) {
                s.phase = 'fade';
                s.fadeA = 0;
            }
        } else {
            /* Выцветание: стираем бумагу мягкими порциями */
            s.fadeA += dt;
            const g = s.pctx;
            g.save();
            g.globalCompositeOperation = 'destination-out';
            g.fillStyle = 'rgba(0,0,0,' + Math.min(1, dt * 0.85).toFixed(3) + ')';
            g.fillRect(0, 0, s.paper.width, s.paper.height);
            g.restore();
            if (s.fadeA > 1.5) this.newFigure(s);
        }

        this.render(s, t);
    },

    /** Дорисовываем кусок кривой от lastU до нового u. */
    drawStep(s, dt) {
        const f = s.fig;
        /* Кривая должна вырасти примерно за 26 секунд — не быстрее, иначе
         * зритель не успевает следить за пером. */
        const speed = f.uMax / 26;
        s.u = Math.min(f.uMax, s.u + dt * speed);

        if (s.u - s.lastU < 1e-6) return;

        const g = s.pctx;
        /* Шаг по u внутри кадра: 0.5 px по бумаге при любом масштабе.
         * Слишком крупный шаг даёт угловатые хорды, слишком мелкий — тормоза. */
        const step = Math.max(0.02, Math.min(0.12, f.uMax / 26000));
        let u = s.lastU;

        const prog0 = s.lastU / f.uMax;
        const prog1 = s.u / f.uMax;
        const hue0 = (f.hue + prog0 * f.hueSpan) % 360;
        const hue1 = (f.hue + prog1 * f.hueSpan) % 360;
        const p0 = this.pointAt(s, s.lastU);
        const e0 = 0.20 + p0.energy * 0.80;

        g.save();
        g.globalCompositeOperation = 'lighter';

        /* Одна непрерывная ломаная за кадр. Отдельные stroke на каждый
         * сегмент давали двойную яркость на стыках — линия выглядела
         * пунктиром из узелков. */
        g.strokeStyle = SS.hsl((hue0 + hue1) * 0.5, 82, 60, 0.34 * e0);
        g.lineWidth = Math.max(0.9, (0.9 + e0 * 1.4) * (s.paper.width / 1280) * 2.0);
        g.beginPath();
        g.moveTo(p0.x, p0.y);

        while (u < s.u) {
            const u2 = Math.min(s.u, u + step);
            const b = this.pointAt(s, u2);
            g.lineTo(b.x, b.y);
            u = u2;
        }
        g.stroke();

        /* Широкий тусклый ореол под нитью — свечение люминофора */
        g.strokeStyle = SS.hsl((hue0 + hue1) * 0.5, 88, 55, 0.05 * e0);
        g.lineWidth = Math.max(2.5, (3.0 + e0 * 4.0) * (s.paper.width / 1280) * 2.0);
        g.stroke();

        g.restore();
        s.lastU = s.u;

        if (s.u >= f.uMax) {
            s.phase = 'hold';
            s.holdT = 2.2;
        }
    },

    /** Вывод: фон, накопленный след, живое перо. */
    render(s, t) {
        const { ctx, w, h } = s;

        /* Фон: глубокий холодный, чуть светлее в центре */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.75);
        bg.addColorStop(0, '#0b0f1a');
        bg.addColorStop(0.55, '#05080f');
        bg.addColorStop(1, '#010203');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* След */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.drawImage(s.paper, 0, 0, w, h);
        ctx.restore();

        /* Перо: точка на конце кривой с ореолом */
        if (s.phase === 'draw') {
            const p = this.pointAt(s, s.u);
            const px = p.x / s.paper.width * w;
            const py = p.y / s.paper.height * h;
            const f = s.fig;
            const hue = (f.hue + (s.u / f.uMax) * f.hueSpan) % 360;

            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            SS.glow(ctx, px, py, Math.min(w, h) * 0.05, SS.hsl(hue, 90, 70, 0.9),
                0.35 * (0.3 + p.energy * 0.7));
            ctx.fillStyle = SS.hsl(hue + 12, 80, 92, 0.85);
            ctx.beginPath();
            ctx.arc(px, py, Math.max(2, Math.min(w, h) * 0.0035), 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }

        /* Виньетка + зерно: бумага не должна выглядеть экраном */
        SS.vignette(ctx, w, h, 0.9);

        ctx.save();
        ctx.globalCompositeOperation = 'overlay';
        ctx.fillStyle = 'rgba(120,140,190,0.016)';
        for (let y = 0; y < h; y += 3) ctx.fillRect(0, y, w, 1);
        ctx.restore();
    }
});
