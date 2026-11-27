/* Mandala — живая мандала из вращающихся слоёв.
 *
 * Основа — полярная симметрия: каждый слой повторяет свой мотив N раз
 * по кругу. Слои вращаются с разной скоростью и в разные стороны,
 * поэтому рисунок постоянно перестраивается, оставаясь симметричным.
 *
 * Мотивы: лепестки, точки, дуги, тонкие лучи, кольца-пунктиры.
 * Палитра медленно плывёт по кругу цветового круга.
 *
 * Слои: фон с дымкой → внешние кольца → лепестки → точки → лучи →
 * центр (пылающая точка) → виньетка.
 */
SS.start({
    title: 'Mandala',

    init(s) {
        s.random = SS.rng(4848);
        s.noise = SS.makeNoise(2020);

        /* Слои мандалы: [сегменты, радиус, тип, скорость, ширина] */
        // Оттенки держим в узком коридоре ±40° — широкая растяжка давала грязь
        s.layers = [
            { segs: 24, r: 0.46, type: 'petal', speed: 0.030, hueShift: 0, alpha: 0.62 },
            { segs: 12, r: 0.38, type: 'arc', speed: -0.048, hueShift: 14, alpha: 0.8 },
            { segs: 36, r: 0.33, type: 'dot', speed: 0.061, hueShift: 28, alpha: 0.7 },
            { segs: 8, r: 0.27, type: 'petal', speed: -0.075, hueShift: -18, alpha: 0.9 },
            { segs: 48, r: 0.22, type: 'ray', speed: 0.093, hueShift: 40, alpha: 0.45 },
            { segs: 16, r: 0.15, type: 'arc', speed: -0.115, hueShift: -30, alpha: 0.9 },
            { segs: 6, r: 0.09, type: 'petal', speed: 0.150, hueShift: 8, alpha: 0.95 }
        ];

        /* Пыль вокруг — медленные искры */
        s.motes = [];
        for (let i = 0; i < 120; i++) {
            s.motes.push({
                ang: s.random() * SS.TAU,
                rad: 0.5 + s.random() * 0.22,
                r: 0.4 + s.random() * 1.6,
                a: 0.08 + s.random() * 0.22,
                sp: (0.01 + s.random() * 0.05) * (s.random() > 0.5 ? 1 : -1),
                ph: s.random() * SS.TAU
            });
        }

        /* Пульс — общее дыхание всей мандалы */
        s.pulse = 0;
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        const m = Math.min(w, h);
        const cx = w * 0.5;
        const cy = h * 0.5;

        /* Фон: тёмная чаша, светлее в центре */
        const bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, m * 0.95);
        bg.addColorStop(0, '#141026');
        bg.addColorStop(0.45, '#0a0816');
        bg.addColorStop(1, '#020208');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* Базовый оттенок плывёт по кругу за 3 минуты */
        const baseHue = (215 + t * 6) % 360;
        // Дыхание: лёгкое расширение и сжатие всей фигуры
        const breath = 1 + Math.sin(t * 0.34) * 0.022;

        /* Мягкое свечение позади мандалы */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, cx, cy, m * 0.62 * breath, SS.hsl(baseHue + 120, 80, 55, 0.9), 0.16);
        SS.glow(ctx, cx, cy, m * 0.30 * breath, SS.hsl(baseHue + 200, 85, 65, 0.9), 0.14);
        ctx.restore();

        this.drawMotes(s, t, cx, cy, m, baseHue);

        /* Слои от внешних к внутренним */
        for (let i = 0; i < s.layers.length; i++) {
            this.drawLayer(s, s.layers[i], t, cx, cy, m * breath, baseHue);
        }

        /* Центр: яркая звезда с лучами */
        this.drawCenter(s, t, cx, cy, m, baseHue);

        SS.vignette(ctx, w, h, 0.85);
    },

    /** Один слой мандалы: N повторов мотива по кругу. */
    drawLayer(s, layer, t, cx, cy, m, baseHue) {
        const { ctx } = s;
        const R = layer.r * m;
        const hue = (baseHue + layer.hueShift) % 360;
        const rot = t * layer.speed;

        ctx.save();
        ctx.translate(cx, cy);
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < layer.segs; i++) {
            const ang = rot + (i / layer.segs) * SS.TAU;
            // Каждый сегмент чуть дышит со своим сдвигом фазы
            const mod = 0.75 + 0.25 * Math.sin(t * 1.1 + i * 0.7 + layer.hueShift);
            const alpha = layer.alpha * mod;

            ctx.save();
            ctx.rotate(ang);
            ctx.translate(R, 0);

            if (layer.type === 'petal') {
                // Лепесток: два изгиба от центра к острию
                const len = R * 0.36;
                const wid = R * 0.13;
                const grad = ctx.createLinearGradient(0, 0, -len, 0);
                grad.addColorStop(0, SS.hsl(hue, 95, 80, Math.min(1, alpha * 1.15)));
                grad.addColorStop(0.55, SS.hsl(hue + 12, 95, 76, alpha * 0.75));
                grad.addColorStop(1, SS.hsl(hue + 24, 95, 82, alpha * 0.2));
                ctx.fillStyle = grad;
                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.quadraticCurveTo(-len * 0.5, -wid, -len, 0);
                ctx.quadraticCurveTo(-len * 0.5, wid, 0, 0);
                ctx.fill();

                // Тонкий контур лепестка — ювелирная деталь
                ctx.strokeStyle = SS.hsl(hue + 20, 95, 78, alpha * 0.45);
                ctx.lineWidth = Math.max(0.7, m * 0.0011);
                ctx.stroke();
            } else if (layer.type === 'arc') {
                // Дуга, открытая наружу
                const rad = R * 0.28;
                ctx.strokeStyle = SS.hsl(hue, 90, 70, alpha * 0.8);
                ctx.lineWidth = Math.max(1, m * 0.0035);
                ctx.lineCap = 'round';
                ctx.beginPath();
                ctx.arc(-rad * 0.4, 0, rad, -1.15, 1.15);
                ctx.stroke();

                // Вторая, более тонкая дуга внутри
                ctx.strokeStyle = SS.hsl(hue + 25, 95, 82, alpha * 0.4);
                ctx.lineWidth = Math.max(0.6, m * 0.0014);
                ctx.beginPath();
                ctx.arc(-rad * 0.4, 0, rad * 0.68, -1.0, 1.0);
                ctx.stroke();
            } else if (layer.type === 'dot') {
                // Точка с ореолом
                const r = Math.max(1.2, m * 0.0055 * (0.7 + mod * 0.5));
                SS.glow(ctx, 0, 0, r * 5, SS.hsl(hue, 95, 65, 0.9), alpha * 0.55);
                ctx.fillStyle = SS.hsl(hue, 100, 88, alpha);
                ctx.beginPath();
                ctx.arc(0, 0, r, 0, SS.TAU);
                ctx.fill();
            } else if (layer.type === 'ray') {
                // Тонкий луч наружу
                const len = R * 0.30;
                const grad = ctx.createLinearGradient(0, 0, len * 0.2, 0);
                grad.addColorStop(0, SS.hsl(hue, 90, 75, alpha * 0.8));
                grad.addColorStop(1, SS.hsl(hue, 90, 75, 0));
                ctx.strokeStyle = grad;
                ctx.lineWidth = Math.max(0.6, m * 0.0013);
                ctx.beginPath();
                ctx.moveTo(-len, 0);
                ctx.lineTo(0, 0);
                ctx.stroke();
            }

            ctx.restore();
        }

        ctx.restore();
    },

    /** Центр: маленькая звезда с вращающимися лучами и ядром. */
    drawCenter(s, t, cx, cy, m, baseHue) {
        const { ctx } = s;
        const coreR = m * 0.022 * (1 + Math.sin(t * 1.6) * 0.12);

        ctx.save();
        ctx.translate(cx, cy);
        ctx.globalCompositeOperation = 'lighter';

        /* Вращающиеся лучи — 12 штук, разной длины */
        ctx.save();
        ctx.rotate(t * 0.22);
        for (let i = 0; i < 12; i++) {
            const ang = (i / 12) * SS.TAU;
            const len = m * (0.05 + 0.055 * Math.abs(Math.sin(i * 1.7 + t * 0.4)));
            ctx.save();
            ctx.rotate(ang);
            const grad = ctx.createLinearGradient(coreR, 0, len, 0);
            grad.addColorStop(0, SS.hsl(baseHue + 40, 100, 85, 0.75));
            grad.addColorStop(1, SS.hsl(baseHue + 40, 100, 85, 0));
            ctx.strokeStyle = grad;
            ctx.lineWidth = Math.max(1, m * 0.0022);
            ctx.beginPath();
            ctx.moveTo(coreR, 0);
            ctx.lineTo(len, 0);
            ctx.stroke();
            ctx.restore();
        }
        ctx.restore();

        /* Ядро: несколько слоёв свечения */
        SS.glow(ctx, 0, 0, m * 0.14, SS.hsl(baseHue + 60, 100, 70, 0.9), 0.32);
        SS.glow(ctx, 0, 0, m * 0.055, SS.hsl(baseHue + 80, 100, 82, 0.95), 0.6);

        const core = ctx.createRadialGradient(0, -coreR * 0.3, 0, 0, 0, coreR);
        core.addColorStop(0, 'rgba(255,255,255,0.98)');
        core.addColorStop(0.55, SS.hsl(baseHue + 70, 100, 82, 0.95));
        core.addColorStop(1, SS.hsl(baseHue + 70, 100, 65, 0));
        ctx.fillStyle = core;
        ctx.beginPath();
        ctx.arc(0, 0, coreR, 0, SS.TAU);
        ctx.fill();

        ctx.restore();
    },

    /** Пыль, медленно вращающаяся вокруг мандалы. */
    drawMotes(s, t, cx, cy, m, baseHue) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.motes.length; i++) {
            const p = s.motes[i];
            const ang = p.ang + t * p.sp;
            const rad = p.rad * m * (1 + Math.sin(t * 0.2 + p.ph) * 0.02);
            const x = cx + Math.cos(ang) * rad;
            const y = cy + Math.sin(ang) * rad;
            const a = p.a * (0.4 + 0.6 * Math.sin(t * 0.9 + p.ph));
            if (a < 0.01) continue;
            ctx.fillStyle = SS.hsl(baseHue + 150, 70, 85, a);
            ctx.beginPath();
            ctx.arc(x, y, p.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
