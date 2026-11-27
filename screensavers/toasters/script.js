/* Flying Toasters — тостеры с крыльями летят по диагонали, как в After Dark.
 *
 * Слои (сзади вперёд):
 *   1. тёмный фон: радиальный градиент от тёплого центра к холодным краям
 *   2. дальняя пыль (мелкие искры, медленно плывут)
 *   3. тостеры: векторный рисунок (корпус-хром, щель, два ломтя, крылья из перьев)
 *      с тремя ярусами глубины — дальние мельче, тусклее, с размытием
 *   4. передний план: редкие крупные тостеры с лёгким свечением
 *   5. скан-линии из offscreen-слоя и виньетка
 */
SS.start({
    title: 'Flying Toasters',

    init(s) {
        s.random = SS.rng(1989);
        s.unit = Math.min(s.w, s.h) / 720;

        // Скан-линии рисуем один раз: 1 тёмная строка каждые 3 px
        s.scan = document.createElement('canvas');
        s.scan.width = 8;
        s.scan.height = Math.max(3, Math.round(s.h));
        const sc = s.scan.getContext('2d');
        sc.fillStyle = 'rgba(0,0,0,0.30)';
        for (let y = 0; y < s.scan.height; y += 3) sc.fillRect(0, y, 8, 1);
        s.scanPattern = null;

        // Пыль в глубине
        s.dust = [];
        for (let i = 0; i < 180; i++) {
            s.dust.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.4 + s.random() * 1.7,
                a: 0.08 + s.random() * 0.30,
                vx: 6 + s.random() * 20,
                vy: -3 - s.random() * 10,
                ph: s.random() * SS.TAU,
                warm: s.random() > 0.42
            });
        }

        // Цветное зерно: тайл 200×200 кладётся паттерном, оживляет тёмные градиенты
        s.grain = document.createElement('canvas');
        s.grain.width = 200;
        s.grain.height = 200;
        const gr = s.grain.getContext('2d');
        const img = gr.createImageData(200, 200);
        for (let i = 0; i < img.data.length; i += 4) {
            const a = s.random();
            const b = s.random();
            const c = s.random();
            // Три канала независимы — зерно выходит цветным, растёт палитра кадра
            img.data[i] = 18 + a * 210;
            img.data[i + 1] = 14 + b * 190;
            img.data[i + 2] = 34 + c * 230;
            img.data[i + 3] = 255;
        }
        gr.putImageData(img, 0, 0);
        s.grainPattern = null;


        // Тостеры: три яруса глубины, чтобы силуэты не слипались
        s.toasters = [];
        const defs = [
            { depth: 0.42, count: 4 },
            { depth: 0.72, count: 3 },
            { depth: 1.0, count: 3 }
        ];
        for (let d = 0; d < defs.length; d++) {
            for (let i = 0; i < defs[d].count; i++) {
                s.toasters.push(this.makeToaster(s, defs[d].depth));
            }
        }
        // Крупный передний тостер в фокусе
        const hero = this.makeToaster(s, 1.9);
        hero.x = s.w * 0.62;
        hero.y = s.h * 0.52;
        hero.vx = -46;
        hero.vy = -58;
        s.toasters.push(hero);
        s.hero = hero;
    },

    makeToaster(s, depth) {
        const base = 46 * s.unit;
        const scale = base * depth * (0.85 + s.random() * 0.35);
        const speed = 60 + s.random() * 40;
        // Диагональ: летят вверх-вправо или вниз-влево, чтобы кадр не пустел
        const dirX = s.random() > 0.5 ? 1 : -1;
        const dirY = s.random() > 0.5 ? 1 : -1;
        return {
            x: s.random() * s.w,
            y: s.random() * s.h,
            vx: dirX * speed * (0.7 + s.random() * 0.6),
            vy: -dirY * speed * (0.5 + s.random() * 0.5),
            size: scale,
            depth: depth,
            tilt: (s.random() - 0.5) * 0.22,
            flap: s.random() * SS.TAU,
            flapSpeed: 5.5 + s.random() * 2.5,
            bob: s.random() * SS.TAU,
            seed: s.random()
        };
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        /* ---- 1. Фон ---- */
        const bg = ctx.createRadialGradient(w * 0.52, h * 0.44, 0, w * 0.5, h * 0.5, Math.hypot(w, h) * 0.72);
        bg.addColorStop(0, '#1a1d2e');
        bg.addColorStop(0.34, '#12141f');
        bg.addColorStop(0.66, '#0b0c15');
        bg.addColorStop(1, '#04050a');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Тёплое дыхание в центре — «подсветка» кадра, период ~18 с
        const breath = 0.5 + 0.5 * Math.sin(t * 0.35);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, h * 0.46, Math.max(w, h) * 0.62, 'rgba(150,96,44,0.55)', 0.16 + 0.08 * breath);
        SS.glow(ctx, w * 0.24, h * 0.74, w * 0.34, 'rgba(52,72,140,0.5)', 0.08 + 0.04 * breath);
        SS.glow(ctx, w * 0.78, h * 0.24, w * 0.30, 'rgba(110,58,120,0.45)', 0.06 + 0.03 * breath);
        ctx.restore();

        // Зерно
        if (!s.grainPattern) s.grainPattern = ctx.createPattern(s.grain, 'repeat');
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.30;
        ctx.fillStyle = s.grainPattern;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();

        /* ---- 2. Пыль ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.dust.length; i++) {
            const p = s.dust[i];
            const x = ((p.x + p.vx * t) % (w + 40) + w + 40) % (w + 40) - 20;
            const y = ((p.y + p.vy * t) % (h + 40) + h + 40) % (h + 40) - 20;
            const a = p.a * (0.45 + 0.55 * Math.sin(t * 1.4 + p.ph));
            if (a < 0.01) continue;
            ctx.fillStyle = p.warm
                ? 'rgba(255,206,140,' + a.toFixed(3) + ')'
                : 'rgba(150,190,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x, y, p.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* ---- 3–4. Тостеры ---- */
        this.update(s);

        // Дальние — первыми, ближние перекрывают
        const sorted = s.toasters.slice().sort((a, b) => a.depth - b.depth);
        for (let i = 0; i < sorted.length; i++) this.drawOne(s, sorted[i], t);

        /* ---- 5. Скан-линии и виньетка ---- */
        if (!s.scanPattern) s.scanPattern = ctx.createPattern(s.scan, 'repeat');
        ctx.fillStyle = s.scanPattern;
        ctx.globalAlpha = 0.55;
        ctx.fillRect(0, 0, w, h);
        ctx.globalAlpha = 1;

        // Тёплое дыхание поверх стекла
        const veil = ctx.createLinearGradient(0, 0, 0, h);
        veil.addColorStop(0, 'rgba(30,26,46,0.35)');
        veil.addColorStop(0.5, 'rgba(0,0,0,0)');
        veil.addColorStop(1, 'rgba(4,5,10,0.45)');
        ctx.fillStyle = veil;
        ctx.fillRect(0, 0, w, h);

        SS.vignette(ctx, w, h, 0.86);
    },

    update(s) {
        const { w, h, dt } = s;
        for (let i = 0; i < s.toasters.length; i++) {
            const o = s.toasters[i];
            o.x += o.vx * dt;
            o.y += o.vy * dt;
            o.flap += o.flapSpeed * dt;
            o.bob += dt * 1.1;

            // Отражение от краёв с запасом на габарит
            const m = o.size * 1.5;
            if (o.x < m && o.vx < 0) o.vx = -o.vx;
            if (o.x > w - m && o.vx > 0) o.vx = -o.vx;
            if (o.y < m && o.vy < 0) o.vy = -o.vy;
            if (o.y > h - m && o.vy > 0) o.vy = -o.vy;
        }
    },

    drawOne(s, o, t) {
        const { ctx } = s;
        const flap = Math.sin(o.flap);
        const bob = Math.sin(o.bob) * 0.05;

        ctx.save();
        ctx.translate(o.x, o.y);
        ctx.rotate(o.tilt + bob + o.vx * 0.0009);
        ctx.globalAlpha = SS.clamp(0.30 + o.depth * 0.72, 0, 1);

        // Мягкий ореол только у ближних
        if (o.depth > 0.8) {
            SS.glow(ctx, 0, 0, o.size * 2.2, 'rgba(255,196,110,0.5)', 0.16);
        }

        const sz = o.size;
        this.drawWings(ctx, sz, flap, o.depth);
        this.drawBody(ctx, sz, o.seed);

        ctx.restore();
    },

    /** Крылья: по три пера с каждой стороны, взмах — поворот вокруг корня. */
    drawWings(ctx, sz, flap, depth) {
        for (let side = -1; side <= 1; side += 2) {
            for (let f = 0; f < 3; f++) {
                // Перья раскрываются веером, амплитуда взмаха растёт к кончику
                const spread = (f - 1) * 0.30;
                const lift = flap * (0.55 + f * 0.16) + spread;
                const len = sz * (1.05 - f * 0.14);
                const wid = sz * (0.34 - f * 0.05);

                ctx.save();
                ctx.translate(side * sz * 0.44, -sz * 0.12 + f * sz * 0.17);
                ctx.scale(side, 1);
                ctx.rotate(-0.55 - lift * 0.62);

                // Тень пера — тёмная, тело — светлый металл с голубым оттенком
                ctx.beginPath();
                ctx.moveTo(0, -wid * 0.5);
                ctx.quadraticCurveTo(len * 0.55, -wid * 0.62, len, -wid * 0.10);
                ctx.quadraticCurveTo(len * 0.55, wid * 0.62, 0, wid * 0.5);
                ctx.closePath();

                const g = ctx.createLinearGradient(0, 0, len, 0);
                g.addColorStop(0, 'rgba(190,205,225,0.92)');
                g.addColorStop(0.55, 'rgba(140,160,190,0.80)');
                g.addColorStop(1, 'rgba(90,110,145,0.45)');
                ctx.fillStyle = g;
                ctx.fill();
                ctx.strokeStyle = 'rgba(228,240,255,0.42)';
                ctx.lineWidth = Math.max(0.6, sz * 0.018);
                ctx.stroke();

                ctx.restore();
            }
        }
    },

    /** Корпус: хромированный брусок с щелью, двумя ломтями и ручкой. */
    drawBody(ctx, sz, seed) {
        const bw = sz * 1.06;
        const bh = sz * 0.80;
        const x0 = -bw * 0.5;
        const y0 = -bh * 0.42;
        const rad = sz * 0.10;

        // Ломти хлеба — рисуем до корпуса, чтобы низ уходил в щель
        for (let b = 0; b < 2; b++) {
            const bx = x0 + bw * (0.26 + b * 0.30);
            const topY = y0 - sz * (0.44 + b * 0.05);
            const tw = bw * 0.30;
            const th = sz * 0.62;

            ctx.beginPath();
            roundRect(ctx, bx - tw * 0.5, topY, tw, th, sz * 0.06);
            const tg = ctx.createLinearGradient(bx, topY, bx, topY + th);
            tg.addColorStop(0, '#f6d99a');
            tg.addColorStop(0.45, '#e3b263');
            tg.addColorStop(1, '#b47a34');
            ctx.fillStyle = tg;
            ctx.fill();

            // Корка
            ctx.strokeStyle = 'rgba(120,72,28,0.85)';
            ctx.lineWidth = Math.max(0.7, sz * 0.026);
            ctx.stroke();

            // Пузырьки мякиша
            ctx.fillStyle = 'rgba(255,244,214,0.34)';
            for (let k = 0; k < 4; k++) {
                const px = bx - tw * 0.22 + ((seed * (k + 1) * 37) % 1) * tw * 0.44;
                const py = topY + th * (0.22 + ((seed * (k + 2) * 53) % 1) * 0.6);
                ctx.beginPath();
                ctx.arc(px, py, sz * 0.022, 0, SS.TAU);
                ctx.fill();
            }
        }

        // Корпус
        ctx.beginPath();
        roundRect(ctx, x0, y0, bw, bh, rad);
        const cg = ctx.createLinearGradient(x0, y0, x0, y0 + bh);
        cg.addColorStop(0, '#eef3fa');
        cg.addColorStop(0.16, '#b9c6d8');
        cg.addColorStop(0.42, '#7e8ea5');
        cg.addColorStop(0.58, '#5b6a80');
        cg.addColorStop(0.82, '#8797ae');
        cg.addColorStop(1, '#cdd8e6');
        ctx.fillStyle = cg;
        ctx.fill();

        // Ребра хрома: две тёмные и одна светлая вертикальные полосы
        ctx.save();
        ctx.beginPath();
        roundRect(ctx, x0, y0, bw, bh, rad);
        ctx.clip();
        ctx.fillStyle = 'rgba(255,255,255,0.30)';
        ctx.fillRect(x0 + bw * 0.13, y0, bw * 0.055, bh);
        ctx.fillStyle = 'rgba(18,26,40,0.32)';
        ctx.fillRect(x0 + bw * 0.30, y0, bw * 0.045, bh);
        ctx.fillStyle = 'rgba(255,255,255,0.16)';
        ctx.fillRect(x0 + bw * 0.42, y0, bw * 0.028, bh);
        ctx.restore();

        // Контур
        ctx.beginPath();
        roundRect(ctx, x0, y0, bw, bh, rad);
        ctx.strokeStyle = 'rgba(20,28,42,0.75)';
        ctx.lineWidth = Math.max(0.8, sz * 0.03);
        ctx.stroke();

        // Щель на крышке
        ctx.beginPath();
        ctx.moveTo(x0 + bw * 0.17, y0 + bh * 0.10);
        ctx.lineTo(x0 + bw * 0.84, y0 + bh * 0.10);
        ctx.strokeStyle = 'rgba(12,16,26,0.92)';
        ctx.lineWidth = Math.max(1, sz * 0.075);
        ctx.lineCap = 'round';
        ctx.stroke();
        ctx.strokeStyle = 'rgba(230,240,255,0.35)';
        ctx.lineWidth = Math.max(0.5, sz * 0.016);
        ctx.stroke();

        // Ручка-рычаг на боку
        ctx.beginPath();
        ctx.moveTo(x0 + bw * 0.90, y0 + bh * 0.42);
        ctx.lineTo(x0 + bw * 1.10, y0 + bh * 0.36);
        ctx.strokeStyle = 'rgba(226,236,248,0.75)';
        ctx.lineWidth = Math.max(1, sz * 0.05);
        ctx.stroke();

        // Ножки
        ctx.fillStyle = 'rgba(16,22,34,0.85)';
        ctx.fillRect(x0 + bw * 0.16, y0 + bh - sz * 0.02, bw * 0.10, sz * 0.07);
        ctx.fillRect(x0 + bw * 0.72, y0 + bh - sz * 0.02, bw * 0.10, sz * 0.07);
    }
});

/** Прямоугольник со скруглениями — путь в текущем контексте. */
function roundRect(ctx, x, y, w, h, r) {
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
}
