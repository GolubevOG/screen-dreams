/* Stars — глубокое звёздное небо.
 *
 * Четыре слоя звёзд на разной глубине: дальние мелкие и тусклые, ближние
 * крупные с дифракционными лучиками. Через кадр идёт полоса Млечного пути —
 * плотное облако пыли из шума. Редко проносятся метеоры.
 *
 * Слои: градиент неба → Млечный путь (offscreen, blur) → звёзды по слоям →
 * туманность → метеоры → виньетка.
 */
SS.start({
    title: 'Stars',

    init(s) {
        s.random = SS.rng(3181);
        s.noise = SS.makeNoise(7722);

        /* Слои: [количество, размер, яркость, скорость мерцания] */
        const layerSpec = [
            [900, 0.5, 0.24, 0.5],
            [420, 0.85, 0.42, 0.8],
            [160, 1.4, 0.62, 1.1],
            [46, 2.2, 0.9, 1.5]
        ];

        s.layers = [];
        for (let l = 0; l < layerSpec.length; l++) {
            const spec = layerSpec[l];
            const stars = [];
            for (let i = 0; i < spec[0]; i++) {
                stars.push({
                    x: s.random(),
                    y: s.random(),
                    r: spec[1] * (0.6 + s.random() * 0.8),
                    a: spec[2] * (0.5 + s.random() * 0.5),
                    ph: s.random() * SS.TAU,
                    sp: spec[3] * (0.4 + s.random() * 0.9),
                    // Цвет: голубые, белые, тёплые — как настоящие звёзды
                    hue: s.random() < 0.25 ? 35 : s.random() < 0.5 ? 210 : 0,
                    sat: 20 + s.random() * 45
                });
            }
            s.layers.push({ stars: stars, big: spec[1] > 1.2 });
        }

        /* Млечный путь: полоса из шума, рисуем один раз в половинном слое */
        s.milky = document.createElement('canvas');
        s.milky.width = Math.max(2, Math.round(s.w / 2));
        s.milky.height = Math.max(2, Math.round(s.h / 2));
        this.buildMilkyWay(s);

        /* Метеоры */
        s.meteors = [];
        s.meteorTimer = 1.5;
    },

    /**
     * Полоса Млечного пути на отдельном холсте в половинном разрешении.
     *
     * Ключевой момент: у полосы должна быть ШИРИНА. Если на каждом шаге
     * вдоль оси рисовать одну точку, получается пунктир из пятен, а не
     * полоса. Поэтому на каждом шаге раскладываем несколько пятен
     * поперёк оси с гауссовым весом — так появляется мягкое тело
     * полосы, а сверху идёт шум, который даёт сгустки и разрывы.
     */
    buildMilkyWay(s) {
        const g = s.milky.getContext('2d');
        const bw = s.milky.width;
        const bh = s.milky.height;
        g.clearRect(0, 0, bw, bh);
        g.globalCompositeOperation = 'lighter';

        /* Ось полосы: левый низ → правый верх, с выходом за габариты */
        const ax = bw * 1.24;
        const ay = -bh * 0.84;
        const alen = Math.hypot(ax, ay) || 1;
        /* Нормаль к оси — вдоль неё раскладываем ширину */
        const nx = -ay / alen;
        const ny = ax / alen;
        const halfWidth = bh * 0.13;

        const steps = 620;
        for (let i = 0; i < steps; i++) {
            const p = i / steps;
            const bx = -bw * 0.12 + ax * p;
            const by = bh * 0.92 + ay * p;

            /* Шум вдоль оси: сгустки газа и тёмные разрывы */
            const n = s.noise(p * 6.4, 1.7);
            if (n < 0.30) continue;

            /* Базовый размер пятна задаёт толщину полосы */
            const baseR = (bh * 0.038 + n * bh * 0.070);
            const baseA = (n - 0.30) * 0.045;

            /* Поперёк оси: 5 проб с гауссовым весом */
            for (let k = -2; k <= 2; k++) {
                const off = (k / 2) * halfWidth;
                const wgt = Math.exp(-(k * k) / 2.4);
                const r = baseR * (0.6 + wgt * 0.4);
                const a = baseA * wgt;
                if (a < 0.0015) continue;

                const px = bx + nx * off;
                const py = by + ny * off;

                const grad = g.createRadialGradient(px, py, 0, px, py, r);
                grad.addColorStop(0, 'rgba(214,222,250,' + a.toFixed(4) + ')');
                grad.addColorStop(0.45, 'rgba(178,193,238,' + (a * 0.45).toFixed(4) + ')');
                grad.addColorStop(1, 'rgba(150,172,230,0)');
                g.fillStyle = grad;
                g.beginPath();
                g.arc(px, py, r, 0, SS.TAU);
                g.fill();
            }
        }
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;

        /* Небо: тёмно-синий с градиентом, чуть светлее вверху */
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#080d1e');
        sky.addColorStop(0.45, '#050916');
        sky.addColorStop(1, '#02030a');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        const breath = 0.88 + 0.12 * Math.sin(t * 0.07);

        /* Млечный путь с мягким размытием */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(5 * s.quality) + 'px)';
        ctx.globalAlpha = breath;
        ctx.drawImage(s.milky, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        /* Туманности: два больших цветных пятна для живости */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.22, h * 0.28, Math.min(w, h) * 0.5, 'rgba(90,120,220,0.9)', 0.10 * breath);
        SS.glow(ctx, w * 0.78, h * 0.68, Math.min(w, h) * 0.42, 'rgba(170,90,190,0.9)', 0.09 * breath);
        ctx.restore();

        /* Звёзды по слоям */
        for (let l = 0; l < s.layers.length; l++) {
            this.drawLayer(s, s.layers[l], t);
        }

        this.updateMeteors(s, dt, t);

        SS.vignette(ctx, w, h, 0.8);
    },

    drawLayer(s, layer, t) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < layer.stars.length; i++) {
            const st = layer.stars[i];
            const a = st.a * (0.45 + 0.55 * Math.sin(t * st.sp + st.ph));
            if (a < 0.02) continue;

            const px = st.x * w;
            const py = st.y * h;

            if (layer.big) {
                // Крупные звёзды: свечение плюс дифракционные лучики
                SS.glow(ctx, px, py, st.r * 9, SS.hsl(st.hue, st.sat, 78, 0.9), a * 0.22);
                ctx.fillStyle = SS.hsl(st.hue, st.sat * 0.5, 96, a);
                ctx.beginPath();
                ctx.arc(px, py, st.r, 0, SS.TAU);
                ctx.fill();

                // Лучики — только у самых ярких, редко
                if (st.r > 1.9) {
                    ctx.strokeStyle = SS.hsl(st.hue, st.sat * 0.4, 90, a * 0.4);
                    ctx.lineWidth = 0.8;
                    const len = st.r * 6;
                    ctx.beginPath();
                    ctx.moveTo(px - len, py);
                    ctx.lineTo(px + len, py);
                    ctx.moveTo(px, py - len);
                    ctx.lineTo(px, py + len);
                    ctx.stroke();
                }
            } else {
                ctx.fillStyle = SS.hsl(st.hue, st.sat, 88, a);
                ctx.beginPath();
                ctx.arc(px, py, st.r, 0, SS.TAU);
                ctx.fill();
            }
        }
        ctx.restore();
    },

    /** Метеоры: появляются редко, летят по диагонали и гаснут. */
    updateMeteors(s, dt, t) {
        const { ctx, w, h } = s;

        s.meteorTimer -= dt;
        if (s.meteorTimer <= 0 && s.meteors.length < 3) {
            s.meteorTimer = 4 + s.random() * 9;
            const startX = s.random() * 0.9;
            s.meteors.push({
                x: startX,
                y: s.random() * 0.35,
                vx: 0.22 + s.random() * 0.25,
                vy: 0.12 + s.random() * 0.14,
                life: 1,
                len: 0.08 + s.random() * 0.1
            });
        }

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = s.meteors.length - 1; i >= 0; i--) {
            const m = s.meteors[i];
            m.x += m.vx * dt;
            m.y += m.vy * dt;
            m.life -= dt * 0.85;
            if (m.life <= 0) {
                s.meteors.splice(i, 1);
                continue;
            }

            const x1 = m.x * w;
            const y1 = m.y * h;
            const x0 = x1 - m.len * w;
            const y0 = y1 - m.len * h * (m.vy / m.vx);

            const grad = ctx.createLinearGradient(x0, y0, x1, y1);
            grad.addColorStop(0, 'rgba(150,190,255,0)');
            grad.addColorStop(0.75, 'rgba(200,225,255,' + (m.life * 0.5).toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(255,255,255,' + m.life.toFixed(3) + ')');
            ctx.strokeStyle = grad;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            ctx.stroke();

            SS.glow(ctx, x1, y1, 18, 'rgba(220,235,255,1)', m.life * 0.5);
        }
        ctx.restore();
    }
});
