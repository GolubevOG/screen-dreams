/* Confetti — праздничный зал с конфетти.
 *
 * Слои: тёплый градиент зала → два прожектора сверху (дышат яркостью) →
 * лёгкая пыль в воздухе → конфетти в двух ярус��х (дальние мелкие и тусклые,
 * ближние крупные с блеском на грани) → серпантин из волнистых лент →
 * виньетка. Пластинки вращаются по двум осям: ширина умножается на cos(угла),
 * поэтому бумажка «переворачивается» и вспыхивает бликом в такт.
 */
SS.start({
    title: 'Confetti',

    init(s) {
        s.random = SS.rng(777001);
        const rnd = s.random;

        // Палитра праздника: коралл, мята, золото, лаванда, бирюза
        s.colors = [
            [352, 88, 66],
            [168, 74, 62],
            [44, 96, 66],
            [268, 68, 70],
            [196, 88, 62],
            [22, 92, 66]
        ];

        s.pieces = [];
        for (let i = 0; i < 230; i++) {
            const d = Math.pow(rnd(), 0.7); // 0 — далеко, 1 — у стекла
            const c = s.colors[Math.floor(rnd() * s.colors.length)];
            s.pieces.push({
                d: d,
                x: rnd() * s.w,
                y: rnd() * s.h,
                w: (4 + rnd() * 7) * (0.55 + d * 0.9),
                h: (7 + rnd() * 9) * (0.55 + d * 0.9),
                v: 40 + d * 120 + rnd() * 40,
                drift: (rnd() - 0.5) * 34,
                rot: rnd() * SS.TAU,
                rotSpeed: (rnd() - 0.5) * 6,
                flip: rnd() * SS.TAU,
                flipSpeed: 2 + rnd() * 5,
                hue: c[0],
                sat: c[1],
                lit: c[2],
                ph: rnd() * SS.TAU
            });
        }
        s.pieces.sort((a, b) => a.d - b.d);

        // Серпантин: ленты, которые волнисто ниспадают
        s.streamers = [];
        for (let i = 0; i < 9; i++) {
            const c = s.colors[Math.floor(rnd() * s.colors.length)];
            s.streamers.push({
                x: rnd() * s.w,
                y: rnd() * s.h,
                len: 90 + rnd() * 190,
                amp: 8 + rnd() * 26,
                freq: 2 + rnd() * 4,
                v: 26 + rnd() * 44,
                rot: rnd() * SS.TAU,
                hue: c[0],
                sat: c[1],
                lit: c[2],
                ph: rnd() * SS.TAU,
                w: 2 + rnd() * 3
            });
        }

        // Пыль в воздухе — глубина
        s.dust = [];
        for (let i = 0; i < 110; i++) {
            s.dust.push({
                x: rnd() * s.w,
                y: rnd() * s.h,
                r: 0.5 + rnd() * 1.5,
                a: 0.05 + rnd() * 0.22,
                ph: rnd() * SS.TAU
            });
        }
    },

    frame(s) {
        const { ctx, w, h } = s;
        const breath = 0.9 + 0.1 * Math.sin(s.t * 0.3);

        // Зал: тёплый свет сверху, глубокий низ
        const bg = ctx.createLinearGradient(w * 0.35, 0, w * 0.65, h);
        bg.addColorStop(0, '#1d1830');
        bg.addColorStop(0.4, '#131024');
        bg.addColorStop(0.75, '#0a0817');
        bg.addColorStop(1, '#04030a');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Прожекторы сверху: два конуса света, слегка качаются
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.18, -h * 0.12, Math.max(w, h) * 0.95, 'rgba(130,180,255,0.7)', 0.30 * breath);
        SS.glow(ctx, w * 0.84, -h * 0.08, Math.max(w, h) * 0.85, 'rgba(255,180,130,0.7)', 0.26 * (1.7 - breath));
        SS.glow(ctx, w * 0.52, h * 1.02, Math.max(w, h) * 0.7, 'rgba(150,110,255,0.6)', 0.16 * breath);

        // Пыль
        for (let i = 0; i < s.dust.length; i++) {
            const p = s.dust[i];
            ctx.globalAlpha = p.a * (0.5 + 0.5 * Math.sin(s.t * 1.2 + p.ph));
            ctx.fillStyle = '#ffeccc';
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
        ctx.restore();

        // Дальние конфетти
        for (let i = 0; i < s.pieces.length; i++) {
            const p = s.pieces[i];
            if (p.d > 0.55) continue;
            updatePiece(s, p);
            drawPiece(ctx, p);
        }

        // Серпантин между ярусами
        drawStreamers(s);

        // Ближние конфетти
        for (let i = 0; i < s.pieces.length; i++) {
            const p = s.pieces[i];
            if (p.d <= 0.55) continue;
            updatePiece(s, p);
            drawPiece(ctx, p);
        }

        SS.vignette(ctx, w, h, 0.8);
    }
});

