/* Starfield — гиперпрыжок сквозь звёздное поле.
 *
 * 3D-звёзды летят на камеру по перспективной проекции. Скорость дышит:
 * медленный дрейф, ускорение к «прыжку», торможение. Цвет звезды зависит от
 * температуры, яркость и длина штриха — от скорости. Плюс два слоя туманности
 * (дальний и ближний параллакс) и блик объектива.
 */
SS.start({
    title: 'Starfield',

    init(s) {
        s.noise = SS.makeNoise(2024);
        s.random = SS.rng(90210);

        s.count = 2600;
        s.depth = 1400;
        s.stars = [];
        for (let i = 0; i < s.count; i++) {
            s.stars.push({
                x: (s.random() - 0.5) * 3000,
                y: (s.random() - 0.5) * 3000,
                z: s.random() * s.depth,
                // Температура: 0 — холодная голубая, 1 — горячая бело-жёлтая
                temp: Math.pow(s.random(), 1.6),
                size: 0.4 + s.random() * 1.5
            });
        }

        // Туманность: облака на двух глубинах
        s.clouds = [];
        for (let i = 0; i < 46; i++) {
            const far = i < 30;
            s.clouds.push({
                x: s.random(),
                y: s.random(),
                r: (far ? 0.20 : 0.34) + s.random() * (far ? 0.16 : 0.26),
                hue: far ? 205 + s.random() * 45 : 265 + s.random() * 45,
                alpha: far ? 0.10 + s.random() * 0.08 : 0.075 + s.random() * 0.07,
                depth: far ? 0.25 : 1,
                drift: 0.004 + s.random() * 0.012,
                phase: s.random() * SS.TAU
            });
        }

        s.travel = 0;
        s.speed = 0.35;
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        // Скорость: базовый дрейф + периодический «прыжок»
        const cycle = (Math.sin(t * 0.055) * 0.5 + 0.5);
        const surge = Math.pow(cycle, 3.2);
        const target = 0.18 + surge * 2.4;
        s.speed += (target - s.speed) * Math.min(1, s.dt * 1.6);

        /* Фон: глубокий космос */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.78);
        bg.addColorStop(0, '#080c1c');
        bg.addColorStop(0.45, '#05070f');
        bg.addColorStop(1, '#010207');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        this.drawClouds(s, t, s.speed);
        this.drawStars(s);
        this.drawSpeedLines(s);
        this.drawLensFlare(s, t);

        SS.vignette(ctx, w, h, 0.9);
    },

    drawClouds(s, t, speed) {
        const { ctx, w, h } = s;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.clouds.length; i++) {
            const c = s.clouds[i];
            // Параллакс: ближние плывут быстрее
            const drift = (t * c.drift * c.depth) % 1;
            const x = (((c.x + drift) % 1.2) - 0.1) * w;
            const y = c.y * h + Math.sin(t * 0.07 + c.phase) * h * 0.02;
            const pulse = 0.75 + 0.25 * Math.sin(t * 0.12 + c.phase);
            const r = c.r * Math.min(w, h) * (1 + speed * 0.08 * c.depth);
            SS.glow(ctx, x, y, r, SS.hsl(c.hue, 70, 60, 1), c.alpha * pulse);
        }
        ctx.restore();
    },

    drawStars(s) {
        const { ctx, w, h } = s;
        const focal = Math.min(w, h) * 0.62;
        const cx = w * 0.5;
        const cy = h * 0.5;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';

        for (let i = 0; i < s.count; i++) {
            const st = s.stars[i];

            st.z -= s.speed * 60 * Math.min(3, 1 + st.z / s.depth) * 1.4;

            if (st.z < 1) {
                st.z += s.depth;
                st.x = (Math.random() - 0.5) * 3000;
                st.y = (Math.random() - 0.5) * 3000;
            }
            // Изредка звезда «пролетает» мимо — сдвигаем к центру при перерождении
            const k = focal / st.z;
            const sx = cx + st.x * k;
            const sy = cy + st.y * k;

            if (sx < -60 || sx > w + 60 || sy < -60 || sy > h + 60) continue;

            const closeness = 1 - st.z / s.depth;
            const bright = Math.pow(closeness, 1.6);
            const size = st.size * (0.4 + closeness * 2.6);

            // Цвет: голубой → белый → тёплый
            const hue = 210 - st.temp * 30;
            const sat = 45 + st.temp * 10;
            const light = 88 + st.temp * 8;

            // Штрих: чем быстрее, тем длиннее след
            const stretch = s.speed * closeness * 26;
            const px = cx + st.x * (focal / (st.z + stretch * 4));
            const py = cy + st.y * (focal / (st.z + stretch * 4));

            ctx.strokeStyle = SS.hsl(hue, sat, light, Math.min(1, 0.25 + bright * 0.95));
            ctx.lineWidth = Math.max(0.5, size * 0.55);
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(px, py);
            ctx.stroke();

            if (size > 1.8) {
                SS.glow(ctx, sx, sy, size * 5, SS.hsl(hue, sat, light, 1), bright * 0.35);
            }
        }

        ctx.restore();
    },

    /** Радиальные штрихи от центра — ощущение движения на высокой скорости. */
    drawSpeedLines(s) {
        if (s.speed < 0.8) return;
        const { ctx, w, h } = s;
        const cx = w * 0.5;
        const cy = h * 0.5;
        const maxR = Math.hypot(w, h) * 0.55;
        const strength = Math.min(1, (s.speed - 0.8) / 1.8);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 110; i++) {
            const a = (i / 110) * SS.TAU + s.travel * 0.002 + i * 0.13;
            const inner = maxR * (0.42 + ((i * 0.37 + s.t * 0.4) % 1) * 0.4);
            const outer = inner + maxR * 0.16 * strength;
            const alpha = 0.05 * strength * (1 - inner / maxR);
            ctx.strokeStyle = 'rgba(150,190,255,' + alpha.toFixed(3) + ')';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
            ctx.lineTo(cx + Math.cos(a) * outer, cy + Math.sin(a) * outer);
            ctx.stroke();
        }
        ctx.restore();
    },

    /** Блик объектива: ореол и «вуаль» от ярких звёзд у центра. */
    drawLensFlare(s, t) {
        const { ctx, w, h } = s;
        const cx = w * 0.5 + Math.sin(t * 0.09) * w * 0.06;
        const cy = h * 0.5 + Math.cos(t * 0.07) * h * 0.05;
        const power = Math.min(1, Math.max(0, (s.speed - 0.6) / 2));

        if (power <= 0.02) return;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, cx, cy, Math.min(w, h) * 0.30, 'rgba(120,170,255,1)', 0.07 * power);
        SS.glow(ctx, cx, cy, Math.min(w, h) * 0.10, 'rgba(200,225,255,1)', 0.16 * power);

        // Паразитные блики вдоль оси
        for (let i = 1; i <= 4; i++) {
            const f = 0.22 + i * 0.16;
            const bx = cx + (w * 0.5 - cx) * f * 1.6;
            const by = cy + (h * 0.5 - cy) * f * 1.6;
            const r = Math.min(w, h) * (0.03 + i * 0.014);
            const hue = 210 + i * 26;
            SS.glow(ctx, bx, by, r, SS.hsl(hue, 85, 65, 1), 0.12 * power);
        }
        ctx.restore();
    }
});
