/* Magnetic Field — силовые линии между полюсами.
 *
 * В кадре два диполя: у каждого положительный и отрицательный полюс.
 * Поле считается по закону обратных квадратов, B(p) = Σ q·(p−c)/|p−c|³.
 * Линии поля трассируются численно: из точки-затравки рядом с полюсом
 * шагаем по направлению поля, пока не вернёмся к полюсу или не выйдем
 * за кадр. Так получаются настоящие силовые линии, а не декоративные
 * кривые: они входят и выходят под правильными углами.
 *
 * Линии статичны — их геометрия не меняется. Живёт другое: вдоль линий
 * бегут световые пакеты, как частицы плазмы в магнитной ловушке. Плюс
 * полюса пульсируют, и вся картина дышит.
 *
 * Слои: фон → ореолы полюсов → слабые линии → бегущие пакеты → полюса →
 * виньетка.
 */
SS.start({
    title: 'Magnetic Field',

    init(s) {
        s.random = SS.rng(9021);
        s.lines = [];
        s._w = 0;
        s._h = 0;
        s.poles = [];
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.lines.length) return;
        s._w = w;
        s._h = h;

        const m = Math.min(w, h);

        /* Два диполя, разнесённые по кадру. Ось каждого наклонена —
         * так поле не выглядит симметричной картинкой из учебника. */
        const sep = m * 0.20;
        s.poles = [
            { x: w * 0.32, y: h * 0.40, q: 1, ang: -0.35 },
            { x: w * 0.32 + Math.cos(-0.35) * sep, y: h * 0.40 + Math.sin(-0.35) * sep, q: -1, ang: -0.35 },
            { x: w * 0.68, y: h * 0.62, q: 1, ang: 2.5 },
            { x: w * 0.68 + Math.cos(2.5) * sep * 1.15, y: h * 0.62 + Math.sin(2.5) * sep * 1.15, q: -1, ang: 2.5 }
        ];

        this.buildLines(s, m);
    },

    /** Поле в точке: сумма вкладов всех полюсов. */
    field(s, x, y, out) {
        let bx = 0;
        let by = 0;
        for (let i = 0; i < s.poles.length; i++) {
            const p = s.poles[i];
            const dx = x - p.x;
            const dy = y - p.y;
            const r2 = dx * dx + dy * dy;
            const r = Math.sqrt(r2);
            if (r < 1e-3) continue;
            const k = p.q / (r2 * r);
            bx += dx * k;
            by += dy * k;
        }
        out.x = bx;
        out.y = by;
        return out;
    },

    /**
     * Трассировка линий. Затравки ставим колечком вокруг каждого
     * положительного полюса — линии выходят из него веером.
     */
    buildLines(s, m) {
        const tmp = { x: 0, y: 0 };
        const lines = [];
        const bbox = { x0: -m * 0.35, y0: -m * 0.35, x1: s.w + m * 0.35, y1: s.h + m * 0.35 };

        const trace = (sx, sy, dir) => {
            const pts = [];
            let x = sx;
            let y = sy;
            const step = Math.max(2.2, m * 0.0042);
            const maxPts = 260;

            for (let i = 0; i < maxPts; i++) {
                pts.push(x, y);
                this.field(s, x, y, tmp);
                const len = Math.hypot(tmp.x, tmp.y);
                if (len < 1e-9) break;
                x += (tmp.x / len) * step * dir;
                y += (tmp.y / len) * step * dir;

                if (x < bbox.x0 || x > bbox.x1 || y < bbox.y0 || y > bbox.y1) break;

                /* Дошли до полюса — линия замкнулась на заряд, дальше не идём */
                let hit = false;
                for (let k = 0; k < s.poles.length; k++) {
                    const p = s.poles[k];
                    if (Math.hypot(x - p.x, y - p.y) < step * 1.6) { hit = true; break; }
                }
                if (hit) break;
            }

            return pts;
        };

        /* Затравки вокруг положительных полюсов */
        for (let pi = 0; pi < s.poles.length; pi++) {
            const pole = s.poles[pi];
            if (pole.q < 0) continue;

            const seeds = 22;
            for (let k = 0; k < seeds; k++) {
                /* Угол: полный круг, но с неравномерностью — линии не веером
                 * из транспортира, а живее */
                const a = (k / seeds) * SS.TAU + (s.random() - 0.5) * 0.06;
                const r0 = m * (0.018 + s.random() * 0.012);
                const sx = pole.x + Math.cos(a) * r0;
                const sy = pole.y + Math.sin(a) * r0;

                const pts = trace(sx, sy, 1);

                /* Обратная половина: от затравки в противоположную сторону,
                 * чтобы линия выходила из полюса целиком, а не обрубком */
                const back = trace(sx, sy, -1);
                if (back.length > 2) {
                    // back идёт от затравки к полюсу, разворачиваем и клеим
                    const rev = [];
                    for (let i = back.length - 2; i >= 0; i -= 2) {
                        rev.push(back[i], back[i + 1]);
                    }
                    rev.push.apply(rev, pts);
                    lines.push(rev);
                } else {
                    lines.push(pts);
                }
            }
        }

        /* Фаза бегущего пакета и скорость — у каждой линии свои */
        s.lines = lines
            .filter((p) => p.length >= 8)
            .map((pts) => {
                /* Длину в точках знаем: считаем длину в пикселях для скорости */
                let len = 0;
                for (let i = 2; i < pts.length; i += 2) {
                    len += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
                }
                return {
                    pts: pts,
                    count: pts.length / 2,
                    len: len,
                    phase: s.random(),
                    speed: 0.10 + s.random() * 0.22,
                    width: 0.8 + s.random() * 0.7,
                    bright: 0.45 + s.random() * 0.55
                };
            });
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        /* Фон: почти чёрный, с холодным градиентом */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.85);
        bg.addColorStop(0, '#070d18');
        bg.addColorStop(0.5, '#04070d');
        bg.addColorStop(1, '#010203');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* Ореолы полюсов: положительные — тёплые, отрицательные — холодные */
        const m = Math.min(w, h);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.poles.length; i++) {
            const p = s.poles[i];
            const beat = 0.85 + 0.15 * Math.sin(t * 1.25 + i * 1.9);
            const warm = p.q > 0;
            const hue = warm ? 22 : 205;
            /* Два ореола: широкий «туман поля» и плотное ядро */
            SS.glow(ctx, p.x, p.y, m * 0.34 * beat, SS.hsl(hue, 85, 55, 0.9), 0.09 * beat);
            SS.glow(ctx, p.x, p.y, m * 0.16 * beat, SS.hsl(hue, 90, 60, 0.9), 0.22 * beat);
        }
        ctx.restore();

        /* Слабые линии поля */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';

        /* Три прохода: мягкий ореол, тело, тонкая яркая нить.
         * Без этого силовые линии теряются на фоне, и видны только
         * бегущие пакеты — картинка рассыпается на пунктир. */
        const passes = [
            { a: 0.045, w: 4.2 },
            { a: 0.16, w: 1.8 },
            { a: 0.34, w: 0.8 }
        ];
        for (let pass = 0; pass < passes.length; pass++) {
            const ps = passes[pass];
            for (let i = 0; i < s.lines.length; i++) {
                const ln = s.lines[i];
                const pts = ln.pts;
                ctx.strokeStyle = 'rgba(120,180,240,' + (ps.a * ln.bright).toFixed(3) + ')';
                ctx.lineWidth = Math.max(0.5, ln.width * ps.w * 0.8);
                ctx.beginPath();
                ctx.moveTo(pts[0], pts[1]);
                for (let k = 2; k < pts.length; k += 2) ctx.lineTo(pts[k], pts[k + 1]);
                ctx.stroke();
            }
        }
        ctx.restore();

        /* Бегущие пакеты вдоль линий */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        for (let i = 0; i < s.lines.length; i++) {
            const ln = s.lines[i];
            ln.phase += dt * ln.speed;
            if (ln.phase > 1) ln.phase -= 1;

            const n = ln.count;
            /* Голова пакета в индексе, хвост отстаёт: окно ~18% длины */
            const head = Math.floor(ln.phase * n);
            const win = Math.max(4, Math.floor(n * 0.16));

            const pts = ln.pts;
            ctx.beginPath();
            let started = false;
            for (let k = 0; k < win; k++) {
                const idx = head - k;
                if (idx < 0) break;
                const x = pts[idx * 2];
                const y = pts[idx * 2 + 1];
                if (!started) { ctx.moveTo(x, y); started = true; }
                else ctx.lineTo(x, y);
            }
            if (!started) continue;

            /* Яркость хвоста затухает — пакет похож на комету */
            const hue = 190 + 40 * Math.sin(i * 0.7);
            ctx.strokeStyle = SS.hsl(hue, 85, 72, 0.55 * ln.bright);
            ctx.lineWidth = Math.max(1.1, ln.width * 1.5);
            ctx.stroke();

            /* Голова: яркая точка с ореолом */
            if (head >= 0 && head < n) {
                const hx = pts[head * 2];
                const hy = pts[head * 2 + 1];
                ctx.fillStyle = SS.hsl(hue + 15, 60, 95, 0.85 * ln.bright);
                ctx.beginPath();
                ctx.arc(hx, hy, Math.max(1.5, m * 0.0032), 0, SS.TAU);
                ctx.fill();
                SS.glow(ctx, hx, hy, m * 0.022, SS.hsl(hue, 90, 70, 0.9), 0.25 * ln.bright);
            }
        }
        ctx.restore();

        /* Полюса: точка и подпись полярности */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.poles.length; i++) {
            const p = s.poles[i];
            const warm = p.q > 0;
            const hue = warm ? 22 : 205;
            const beat = 0.85 + 0.15 * Math.sin(t * 1.25 + i * 1.9);

            SS.glow(ctx, p.x, p.y, m * 0.045 * beat, SS.hsl(hue, 95, 65, 0.95), 0.45 * beat);

            /* Ядро: крестик у плюса, чёрточка у минуса — читается полярность */
            ctx.strokeStyle = SS.hsl(hue, 70, 95, 0.9);
            ctx.lineWidth = Math.max(1.6, m * 0.0034);
            const arm = m * 0.011;
            ctx.beginPath();
            ctx.moveTo(p.x - arm, p.y);
            ctx.lineTo(p.x + arm, p.y);
            if (warm) {
                ctx.moveTo(p.x, p.y - arm);
                ctx.lineTo(p.x, p.y + arm);
            }
            ctx.stroke();
        }
        ctx.restore();

        SS.vignette(ctx, w, h, 0.88);
    }
});
