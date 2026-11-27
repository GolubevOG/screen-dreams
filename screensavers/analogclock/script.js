/* Analog Clock — механический циферблат крупным планом.
 *
 * Слои: тёмная комната с тёплым ореолом → пыль на двух глубинах → корпус
 * с золотым безелем → циферблат с радиальной подсветкой → минутная/часовая
 * шкала и цифры → окошко даты → люминесцентные стрелки со свечением →
 * стеклянный блик → виньетка.
 *
 * Время настоящее: new Date() каждый кадр, секундная стрелка идёт плавно
 * (учитываются миллисекунды).
 */
SS.start({
    title: 'Analog Clock',

    init(s) {
        s.random = SS.rng(4711);

        // Плёночное зерно: тайл 128×128 с шумом, чтобы фон не был «пластиковым»
        const tile = document.createElement('canvas');
        tile.width = 128;
        tile.height = 128;
        const tc = tile.getContext('2d');
        const img = tc.createImageData(128, 128);
        for (let i = 0; i < img.data.length; i += 4) {
            // Каждый канал отдельно — цветное зерно даёт живой, «аналоговый» шум
            img.data[i] = 90 + s.random() * 120;
            img.data[i + 1] = 90 + s.random() * 120;
            img.data[i + 2] = 90 + s.random() * 120;
            img.data[i + 3] = 255;
        }
        tc.putImageData(img, 0, 0);
        s.grain = s.ctx.createPattern(tile, 'repeat');

        // Пыль в воздухе: дальний слой мелкая и тусклая, ближний — крупная
        s.dust = [];
        for (let i = 0; i < 170; i++) {
            const near = i > 120;
            s.dust.push({
                x: s.random(),
                y: s.random(),
                r: near ? 0.9 + s.random() * 1.6 : 0.4 + s.random() * 1.0,
                a: near ? 0.10 + s.random() * 0.22 : 0.05 + s.random() * 0.12,
                vx: (s.random() - 0.5) * (near ? 0.012 : 0.005),
                vy: -(0.004 + s.random() * (near ? 0.014 : 0.006)),
                phase: s.random() * SS.TAU,
                speed: 0.4 + s.random() * 1.4
            });
        }
    },

    frame(s) {
        const now = new Date();
        const ms = now.getMilliseconds();
        const secF = now.getSeconds() + ms / 1000;
        const minF = now.getMinutes() + secF / 60;
        const hourF = (now.getHours() % 12) + minF / 60;

        // Дыхание сцены: 3 % за 25 секунд
        const breath = 1 + Math.sin(s.t * 0.25) * 0.03;

        this.drawRoom(s, breath);
        this.drawDust(s, false);
        const g = this.geometry(s, breath);
        this.drawCase(s, g);
        this.drawFace(s, g);
        this.drawTicks(s, g);
        this.drawNumerals(s, g);
        this.drawDateWindow(s, g, now);
        this.drawHands(s, g, hourF, minF, secF);
        this.drawGlass(s, g);
        this.drawDust(s, true);
        this.drawGrain(s);
        SS.vignette(s.ctx, s.w, s.h, 0.88);
    },

    /** Плёночное зерно поверх всего — убирает «пластиковость» градиентов. */
    drawGrain(s) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'overlay';
        ctx.globalAlpha = 0.09;
        ctx.fillStyle = s.grain;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
    },

    /** Центр и радиус циферблата с учётом дыхания. */
    geometry(s, breath) {
        const { w, h } = s;
        const cx = w * 0.5;
        const cy = h * 0.5;
        const r = Math.min(w * 0.40, h * 0.44) * breath;
        return { cx: cx, cy: cy, r: r, breath: breath };
    },

    drawRoom(s, breath) {
        const { ctx, w, h } = s;
        const cx = w * 0.5;
        const cy = h * 0.5;

        const bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.85);
        bg.addColorStop(0, '#1a2238');
        bg.addColorStop(0.35, '#0e1424');
        bg.addColorStop(0.7, '#0a0e1a');
        bg.addColorStop(1, '#050810');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Цветовые полосы атмосферы: холодная слева, тёплая справа
        const wash = ctx.createLinearGradient(0, 0, w, h);
        wash.addColorStop(0, 'rgba(40,78,150,0.20)');
        wash.addColorStop(0.4, 'rgba(24,40,74,0.05)');
        wash.addColorStop(0.65, 'rgba(70,38,58,0.10)');
        wash.addColorStop(1, 'rgba(96,52,44,0.18)');
        ctx.fillStyle = wash;
        ctx.fillRect(0, 0, w, h);

        // Дальняя дымка: холодная слева сверху, тёплая справа снизу
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.16, h * 0.12, Math.min(w, h) * 0.75, 'rgba(60,96,180,1)', 0.11);
        SS.glow(ctx, w * 0.88, h * 0.92, Math.min(w, h) * 0.70, 'rgba(120,52,64,1)', 0.09);
        SS.glow(ctx, w * 0.82, h * 0.06, Math.min(w, h) * 0.50, 'rgba(46,130,140,1)', 0.07);
        SS.glow(ctx, w * 0.08, h * 0.96, Math.min(w, h) * 0.46, 'rgba(86,64,150,1)', 0.08);
        ctx.restore();

        // Тёплый свет из-за часов
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const pulse = 0.85 + 0.15 * Math.sin(s.t * 0.4);
        SS.glow(ctx, cx, cy, Math.min(w, h) * 0.62, 'rgba(255,168,72,1)', 0.10 * pulse * breath);
        SS.glow(ctx, cx, cy, Math.min(w, h) * 0.30, 'rgba(255,196,120,1)', 0.07 * pulse);
        ctx.restore();
    },

    drawCase(s, g) {
        const { ctx } = s;
        const cx = g.cx;
        const cy = g.cy;
        const r = g.r;

        // Внешняя тень-обод
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, cx, cy, r * 1.55, 'rgba(255,170,80,1)', 0.10);
        ctx.restore();

        // Безель: тёмное кольцо между r*1.06 и лицом
        const bezel = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
        bezel.addColorStop(0, '#5a4526');
        bezel.addColorStop(0.22, '#1d1a16');
        bezel.addColorStop(0.5, '#8a6c34');
        bezel.addColorStop(0.74, '#241f18');
        bezel.addColorStop(1, '#6a5128');
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.055, 0, SS.TAU);
        ctx.fillStyle = bezel;
        ctx.fill();

        // Тонкая золотая линия внутри безеля
        ctx.beginPath();
        ctx.arc(cx, cy, r * 1.045, 0, SS.TAU);
        ctx.strokeStyle = 'rgba(236,196,120,0.55)';
        ctx.lineWidth = Math.max(1, r * 0.006);
        ctx.stroke();

        // Тёмная посадка под стекло
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, SS.TAU);
        ctx.fillStyle = '#080a12';
        ctx.fill();
    },

    drawFace(s, g) {
        const { ctx } = s;
        const cx = g.cx;
        const cy = g.cy;
        const r = g.r;

        // Радиальная подсветка: светлее в центре-сверху, темнее к краю
        const face = ctx.createRadialGradient(
            cx - r * 0.18, cy - r * 0.22, r * 0.05,
            cx, cy, r
        );
        face.addColorStop(0, '#1e2740');
        face.addColorStop(0.55, '#121a2c');
        face.addColorStop(1, '#080c16');
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.995, 0, SS.TAU);
        ctx.fillStyle = face;
        ctx.fill();

        // Лёгкий холодный отблеск сверху
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.995, 0, SS.TAU);
        ctx.clip();
        const sheen = ctx.createLinearGradient(cx, cy - r, cx, cy + r * 0.2);
        sheen.addColorStop(0, 'rgba(120,160,230,0.10)');
        sheen.addColorStop(1, 'rgba(120,160,230,0)');
        ctx.fillStyle = sheen;
        ctx.fillRect(cx - r, cy - r, r * 2, r * 1.2);
        ctx.restore();

        // Внутренние концентрические дорожки
        ctx.strokeStyle = 'rgba(190,160,110,0.10)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.93, 0, SS.TAU);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.60, 0, SS.TAU);
        ctx.stroke();
    },

    drawTicks(s, g) {
        const { ctx } = s;
        const cx = g.cx;
        const cy = g.cy;
        const r = g.r;

        // Минутная шкала: 60 коротких штрихов
        ctx.lineCap = 'round';
        for (let i = 0; i < 60; i++) {
            const a = (i / 60) * SS.TAU - Math.PI / 2;
            const major = i % 5 === 0;
            const inner = r * (major ? 0.845 : 0.905);
            const outer = r * 0.945;
            const ca = Math.cos(a);
            const sa = Math.sin(a);
            ctx.beginPath();
            ctx.moveTo(cx + ca * inner, cy + sa * inner);
            ctx.lineTo(cx + ca * outer, cy + sa * outer);
            ctx.strokeStyle = major
                ? 'rgba(246,214,150,0.92)'
                : 'rgba(200,176,132,0.34)';
            ctx.lineWidth = major ? Math.max(2, r * 0.017) : Math.max(1, r * 0.005);
            ctx.stroke();
        }

        // Тёплое свечение часовых меток
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 12; i++) {
            const a = (i / 12) * SS.TAU - Math.PI / 2;
            const x = cx + Math.cos(a) * r * 0.895;
            const y = cy + Math.sin(a) * r * 0.895;
            SS.glow(ctx, x, y, r * 0.055, 'rgba(255,196,110,1)', 0.20);
        }
        ctx.restore();
    },

    drawNumerals(s, g) {
        const { ctx } = s;
        const cx = g.cx;
        const cy = g.cy;
        const r = g.r;
        const fs = r * 0.145;

        ctx.font = fs.toFixed(1) + 'px Georgia, "Times New Roman", serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        for (let i = 1; i <= 12; i++) {
            const a = (i / 12) * SS.TAU - Math.PI / 2;
            const rr = r * 0.755;
            const x = cx + Math.cos(a) * rr;
            const y = cy + Math.sin(a) * rr;

            ctx.fillStyle = 'rgba(0,0,0,0.5)';
            ctx.fillText(String(i), x + 1.5, y + 2);
            ctx.fillStyle = 'rgba(240,214,168,0.92)';
            ctx.fillText(String(i), x, y);
        }

        // Надпись под 12 часами
        this.spacedText(ctx, 'SCREEN DREAMS', cx, cy - r * 0.42, r * 0.052, 'rgba(214,186,138,0.55)');
    },

    /** Текст с разрядкой — canvas letterSpacing поддержан не везде. */
    spacedText(ctx, text, cx, y, size, color) {
        ctx.font = size.toFixed(1) + 'px Georgia, serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = color;
        const track = size * 0.55;
        let total = 0;
        for (let i = 0; i < text.length; i++) total += ctx.measureText(text[i]).width + track;
        total -= track;
        let x = cx - total / 2;
        for (let i = 0; i < text.length; i++) {
            const wch = ctx.measureText(text[i]).width;
            ctx.fillText(text[i], x + wch / 2, y);
            x += wch + track;
        }
    },

    drawDateWindow(s, g, now) {
        const { ctx } = s;
        const cx = g.cx;
        const cy = g.cy;
        const r = g.r;

        const days = ['ВС', 'ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ'];
        const bw = r * 0.24;
        const bh = r * 0.145;
        const bx = cx + r * 0.42;
        const by = cy - bh * 0.5;

        ctx.save();
        // Утопленное окно
        const grad = ctx.createLinearGradient(bx, by, bx, by + bh);
        grad.addColorStop(0, '#070a10');
        grad.addColorStop(1, '#10151f');
        this.roundRect(ctx, bx, by, bw, bh, r * 0.02);
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.strokeStyle = 'rgba(226,192,132,0.55)';
        ctx.lineWidth = Math.max(1, r * 0.005);
        ctx.stroke();

        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(246,220,170,0.95)';
        ctx.font = (r * 0.075).toFixed(1) + 'px "Courier New", monospace';
        ctx.fillText(String(now.getDate()).padStart(2, '0'), bx + bw * 0.5, by + bh * 0.42);
        ctx.fillStyle = 'rgba(200,172,120,0.55)';
        ctx.font = (r * 0.034).toFixed(1) + 'px "Courier New", monospace';
        ctx.fillText(days[now.getDay()], bx + bw * 0.5, by + bh * 0.80);
        ctx.restore();
    },

    drawHands(s, g, hourF, minF, secF) {
        const { ctx } = s;
        const cx = g.cx;
        const cy = g.cy;
        const r = g.r;

        const angH = (hourF / 12) * SS.TAU - Math.PI / 2;
        const angM = (minF / 60) * SS.TAU - Math.PI / 2;
        const angS = (secF / 60) * SS.TAU - Math.PI / 2;

        // Тень под стрелками — объём
        ctx.save();
        ctx.translate(r * 0.012, r * 0.016);
        this.hand(ctx, cx, cy, angH, r * 0.46, r * 0.038, 'rgba(0,0,0,0.42)', true);
        this.hand(ctx, cx, cy, angM, r * 0.68, r * 0.024, 'rgba(0,0,0,0.42)', true);
        ctx.restore();

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, cx + Math.cos(angH) * r * 0.28, cy + Math.sin(angH) * r * 0.28, r * 0.14, 'rgba(255,206,130,1)', 0.16);
        SS.glow(ctx, cx + Math.cos(angM) * r * 0.40, cy + Math.sin(angM) * r * 0.40, r * 0.13, 'rgba(210,230,255,1)', 0.16);
        ctx.restore();

        // Часовая — широкая, светлая сталь с тёплым отливом
        this.hand(ctx, cx, cy, angH, r * 0.46, r * 0.038, this.steelGrad(ctx, cx, cy, r, 0.46), false);
        // Минутная — тоньше и длиннее
        this.hand(ctx, cx, cy, angM, r * 0.68, r * 0.026, this.steelGrad(ctx, cx, cy, r, 0.68), false);

        // Секундная: тонкая, янтарная, с противовесом и свечением
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = 'rgba(255,158,72,0.55)';
        ctx.lineWidth = Math.max(2, r * 0.016);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(angS) * -r * 0.12, cy + Math.sin(angS) * -r * 0.12);
        ctx.lineTo(cx + Math.cos(angS) * r * 0.78, cy + Math.sin(angS) * r * 0.78);
        ctx.stroke();
        ctx.restore();

        ctx.strokeStyle = '#ffb45e';
        ctx.lineWidth = Math.max(1, r * 0.007);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(angS) * -r * 0.13, cy + Math.sin(angS) * -r * 0.13);
        ctx.lineTo(cx + Math.cos(angS) * r * 0.78, cy + Math.sin(angS) * r * 0.78);
        ctx.stroke();

        // Заводная головка секундной
        ctx.beginPath();
        ctx.arc(cx + Math.cos(angS) * -r * 0.10, cy + Math.sin(angS) * -r * 0.10, r * 0.022, 0, SS.TAU);
        ctx.fillStyle = '#ffb45e';
        ctx.fill();

        // Центральная втулка
        const cap = ctx.createRadialGradient(cx - r * 0.01, cy - r * 0.01, 0, cx, cy, r * 0.045);
        cap.addColorStop(0, '#f6e0b4');
        cap.addColorStop(0.5, '#c8a154');
        cap.addColorStop(1, '#3c2d16');
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.045, 0, SS.TAU);
        ctx.fillStyle = cap;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.018, 0, SS.TAU);
        ctx.fillStyle = '#ffd79a';
        ctx.fill();
    },

    /** Стальной градиент вдоль стрелки: светлый кончик, тёмное основание. */
    steelGrad(ctx, cx, cy, r, len) {
        const g = ctx.createLinearGradient(cx, cy, cx, cy - r * len);
        g.addColorStop(0, '#6d6a62');
        g.addColorStop(0.35, '#cfd6e2');
        g.addColorStop(0.75, '#f2f6ff');
        g.addColorStop(1, '#b9c2d0');
        return g;
    },

    /** Стрелка как сужающийся клин с закруглённым концом. */
    hand(ctx, cx, cy, ang, len, wid, fill, isShadow) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(ang + Math.PI / 2);
        ctx.beginPath();
        ctx.moveTo(-wid * 0.5, wid * 1.1);
        ctx.lineTo(-wid * 0.36, -len);
        ctx.lineTo(0, -len - wid * 0.7);
        ctx.lineTo(wid * 0.36, -len);
        ctx.lineTo(wid * 0.5, wid * 1.1);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
        if (!isShadow) {
            ctx.strokeStyle = 'rgba(255,255,255,0.20)';
            ctx.lineWidth = 0.8;
            ctx.stroke();
        }
        ctx.restore();
    },

    drawGlass(s, g) {
        const { ctx } = s;
        const cx = g.cx;
        const cy = g.cy;
        const r = g.r;

        // Широкий мягкий блик по верхней левой дуге стекла
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.985, 0, SS.TAU);
        ctx.clip();
        ctx.globalCompositeOperation = 'lighter';
        const glass = ctx.createLinearGradient(cx - r, cy - r, cx + r * 0.3, cy + r * 0.6);
        glass.addColorStop(0, 'rgba(190,215,255,0.11)');
        glass.addColorStop(0.35, 'rgba(190,215,255,0.03)');
        glass.addColorStop(1, 'rgba(190,215,255,0)');
        ctx.fillStyle = glass;
        ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

        // Узкая дуга отражения
        ctx.strokeStyle = 'rgba(226,240,255,0.16)';
        ctx.lineWidth = r * 0.02;
        ctx.beginPath();
        ctx.arc(cx, cy, r * 0.82, Math.PI * 1.08, Math.PI * 1.42);
        ctx.stroke();
        ctx.restore();
    },

    drawDust(s, near) {
        const { ctx, w, h, t } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const from = near ? 120 : 0;
        const to = near ? s.dust.length : 120;
        for (let i = from; i < to; i++) {
            const d = s.dust[i];
            const x = (((d.x + d.vx * t) % 1) + 1) % 1 * w;
            const y = (((d.y + d.vy * t) % 1) + 1) % 1 * h;
            const tw = 0.45 + 0.55 * Math.sin(t * d.speed + d.phase);
            ctx.beginPath();
            ctx.arc(x, y, d.r, 0, SS.TAU);
            ctx.fillStyle = 'rgba(255,224,180,' + (d.a * tw).toFixed(3) + ')';
            ctx.fill();
        }
        ctx.restore();
    },

    roundRect(ctx, x, y, w, h, r) {
        ctx.beginPath();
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
});
