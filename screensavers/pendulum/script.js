/* Pendulum Wave — волновая машина из маятников.
 *
 * 24 маятника с чуть разными периодами. Все стартуют синхронно, но из-за
 * разницы частот постепенно расходятся: сначала волна, потом «змейка»,
 * потом хаос, потом снова синхрон. Полный цикл — около 30 секунд.
 *
 * Слои: подсветка сцены → шар-тени на «полу» → нити → шары со свечением →
 * отражение шаров → дымка и виньетка.
 */
SS.start({
    title: 'Pendulum Wave',

    init(s) {
        s.count = 24;
        s.basePeriod = 1.28;
        // Периоды: от basePeriod до basePeriod * 1.32 — даёт красивый цикл
        s.periods = [];
        for (let i = 0; i < s.count; i++) {
            const k = i / (s.count - 1);
            s.periods.push(s.basePeriod * (1 + k * 0.34));
        }

        // Полный цикл: общий наименьший «ритм» — момент, когда все снова в фазе
        s.cycle = 26;

        s.phase0 = 0.72;
        s.pivotY = 0;
        s.bobR = 0;
        s.spacing = 0;
        s.threadLen = 0;
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        const pivotY = h * 0.11;
        const spacing = (w * 0.80) / s.count;
        const bobR = Math.min(spacing * 0.44, h * 0.028);
        const threadLen = h * 0.60;
        const floorY = pivotY + threadLen + h * 0.10;

        /* Фон: тёмный зал с подсветкой сверху */
        const bg = ctx.createRadialGradient(w * 0.5, pivotY - h * 0.15, 0, w * 0.5, h * 0.55, Math.max(w, h) * 0.9);
        bg.addColorStop(0, '#101828');
        bg.addColorStop(0.35, '#0a0f1a');
        bg.addColorStop(1, '#020306');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Дыхание сцены: общая яркость
        const breath = 0.86 + 0.14 * Math.sin(t * 0.18);

        /* Положение шаров */
        const timeInCycle = (t + 6) % s.cycle;
        const bobs = [];
        for (let i = 0; i < s.count; i++) {
            // Качание: гармоническое, с затуханием и перезапуском в начале цикла
            const period = s.periods[i];
            const phase = (timeInCycle / period) * SS.TAU + s.phase0;
            const amp = 0.62; // радианы
            const angle = Math.sin(phase) * amp;
            // Затухание в конце цикла — плавный «вдох» перед новым
            const fade = SS.smoothstep(Math.min(1, (s.cycle - timeInCycle) / 2.2));
            const a = angle * (0.35 + 0.65 * fade);

            bobs.push({
                x: w * 0.10 + spacing * (i + 0.5) + Math.sin(a) * threadLen,
                y: pivotY + Math.cos(a) * threadLen,
                px: w * 0.10 + spacing * (i + 0.5),
                a: a
            });
        }

        this.drawFloor(s, floorY, bobs, bobR, w, h);
        this.drawThreads(s, pivotY, bobs);
        this.drawBobs(s, bobs, bobR, breath);
        this.drawReflections(s, floorY, bobs, bobR);

        SS.vignette(ctx, w, h, 0.86);
    },

    /** Мягкое пятно света на полу и тени от шаров. */
    drawFloor(s, floorY, bobs, bobR, w, h) {
        const { ctx } = s;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const band = ctx.createLinearGradient(0, floorY - h * 0.14, 0, h);
        band.addColorStop(0, 'rgba(60,90,140,0)');
        band.addColorStop(0.6, 'rgba(50,72,110,0.10)');
        band.addColorStop(1, 'rgba(30,40,70,0.04)');
        ctx.fillStyle = band;
        ctx.fillRect(0, floorY - h * 0.14, w, h);
        ctx.restore();

        // Тени
        for (let i = 0; i < bobs.length; i++) {
            const b = bobs[i];
            const dist = Math.abs(b.x - b.px) / (s.w * 0.06);
            const shrink = 1 / (1 + dist * 0.9);
            ctx.save();
            ctx.globalAlpha = 0.35 * shrink;
            ctx.fillStyle = '#000';
            ctx.beginPath();
            ctx.ellipse(b.x, floorY, bobR * 1.6 * shrink, bobR * 0.42 * shrink, 0, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }
    },

    drawThreads(s, pivotY, bobs) {
        const { ctx } = s;
        // Рама: тонкая линия, на которой висят маятники
        ctx.save();
        ctx.strokeStyle = 'rgba(120,145,180,0.22)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(bobs[0].px - 24, pivotY);
        ctx.lineTo(bobs[bobs.length - 1].px + 24, pivotY);
        ctx.stroke();

        for (let i = 0; i < bobs.length; i++) {
            const b = bobs[i];
            const grad = ctx.createLinearGradient(b.px, pivotY, b.x, b.y);
            grad.addColorStop(0, 'rgba(150,175,210,0.35)');
            grad.addColorStop(1, 'rgba(110,135,175,0.16)');
            ctx.strokeStyle = grad;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(b.px, pivotY);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();

            // Точка подвеса
            ctx.fillStyle = 'rgba(150,175,210,0.45)';
            ctx.beginPath();
            ctx.arc(b.px, pivotY, 1.8, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawBobs(s, bobs, bobR, breath) {
        const { ctx } = s;

        for (let i = 0; i < bobs.length; i++) {
            const b = bobs[i];
            // Цвет по позиции: холодный синий → тёплое золото
            const k = i / (bobs.length - 1);
            const hue = 205 + k * 145;
            const sat = 70 + k * 20;
            const light = 58 + Math.sin(b.a * 3) * 4;

            // Свечение
            SS.glow(ctx, b.x, b.y, bobR * 4.2, SS.hsl(hue, sat, 65, 1), 0.20 * breath);

            // Тело шара с бликом
            const body = ctx.createRadialGradient(
                b.x - bobR * 0.35, b.y - bobR * 0.4, bobR * 0.05,
                b.x, b.y, bobR
            );
            body.addColorStop(0, SS.hsl(hue, sat * 0.55, 92, 1));
            body.addColorStop(0.35, SS.hsl(hue, sat, light + 12, 1));
            body.addColorStop(0.85, SS.hsl(hue, sat + 8, light - 18, 1));
            body.addColorStop(1, SS.hsl(hue, sat, light - 30, 1));
            ctx.fillStyle = body;
            ctx.beginPath();
            ctx.arc(b.x, b.y, bobR, 0, SS.TAU);
            ctx.fill();

            // Тонкий ободок
            ctx.strokeStyle = SS.hsl(hue, sat, 80, 0.35);
            ctx.lineWidth = 1;
            ctx.stroke();

            // Блик
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            const spec = ctx.createRadialGradient(
                b.x - bobR * 0.38, b.y - bobR * 0.42, 0,
                b.x - bobR * 0.38, b.y - bobR * 0.42, bobR * 0.42
            );
            spec.addColorStop(0, 'rgba(255,255,255,0.55)');
            spec.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.fillStyle = spec;
            ctx.beginPath();
            ctx.arc(b.x - bobR * 0.38, b.y - bobR * 0.42, bobR * 0.42, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }
    },

    /** Отражение шаров в полу: сжатые эллипсы, гаснущие к низу. */
    drawReflections(s, floorY, bobs, bobR) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < bobs.length; i++) {
            const b = bobs[i];
            const k = i / (bobs.length - 1);
            const hue = 205 + k * 145;
            const height = s.h - floorY;
            const y = floorY + (b.y - floorY) * 0.12;

            for (let j = 0; j < 4; j++) {
                const p = j / 4;
                const ry = bobR * (0.30 - p * 0.06);
                const rx = bobR * (0.9 - p * 0.16);
                const yy = y + p * height * 0.16;
                const a = 0.13 * (1 - p);
                ctx.fillStyle = SS.hsl(hue, 70, 62, a);
                ctx.beginPath();
                ctx.ellipse(b.x, yy, rx, ry, 0, 0, SS.TAU);
                ctx.fill();
            }
        }
        ctx.restore();
    }
});
