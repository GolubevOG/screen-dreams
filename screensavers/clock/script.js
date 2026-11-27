/* Clock — цифровые часы с радужным свечением.
 *
 * Слои: глубокий градиент ночи → центральный ореол → циферблат с 60 делениями
 * и тремя стрелками → цифры времени с аддитивным свечением и тонкой обводкой →
 * искры по кругу → виньетка. Hue смещается медленно по кругу (период ~25 с),
 * так что радуга не «шумит», а плавно перетекает через циферблат.
 */
SS.start({
    title: 'Clock',

    init(s) {
        s.random = SS.rng(4242);
        const rnd = s.random;

        // Искры на орбите — глубина сцены
        s.sparks = [];
        for (let i = 0; i < 90; i++) {
            s.sparks.push({
                x: rnd() * s.w,
                y: rnd() * s.h,
                r: 0.5 + rnd() * 1.6,
                a: 0.06 + rnd() * 0.24,
                ph: rnd() * SS.TAU,
                sp: 0.3 + rnd() * 1.2
            });
        }
    },

    frame(s) {
        const { ctx, w, h } = s;
        const cx = w * 0.5;
        const cy = h * 0.5;
        const R = Math.min(w, h) * 0.36;
        const now = new Date();

        // Часы дышат по размеру на 3 % — период ~14 с
        const breath = 1 + 0.03 * Math.sin(s.t * 0.45);
        const baseHue = (s.t * 14) % 360;

        // Фон
        const bg = ctx.createRadialGradient(cx, cy * 0.92, 0, cx, cy, Math.max(w, h) * 0.85);
        bg.addColorStop(0, '#101a2e');
        bg.addColorStop(0.35, '#0a1120');
        bg.addColorStop(0.7, '#050912');
        bg.addColorStop(1, '#010306');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Искры
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.sparks.length; i++) {
            const p = s.sparks[i];
            ctx.globalAlpha = p.a * (0.5 + 0.5 * Math.sin(s.t * p.sp + p.ph));
            ctx.fillStyle = i % 3 === 0 ? '#8ef0d8' : '#cfe0ff';
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
        ctx.restore();

        // Центральный ореол — свет за цифрами
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, cx, cy, R * 2.1, SS.hsl((baseHue + 170) % 360, 80, 55, 0.5), 0.13 * breath);
        SS.glow(ctx, cx, cy, R * 1.05, SS.hsl((baseHue + 30) % 360, 90, 60, 0.55), 0.10 * breath);
        ctx.restore();

        const radius = R * breath;
        drawDial(s, cx, cy, radius, now, baseHue);
        drawDigits(s, cx, cy, radius, now, baseHue, breath);

        SS.vignette(ctx, w, h, 0.86);
    }
});

function drawDial(s, cx, cy, radius, now, baseHue) {
    const { ctx } = s;

    // Деления: длинные каждые 5, короткие между ними
    for (let i = 0; i < 60; i++) {
        const a = (i / 60) * SS.TAU - Math.PI / 2;
        const big = i % 5 === 0;
        const r0 = radius * (big ? 0.84 : 0.88);
        const r1 = radius * 0.94;
        const hue = (baseHue + i * 2.4) % 360;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
        ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
        ctx.strokeStyle = SS.hsl(hue, big ? 80 : 45, big ? 68 : 46, big ? 0.8 : 0.3);
        ctx.lineWidth = big ? 2.4 : 1.2;
        ctx.lineCap = 'round';
        ctx.stroke();
    }

    // Тонкое кольцо
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.94, 0, SS.TAU);
    ctx.strokeStyle = 'rgba(120,200,220,0.13)';
    ctx.lineWidth = 1;
    ctx.stroke();

    const secs = now.getSeconds() + now.getMilliseconds() / 1000;
    const mins = now.getMinutes() + secs / 60;
    const hrs = (now.getHours() % 12) + mins / 60;

    const hands = [
        { a: (hrs / 12) * SS.TAU - Math.PI / 2, len: 0.42, w: 7, hue: 168 },
        { a: (mins / 60) * SS.TAU - Math.PI / 2, len: 0.66, w: 4, hue: 190 },
        { a: (secs / 60) * SS.TAU - Math.PI / 2, len: 0.78, w: 1.8, hue: 320 }
    ];

    ctx.save();
    ctx.lineCap = 'round';
    for (let i = 0; i < hands.length; i++) {
        const hd = hands[i];
        const x = cx + Math.cos(hd.a) * radius * hd.len;
        const y = cy + Math.sin(hd.a) * radius * hd.len;
        // Тёмное тело стрелки
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(x, y);
        ctx.strokeStyle = 'rgba(8,14,22,0.9)';
        ctx.lineWidth = hd.w + 2.5;
        ctx.stroke();
        // Светящаяся сердцевина
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(x, y);
        ctx.strokeStyle = SS.hsl(hd.hue, 85, 72, 0.92);
        ctx.lineWidth = hd.w;
        ctx.stroke();

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, x, y, hd.w * 6, SS.hsl(hd.hue, 90, 65, 0.6), 0.5);
        ctx.restore();
    }
    ctx.restore();

    // Ступица
    ctx.beginPath();
    ctx.arc(cx, cy, radius * 0.022, 0, SS.TAU);
    ctx.fillStyle = 'rgba(200,255,240,0.9)';
    ctx.fill();
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    SS.glow(ctx, cx, cy, radius * 0.1, 'rgba(120,255,220,0.7)', 0.5);
    ctx.restore();
}

function drawDigits(s, cx, cy, radius, now, baseHue, breath) {
    const { ctx } = s;
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    const text = hh + ':' + mm + ':' + ss;

    const size = Math.min(s.w * 0.105, radius * 0.46);
    ctx.font = 'bold ' + Math.round(size) + 'px ui-monospace, "Courier New", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    const advance = size * 0.62;
    const startX = cx - (advance * (text.length - 1)) / 2;

    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        const x = startX + i * advance;
        const y = cy + Math.sin(s.t * 0.8 + i * 0.6) * size * 0.05;
        const hue = (baseHue + i * 26) % 360;

        // Сильный ореол под глифом
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, x, y, size * 0.9, SS.hsl(hue, 90, 60, 0.55), 0.26 * breath);
        ctx.restore();

        // Толстая тёмная обводка — вырезает глиф из стрелок без прямоугольной маски
        ctx.strokeStyle = 'rgba(3,7,12,0.82)';
        ctx.lineWidth = size * 0.075;
        ctx.lineJoin = 'round';
        ctx.strokeText(ch, x, y);

        // Градиентная заливка глифа
        const g = ctx.createLinearGradient(x, y - size * 0.5, x, y + size * 0.5);
        g.addColorStop(0, SS.hsl((hue + 24) % 360, 95, 84));
        g.addColorStop(0.55, SS.hsl(hue, 92, 70));
        g.addColorStop(1, SS.hsl((hue + 330) % 360, 90, 54));
        ctx.fillStyle = g;
        ctx.fillText(ch, x, y);

        // Тонкая светлая обводка
        ctx.strokeStyle = 'rgba(235,255,255,0.30)';
        ctx.lineWidth = 1.1;
        ctx.strokeText(ch, x, y);
    }
}
