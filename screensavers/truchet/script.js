/* Truchet — бесконечный лабиринт из дуг.
 *
 * Классическая плитка Трюше: квадрат с двумя дугами, соединяющими
 * противоположные углы. Два варианта поворота дают на стыках
 * непрерывные линии, которые читаются как лабиринт или как ткань.
 *
 * Каждая плитка переворачивается со своей периодичностью — картинка
 * постоянно перестраивается, но никогда не рассыпается в шум.
 *
 * Слой цвета: каждая линия получает оттенок от своего положения, поэтому
 * лабиринт переливается. Плюс мягкое свечение под линиями.
 *
 * Слои: тёмный фон → плитки (линии с ореолом) → виньетка.
 */
SS.start({
    title: 'Truchet',

    init(s) {
        s.random = SS.rng(5150);
        s.noise = SS.makeNoise(2024);
        s.tiles = [];
        s._w = 0;
        s._h = 0;
        s._cell = 0;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        // Плитки крупные: 9-13 штук по короткой стороне — рисунок читается
        const target = Math.min(w, h) / 9.5;
        const cell = Math.max(48, Math.round(target));
        if (cell === s._cell && s._w === w && s._h === h) return;

        s._cell = cell;
        s._w = w;
        s._h = h;
        s.cols = Math.ceil(w / cell) + 1;
        s.rows = Math.ceil(h / cell) + 1;

        s.tiles = [];
        for (let gy = 0; gy < s.rows; gy++) {
            for (let gx = 0; gx < s.cols; gx++) {
                s.tiles.push({
                    gx: gx,
                    gy: gy,
                    // Вариант: 0 или 1 — какой парой углов соединены дуги
                    variant: s.random() > 0.5 ? 1 : 0,
                    // Период переключения — у каждой плитки свой
                    period: 3.5 + s.random() * 9,
                    phase: s.random() * 10,
                    // Насколько сильно линия разгорается при переключении
                    flashPhase: s.random() * SS.TAU
                });
            }
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        this.layout(s);

        const cell = s._cell;

        /* Фон: очень тёмный, с лёгким холодным градиентом */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.85);
        bg.addColorStop(0, '#0b1220');
        bg.addColorStop(0.5, '#060a12');
        bg.addColorStop(1, '#010204');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* Базовый оттенок медленно плывёт */
        const baseHue = (200 + t * 4) % 360;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';

        for (let i = 0; i < s.tiles.length; i++) {
            const tl = s.tiles[i];
            const x = tl.gx * cell;
            const y = tl.gy * cell;

            // Переключение варианта: плавный переход раз в period
            const cycle = (t + tl.phase) / tl.period;
            const flip = Math.sin(cycle * Math.PI * 2);
            // Близко к единице — плитка «на грани» переворота, светится ярче
            const tension = Math.abs(flip);
            const variant = (Math.sin(cycle * Math.PI * 2) > 0 ? tl.variant : 1 - tl.variant);

            // Свечение при перевороте
            const glow = 0.55 + Math.pow(tension, 4) * 0.9;

            // Оттенок: по диагонали через экран
            const hue = (baseHue + (x / w) * 90 + (y / h) * 60) % 360;

            // Насколько близко к краю — приглушаем, чтобы не рябило в глазах
            const edgeFade = Math.min(
                1,
                Math.min(x + cell * 0.5, w - x - cell * 0.5) / (w * 0.18) + 0.35,
                Math.min(y + cell * 0.5, h - y - cell * 0.5) / (h * 0.18) + 0.35
            );

            this.drawTile(ctx, x, y, cell, variant, hue, glow * edgeFade, tension, tl.flashPhase);
        }

        ctx.restore();

        /* Мягкое общее свечение в центре — сцена не плоская */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, h * 0.5, Math.min(w, h) * 0.6, SS.hsl(baseHue, 70, 45, 0.9), 0.06);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.9);
    },

    /**
     * Плитка Трюше: две дуги радиусом в размер плитки, центры — в двух
     * противоположных углах. Такая дуга соединяет середины двух соседних
     * сторон, поэтому на стыках плиток линии продолжаются.
     *
     * variant 0 — центры в левом-верхнем и правом-нижнем углах,
     * variant 1 — центры в правом-верхнем и левом-нижнем.
     */
    drawTile(ctx, x, y, size, variant, hue, glow, tension, flashPhase) {
        const r = size;

        /* Вариант 0: ЛВ угол рисует дугу от верха к левому краю,
         * ПН угол — от правого края к низу.
         * Вариант 1: ПВ угол — от верха к правому краю,
         * ЛН угол — от левого края к низу. */
        let arcs;
        if (variant === 0) {
            arcs = [
                { cx: x, cy: y, a0: 0, a1: Math.PI / 2 },                       // ЛВ: от правой стороны вниз
                { cx: x + size, cy: y + size, a0: Math.PI, a1: Math.PI * 1.5 }   // ПН: от левой стороны вверх
            ];
        } else {
            arcs = [
                { cx: x + size, cy: y, a0: Math.PI / 2, a1: Math.PI },          // ПВ: от низа влево
                { cx: x, cy: y + size, a0: Math.PI * 1.5, a1: SS.TAU }          // ЛН: от верха вправо
            ];
        }

        for (let k = 0; k < arcs.length; k++) {
            const arc = arcs[k];

            // Ореол линии — широкий и мягкий
            ctx.strokeStyle = SS.hsl(hue, 80, 60, 0.055 * glow);
            ctx.lineWidth = Math.max(6, size * 0.20);
            ctx.beginPath();
            ctx.arc(arc.cx, arc.cy, r, arc.a0, arc.a1);
            ctx.stroke();

            // Средний слой
            ctx.strokeStyle = SS.hsl(hue, 85, 62, 0.20 * glow);
            ctx.lineWidth = Math.max(3, size * 0.085);
            ctx.beginPath();
            ctx.arc(arc.cx, arc.cy, r, arc.a0, arc.a1);
            ctx.stroke();

            // Ядро линии — яркая нить
            ctx.strokeStyle = SS.hsl(hue + 10, 90, 76, 0.72 * glow);
            ctx.lineWidth = Math.max(1.4, size * 0.028);
            ctx.beginPath();
            ctx.arc(arc.cx, arc.cy, r, arc.a0, arc.a1);
            ctx.stroke();
        }

        /* Точки в углах-центрах — «шарниры» плитки */
        if (glow > 0.7) {
            const corners = variant === 0
                ? [{ x: x, y: y }, { x: x + size, y: y + size }]
                : [{ x: x + size, y: y }, { x: x, y: y + size }];
            for (let c = 0; c < corners.length; c++) {
                const cn = corners[c];
                ctx.fillStyle = SS.hsl(hue + 20, 90, 85, 0.28 * tension);
                ctx.beginPath();
                ctx.arc(cn.x, cn.y, Math.max(1, size * 0.018), 0, SS.TAU);
                ctx.fill();
            }
        }
    }
});
