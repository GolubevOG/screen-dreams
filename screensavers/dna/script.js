/* DNA — двойная спираль.
 *
 * Слои: глубокий синий градиент → мягкое свечение вдоль оси → боковые
 * стойки с бликами (дальние — приглушённые и мелкие, ближние — крупные
 * и яркие, по z-глубине) → поперечные связи с цветными парами → ядро
 * свечения на каждой паре → виньетка. Спираль бесконечно прокручивается:
 * фаза зависит от s.t, поэтому поток читается как движение вглубь.
 */
SS.start({
    title: 'DNA',

    init(s) {
        s.random = SS.rng(1618);
        const rnd = s.random;

        // Пары оснований: узкая тёплая палитра + холодная для контраста
        s.pairs = [
            [190, 90, 62],
            [212, 88, 66],
            [258, 74, 68],
            [330, 82, 70],
            [40, 96, 68]
        ];

        // Неподвижный «сосед» параллельной спирали на фоне
        s.ghosts = [];
        for (let i = 0; i < 24; i++) {
            s.ghosts.push({
                x: rnd(),
                y: rnd(),
                r: 0.6 + rnd() * 1.8,
                a: 0.06 + rnd() * 0.2
            });
        }
    },

    frame(s) {
        const { ctx, w, h } = s;
        const cx = w * 0.5;
        const breath = 0.94 + 0.06 * Math.sin(s.t * 0.42);

        // Фон: тёмная лаборатория с холодным светом по оси
        const bg = ctx.createRadialGradient(cx, h * 0.5, 0, cx, h * 0.5, Math.max(w, h) * 0.8);
        bg.addColorStop(0, '#0b1b30');
        bg.addColorStop(0.4, '#071120');
        bg.addColorStop(0.75, '#040912');
        bg.addColorStop(1, '#010306');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Фоновая пыль
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.ghosts.length; i++) {
            const g = s.ghosts[i];
            ctx.globalAlpha = g.a * (0.5 + 0.5 * Math.sin(s.t * 0.8 + i));
            ctx.fillStyle = '#9fd4ff';
            ctx.beginPath();
            ctx.arc(g.x * w, g.y * h, g.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.globalAlpha = 1;
        ctx.restore();

        // Центральное свечение позвоночника
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, cx, h * 0.5, Math.max(w, h) * 0.34, 'rgba(70,150,255,0.5)', 0.14 * breath);
        SS.glow(ctx, cx, h * 0.5, Math.max(w, h) * 0.16, 'rgba(150,110,255,0.45)', 0.10 * breath);
        ctx.restore();

        drawHelix(s, cx, breath);
        SS.vignette(ctx, w, h, 0.86);
    }
});

function drawHelix(s, cx, breath) {
    const { ctx, w, h } = s;
    const amplitude = Math.min(w * 0.17, h * 0.22);
    const count = 46;              // число пар по всей высоте
    const spacing = h / 26;        // шаг вдоль оси — меньше высоты, чтобы был поток
    const twist = 0.42;            // радиан на пару
    const scroll = s.t * 1.15;

    // Дальняя спираль: та же геометрия, меньше и приглушённо, смещена влево
    ctx.save();
    ctx.globalAlpha = 0.32;
    drawStrands(s, w * 0.22, h, amplitude * 0.55, count, spacing, twist, scroll * 0.6, 196, 262, 0.6);
    ctx.restore();

    drawStrands(s, cx, h, amplitude, count, spacing, twist, scroll, 192, 268, 1);

    // Вторая, зеркальная спираль справа — картинка шире и глубже
    ctx.save();
    ctx.globalAlpha = 0.45;
    drawStrands(s, w * 0.5 + amplitude * 1.5, h, amplitude * 0.34, 22, h / 12, twist, scroll * 0.85, 208, 282, 0.75);
    ctx.restore();
}

