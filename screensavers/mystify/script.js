/* Mystify — ломаные линии, летающие по экрану и оставляющие след.
 *
 * Классика заставок: фигура из нескольких вершин, каждая вершина
 * движется по своей траектории и отражается от краёв. Линия соединяет
 * вершины в замкнутый многоугольник. Если бы это рисовалось заново
 * каждый кадр, получился бы просто многоугольник. Смысл в следе:
 * старые позиции остаются на экране, постепенно выцветая, поэтому
 * видна вся история движения — спирали, восьмёрки, клубки.
 *
 * Реализация: три независимые фигуры, у каждой свой цвет и сдвиг по
 * времени. След хранится как список позиций (ограничен длиной), и при
 * отрисовке рисуется от старых к новым. Между позициями добавляем
 * пропуск кадров — иначе линии накладываются в одну сплошную массу,
 * телепорт вершины при отскоке даёт разрыв.
 *
 * Плюс мягкое свечение на каждой линии, чтобы картинка «горела», а не
 * выглядела как нарисованная фломастером.
 *
 * Слои: чёрный фон → лёгкая виньетка → следы фигур (аддитивно) →
 * головы фигур → виньетка.
 */
SS.start({
    title: 'Mystify',

    init(s) {
        s.random = SS.rng(3210);

        s.figures = [];
        s._w = 0;
        s._h = 0;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.figures.length) return;
        s._w = w;
        s._h = h;

        const r = s.random;

        /* Палитры: каждая фигура — свой оттенок и своя скорость */
        const specs = [
            { hue: 195, n: 4, speed: 0.42, skip: 2 },
            { hue: 285, n: 5, speed: 0.33, skip: 3 },
            { hue: 155, n: 4, speed: 0.50, skip: 2 }
        ];

        s.figures = specs.map((sp) => {
            const verts = [];
            for (let i = 0; i < sp.n; i++) {
                const ang = (i / sp.n) * SS.TAU + r() * 0.4;
                verts.push({
                    x: w * (0.25 + r() * 0.5),
                    y: h * (0.25 + r() * 0.5),
                    vx: Math.cos(ang) * sp.speed * Math.min(w, h),
                    vy: Math.sin(ang) * sp.speed * Math.min(w, h)
                });
            }
            return {
                verts: verts,
                hue: sp.hue,
                skip: sp.skip,
                history: [],
                maxLen: 34,
                frameCount: 0
            };
        });
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        /* --- Фон: почти чёрный, с лёгкой синевой --- */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.82);
        bg.addColorStop(0, '#080c16');
        bg.addColorStop(0.6, '#04060c');
        bg.addColorStop(1, '#010102');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* --- Обновление и отрисовка фигур --- */
        for (let fi = 0; fi < s.figures.length; fi++) {
            const fig = s.figures[fi];
            this.updateFigure(s, fig, dt);

            /* Сохраняем снимок вершин раз в skip кадров */
            fig.frameCount++;
            if (fig.frameCount % fig.skip === 0) {
                const snap = fig.verts.map((v) => ({ x: v.x, y: v.y }));
                fig.history.push(snap);
                while (fig.history.length > fig.maxLen) fig.history.shift();
            }

            this.drawFigure(s, fig, t);
        }

        SS.vignette(ctx, w, h, 0.90);
    },

    updateFigure(s, fig, dt) {
        const { w, h } = s;
        const margin = Math.min(w, h) * 0.04;

        for (let i = 0; i < fig.verts.length; i++) {
            const v = fig.verts[i];
            v.x += v.vx * dt;
            v.y += v.vy * dt;

            /* Отскоки от краёв с мягким «отскоком» — скорость не теряется */
            if (v.x < margin) { v.x = margin; v.vx = Math.abs(v.vx); }
            else if (v.x > w - margin) { v.x = w - margin; v.vx = -Math.abs(v.vx); }

            if (v.y < margin) { v.y = margin; v.vy = Math.abs(v.vy); }
            else if (v.y > h - margin) { v.y = h - margin; v.vy = -Math.abs(v.vy); }
        }
    },

    drawFigure(s, fig, t) {
        const { ctx } = s;
        const hist = fig.history;
        if (hist.length < 2) return;

        const n = fig.verts.length;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';

        /* След: рисуем от самых старых к новым. Каждая следующая
         * копия ярче, поэтому видно направление движения. */
        for (let hi = 0; hi < hist.length; hi++) {
            const snap = hist[hi];
            const age = (hi + 1) / hist.length;      // 0 старый ... 1 новый

            /* Альфа растёт нелинейно: старые почти невидимы */
            const alpha = Math.pow(age, 2.6) * 0.55;

            /* Оттенок плывёт по возрасту — след переливается */
            const hue = (fig.hue + (1 - age) * 45) % 360;

            ctx.beginPath();
            ctx.moveTo(snap[0].x, snap[0].y);
            for (let i = 1; i < n; i++) ctx.lineTo(snap[i].x, snap[i].y);
            ctx.closePath();

            /* Широкий тусклый ореол */
            ctx.strokeStyle = SS.hsl(hue, 85, 58, alpha * 0.20);
            ctx.lineWidth = 5.0 * age;
            ctx.stroke();

            /* Ядро линии */
            ctx.strokeStyle = SS.hsl(hue + 12, 70, 72, alpha * 0.85);
            ctx.lineWidth = 1.7 * age;
            ctx.stroke();

            /* Точки в вершинах у самых новых снимков */
            if (age > 0.82) {
                const dotA = (age - 0.82) / 0.18;
                for (let i = 0; i < n; i++) {
                    ctx.fillStyle = SS.hsl(hue + 20, 45, 92, dotA * 0.55);
                    ctx.beginPath();
                    ctx.arc(snap[i].x, snap[i].y, 2.0 * age, 0, SS.TAU);
                    ctx.fill();
                }
            }
        }

        /* Голова фигуры: текущий многоугольник, самый яркий */
        ctx.beginPath();
        ctx.moveTo(fig.verts[0].x, fig.verts[0].y);
        for (let i = 1; i < n; i++) ctx.lineTo(fig.verts[i].x, fig.verts[i].y);
        ctx.closePath();

        const headHue = (fig.hue + 18) % 360;
        ctx.strokeStyle = SS.hsl(headHue, 55, 88, 0.75);
        ctx.lineWidth = 1.8;
        ctx.stroke();

        /* Свечение вершин */
        for (let i = 0; i < n; i++) {
            SS.glow(ctx, fig.verts[i].x, fig.verts[i].y, Math.min(s.w, s.h) * 0.022,
                SS.hsl(headHue, 85, 70, 0.9), 0.36);
        }

        ctx.restore();
    }
});
