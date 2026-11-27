/* Chladni — фигуры Хладни: узоры из песчинок на вибрирующей пластине.
 *
 * Слои: тёмная металлическая пластина с бликом → песок, осевший плотными
 * линиями на узлах → пыль, летящая от вибрации → тень по краю → виньетка.
 *
 * Приём. Песок не «уползает в узлы» — узоры меняются быстрее, чем песчинки
 * успевают дойти, и они таскаются по всей пластине. Вместо этого считается
 * карта |функция формы| и точки ставятся с вероятностью, растущей у нулей:
 * получаются мягкие светлые полосы, сотканные из отдельных крупинок.
 */
SS.start({
    title: 'Chladni',

    init(s) {
        s.random = SS.rng(4242);
        s.sand = document.createElement('canvas');
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        s.cx = w * 0.5;
        s.cy = h * 0.5;
        s.R = Math.min(w, h) * 0.44;
        /* Сетка песка в пикселях, не зависит от размера окна */
        s.gw = w;
        s.gh = h;
        if (s.sand.width !== s.gw || s.sand.height !== s.gh) {
            s.sand.width = s.gw;
            s.sand.height = s.gh;
            s.sandCtx = s.sand.getContext('2d');
        }
    },

    /** Функция формы пластины: её ноль — узел, где оседает песок. */
    shape(u, v, m, n) {
        const pi = Math.PI;
        return Math.cos(m * pi * u) * Math.cos(n * pi * v)
            + Math.cos(n * pi * u) * Math.cos(m * pi * v);
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        this.layout(s);

        /* Моды меняются по одному шагу за ~2 с — узор перестраивается рывками,
         * как у настоящей пластины при перестройке частоты, и не расплывается */
        const m = 2 + (Math.floor(t * 0.35) % 4);
        const n = 2 + (Math.floor(t * 0.28 + 1.3) % 4);

        /* --- Пластина --- */
        const bg = ctx.createRadialGradient(s.cx - s.R * 0.3, s.cy - s.R * 0.35, 0, s.cx, s.cy, s.R * 1.4);
        bg.addColorStop(0, '#2a3040');
        bg.addColorStop(0.5, '#151922');
        bg.addColorStop(1, '#06080b');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* --- Песок --- */
        const g = s.sandCtx;
        g.clearRect(0, 0, w, h);
        g.fillStyle = 'rgb(240,214,164)';

        const rnd = Math.random;
        const target = Math.round((s.R * s.R * 0.55) / 26); /* крупинок на пластину */
        let placed = 0;
        let guard = 0;
        while (placed < target && guard < target * 12) {
            guard++;
            const a = rnd() * SS.TAU;
            const r = Math.sqrt(rnd()) * s.R;
            const x = s.cx + Math.cos(a) * r;
            const y = s.cy + Math.sin(a) * r;
            const f = Math.abs(this.shape(Math.cos(a) * (r / s.R), Math.sin(a) * (r / s.R), m, n));
            /* Около нуля f полоса принимается почти всегда */
            if (rnd() > 1 / (1 + f * f * 260)) continue;
            const size = 1 + rnd() * 1.3;
            g.fillRect(x, y, size, size);
            placed++;
        }

        ctx.drawImage(s.sand, 0, 0);

        /* Мягкое свечение от песка: пластина подсвечивает крупинки */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.35;
        ctx.drawImage(s.sand, 0, 0);
        ctx.restore();

        /* --- Пыль над пластиной --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 60; i++) {
            const a = t * (0.3 + (i % 7) * 0.05) + i * 2.399;
            const r = s.R * (0.15 + ((i * 37) % 100) / 100);
            const lift = 0.5 + 0.5 * Math.sin(t * 3.1 + i);
            ctx.globalAlpha = 0.08 + lift * 0.18;
            ctx.fillStyle = '#ffeecb';
            ctx.fillRect(s.cx + Math.cos(a) * r, s.cy + Math.sin(a) * r - lift * 7, 1.5, 1.5);
        }
        ctx.restore();

        /* --- Край пластины и виньетка --- */
        ctx.beginPath();
        ctx.arc(s.cx, s.cy, s.R, 0, SS.TAU);
        ctx.strokeStyle = 'rgba(170,190,220,0.10)';
        ctx.lineWidth = 1.2;
        ctx.stroke();

        SS.vignette(ctx, w, h, 0.9);
    }
});
