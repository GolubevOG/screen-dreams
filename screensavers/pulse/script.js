/* Pulse — пульс, расходящийся по сетке.
 *
 * Пространство — решётка узлов. От источника (или нескольких) регулярно
 * уходят волны; каждая волна на каждом узле поднимает свечение по закону
 * затухающего кольца. Узлы связаны линиями — они тоже разгораются, когда
 * на них проходит гребень. Так получается «сердцебиение» картинки.
 *
 * Слои: тёмный фон → сетка → волны (яркие узлы и связи) → ядро-источник →
 * виньетка.
 */
SS.start({
    title: 'Pulse',

    init(s) {
        s.random = SS.rng(1123);
        s.noise = SS.makeNoise(5463);

        /* Шаг сетки считаем от размера в layout */
        s.step = 0;
        s.nodes = [];
        s.edges = [];
        s._gridW = 0;
        s._gridH = 0;

        /* Источники волн: несколько точек, у каждой свой ритм */
        s.sources = [];
        s.waves = [];

        /* Базовый оттенок */
        s.hue = 190;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        const step = Math.max(34, Math.round(Math.min(w, h) / 18));
        if (s.step === step && s._gridW === w && s._gridH === h) return;
        s.step = step;
        s._gridW = w;
        s._gridH = h;

        s.cols = Math.ceil(w / step) + 2;
        s.rows = Math.ceil(h / step) + 2;

        /* Узлы: сетка с небольшим органическим сдвигом */
        s.nodes = [];
        for (let gy = 0; gy < s.rows; gy++) {
            for (let gx = 0; gx < s.cols; gx++) {
                const jx = (s.noise(gx * 0.4, gy * 0.4) - 0.5) * step * 0.28;
                const jy = (s.noise(gx * 0.4 + 31, gy * 0.4 + 17) - 0.5) * step * 0.28;
                s.nodes.push({
                    x: gx * step - step * 0.5 + jx,
                    y: gy * step - step * 0.5 + jy,
                    gx: gx,
                    gy: gy,
                    // Свой порог — узлы вспыхивают не одновременно
                    bias: s.noise(gx * 1.7 + 5, gy * 1.7 + 9)
                });
            }
        }

        /* Связи: только горизонтальные и вертикальные между соседями */
        s.edges = [];
        const idx = (gx, gy) => gy * s.cols + gx;
        for (let gy = 0; gy < s.rows; gy++) {
            for (let gx = 0; gx < s.cols; gx++) {
                if (gx + 1 < s.cols) s.edges.push([idx(gx, gy), idx(gx + 1, gy)]);
                if (gy + 1 < s.rows) s.edges.push([idx(gx, gy), idx(gx, gy + 1)]);
            }
        }

        /* Источники привязаны к долям экрана — переживают resize */
        const specs = [
            { fx: 0.5, fy: 0.5, period: 2.2, hueShift: 0 },
            { fx: 0.18, fy: 0.28, period: 3.4, hueShift: 55 },
            { fx: 0.82, fy: 0.74, period: 4.1, hueShift: -40 }
        ];
        s.sources = specs.map((sp) => ({
            x: sp.fx * w,
            y: sp.fy * h,
            period: sp.period,
            hueShift: sp.hueShift,
            timer: s.random() * sp.period
        }));
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        const m = Math.min(w, h);

        this.layout(s);

        /* Фон: глубокая синева */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.85);
        bg.addColorStop(0, '#0a1424');
        bg.addColorStop(0.5, '#050a14');
        bg.addColorStop(1, '#010204');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* Медленный дрейф оттенка */
        s.hue = (190 + Math.sin(t * 0.05) * 40) % 360;

        /* Порождение волн */
        for (let i = 0; i < s.sources.length; i++) {
            const src = s.sources[i];
            src.timer -= dt;
            if (src.timer <= 0) {
                src.timer = src.period;
                s.waves.push({
                    x: src.x,
                    y: src.y,
                    r: 0,
                    maxR: Math.hypot(w, h) * 0.9,
                    speed: m * 0.30,
                    hueShift: src.hueShift,
                    strength: 1
                });
            }
        }

        /* Волны: обновление */
        for (let i = s.waves.length - 1; i >= 0; i--) {
            const wv = s.waves[i];
            wv.r += wv.speed * dt;
            if (wv.r > wv.maxR) s.waves.splice(i, 1);
        }

        /* Яркость узла: сумма вкладов всех волн */
        const nodeGlow = new Float32Array(s.nodes.length);
        for (let i = 0; i < s.nodes.length; i++) {
            const n = s.nodes[i];
            let g = 0;
            for (let k = 0; k < s.waves.length; k++) {
                const wv = s.waves[k];
                const d = Math.hypot(n.x - wv.x, n.y - wv.y);
                // Гребень: узкое кольцо вокруг радиуса волны
                const band = Math.abs(d - wv.r);
                if (band < s.step * 2.4) {
                    const falloff = 1 - band / (s.step * 2.4);
                    // Затухание с расстоянием от источника
                    const distFade = 1 - Math.min(1, wv.r / wv.maxR) * 0.85;
                    g += falloff * falloff * distFade * wv.strength * 1.6;
                }
            }
            // Базовое свечение + пульс узла
            const idle = 0.10 + 0.06 * Math.sin(t * 1.1 + n.bias * SS.TAU);
            nodeGlow[i] = idle + Math.min(1.4, g);
        }

        /* Связи: яркость = среднее соседей */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineWidth = 1;
        for (let i = 0; i < s.edges.length; i++) {
            const e = s.edges[i];
            const a = s.nodes[e[0]];
            const b = s.nodes[e[1]];
            const gl = (nodeGlow[e[0]] + nodeGlow[e[1]]) * 0.5;
            if (gl < 0.14) continue;
            const alpha = Math.min(0.65, gl * 0.42);
            const hue = (s.hue + (a.bias - 0.5) * 60) % 360;
            ctx.strokeStyle = SS.hsl(hue, 85, 62, alpha);
            ctx.lineWidth = 0.6 + Math.min(1.4, gl * 1.1);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
        }
        ctx.restore();

        /* Узлы */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.nodes.length; i++) {
            const n = s.nodes[i];
            if (n.x < -s.step || n.x > w + s.step || n.y < -s.step || n.y > h + s.step) continue;
            const gl = nodeGlow[i];
            if (gl < 0.12) continue;

            const hue = (s.hue + (n.bias - 0.5) * 70) % 360;
            const r = 1.2 + gl * 2.4;

            if (gl > 0.55) {
                SS.glow(ctx, n.x, n.y, r * 9, SS.hsl(hue, 90, 65, 0.9), Math.min(0.5, gl * 0.28));
            }
            ctx.fillStyle = SS.hsl(hue, 80, Math.min(92, 55 + gl * 30), Math.min(1, 0.30 + gl * 0.55));
            ctx.beginPath();
            ctx.arc(n.x, n.y, r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* Ядро-источник: пульсирует в такт своему ритму */
        this.drawSources(s, t, m);

        SS.vignette(ctx, w, h, 0.86);
    },

    drawSources(s, t, m) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.sources.length; i++) {
            const src = s.sources[i];
            // Фаза: 0 сразу после импульса, 1 перед следующим
            const phase = 1 - src.timer / src.period;
            const beat = Math.exp(-phase * 5);
            const hue = (s.hue + src.hueShift + 360) % 360;

            SS.glow(ctx, src.x, src.y, m * (0.05 + beat * 0.06), SS.hsl(hue, 95, 65, 0.9), 0.22 + beat * 0.35);
            ctx.fillStyle = SS.hsl(hue, 90, 88, 0.55 + beat * 0.4);
            ctx.beginPath();
            ctx.arc(src.x, src.y, 2.2 + beat * 2.6, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