function updatePiece(s, p) {
    p.y += p.v * s.dt;
    p.x += (p.drift + Math.sin(s.t * 0.9 + p.ph) * 22) * s.dt;
    p.rot += p.rotSpeed * s.dt;
    p.flip += p.flipSpeed * s.dt;

    if (p.y - p.h > s.h) {
        p.y = -p.h * 1.5;
        p.x = s.random() * s.w;
    }
    if (p.x < -p.w * 2) p.x = s.w + p.w;
    if (p.x > s.w + p.w * 2) p.x = -p.w;
}

function drawPiece(ctx, p) {
    // Переворот по горизонтали: ширина сжимается, яркость вспыхивает на «ребре»
    const squash = Math.cos(p.flip);
    const edge = 1 - Math.abs(squash);
    const wdt = Math.max(0.6, p.w * Math.abs(squash));
    const lit = p.lit * (0.78 + p.d * 0.24) + edge * 22;

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.rot);

    if (p.d > 0.6) {
        // У ближних бумажек — маленький ореол, как от прожектора
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, 0, 0, p.w * 2.6, SS.hsl(p.hue, p.sat, p.lit, 0.5), 0.14 * p.d);
        ctx.restore();
    }

    ctx.beginPath();
    ctx.rect(-wdt * 0.5, -p.h * 0.5, wdt, p.h);
    ctx.fillStyle = SS.hsl(p.hue, p.sat, Math.min(92, lit), 0.62 + p.d * 0.36);
    ctx.fill();

    // Блик на грани и по кромке
    if (edge > 0.35 && p.d > 0.4) {
        ctx.strokeStyle = SS.hsl(p.hue + 14, 100, 92, (edge - 0.35) * 0.9 * p.d);
        ctx.lineWidth = 1;
        ctx.stroke();
    }

    ctx.restore();
}

function drawStreamers(s) {
    const { ctx } = s;
    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < s.streamers.length; i++) {
        const st = s.streamers[i];
        st.y += st.v * s.dt;
        if (st.y - st.len > s.h) {
            st.y = -st.len;
            st.x = s.random() * s.w;
        }

        ctx.save();
        ctx.translate(st.x, 0);
        ctx.beginPath();
        const steps = 16;
        for (let k = 0; k <= steps; k++) {
            const t = k / steps;
            const y = st.y - st.len * 0.5 + st.len * (t - 0.5);
            const x = Math.sin(t * st.freq * Math.PI + s.t * 1.6 + st.ph) * st.amp;
            if (k === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = SS.hsl(st.hue, st.sat, st.lit, 0.42);
        ctx.lineWidth = st.w;
        ctx.stroke();
        // Светлая кромка ленты
        ctx.strokeStyle = SS.hsl(st.hue + 10, 100, 88, 0.16);
        ctx.lineWidth = st.w * 0.4;
        ctx.stroke();
        ctx.restore();
    }
    ctx.restore();
}