function drawStrands(s, cx, h, amplitude, count, spacing, twist, scroll, hueA, hueB, weight) {
    const { ctx } = s;
    const breath = weight;

    // Дальние объекты рисуем первыми, ближние — последними
    const items = [];
    for (let i = 0; i < count; i++) {
        const yBase = i * spacing - ((scroll * spacing) % (count * spacing));
        const phase = i * twist + scroll;
        const zA = Math.cos(phase);
        const zB = Math.cos(phase + Math.PI);
        items.push({
            y: yBase,
            xA: cx + Math.sin(phase) * amplitude,
            xB: cx + Math.sin(phase + Math.PI) * amplitude,
            zA: zA,
            zB: zB,
            i: i
        });
    }
    // Сортировка по средней глубине: сначала дальние
    items.sort((a, b) => (a.zA + a.zB) - (b.zA + b.zB));

    // Поперечные связи — тонкие, со своей парой цветов
    for (let k = 0; k < items.length; k++) {
        const it = items[k];
        if (it.y < -spacing || it.y > h + spacing) continue;
        const depth = (it.zA + it.zB) * 0.5;             // -1..1
        const near = (depth + 1) * 0.5;
        const c = s.pairs[it.i % s.pairs.length];
        const alpha = (0.14 + near * 0.6) * breath;

        ctx.beginPath();
        ctx.moveTo(it.xA, it.y);
        ctx.lineTo(it.xB, it.y);
        ctx.strokeStyle = SS.hsl(c[0], c[1], c[2], alpha * 0.75);
        ctx.lineWidth = 1.2 + near * 3.4;
        ctx.stroke();

        // Свечение связи у ближних пар
        if (near > 0.6) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            const mx = (it.xA + it.xB) * 0.5;
            SS.glow(ctx, mx, it.y, 14 + near * 22, SS.hsl(c[0], 95, 68, 0.6), 0.35 * near * breath);
            ctx.restore();
        }
    }

    // Две нити: каждая точка — стойка с бликом
    for (let k = 0; k < items.length; k++) {
        const it = items[k];
        if (it.y < -spacing || it.y > h + spacing) continue;
        drawRung(ctx, it.xA, it.y, it.zA, hueA, breath);
        drawRung(ctx, it.xB, it.y, it.zB, hueB, breath);
    }

    // Непрерывная линия нити — соединяет стойки в спираль
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let strand = 0; strand < 2; strand++) {
        const hue = strand === 0 ? hueA : hueB;
        ctx.beginPath();
        let started = false;
        for (let k = 0; k <= items.length; k++) {
            const phase = k * twist + scroll;
            const x = cx + Math.sin(phase + strand * Math.PI) * amplitude;
            const y = k * spacing - ((scroll * spacing) % (count * spacing));
            if (!started) {
                ctx.moveTo(x, y);
                started = true;
            } else {
                ctx.lineTo(x, y);
            }
        }
        ctx.strokeStyle = SS.hsl(hue, 85, 66, 0.18 * breath);
        ctx.lineWidth = 2.2 * breath;
        ctx.stroke();
    }
    ctx.restore();
}

/** Стойка основания: шар с градиентом от света сверху и свечением по глубине. */
function drawRung(ctx, x, y, z, hue, breath) {
    const near = (z + 1) * 0.5;
    const r = (2.2 + near * 6.2) * breath;

    // Ореол
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    SS.glow(ctx, x, y, r * 5.5, SS.hsl(hue, 92, 60, 0.7), 0.22 + near * 0.4);
    ctx.restore();

    const g = ctx.createRadialGradient(x - r * 0.34, y - r * 0.4, r * 0.1, x, y, r);
    g.addColorStop(0, SS.hsl(hue + 12, 100, 92, 0.98));
    g.addColorStop(0.5, SS.hsl(hue, 92, 68, 0.9));
    g.addColorStop(1, SS.hsl(hue - 8, 88, 42, 0.85));
    ctx.beginPath();
    ctx.arc(x, y, r, 0, SS.TAU);
    ctx.fillStyle = g;
    ctx.fill();
}
