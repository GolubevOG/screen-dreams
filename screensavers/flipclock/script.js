/* Flip Clock — механическое табло с перекидывающимися карточками.
 *
 * Слои: тёмная комната с двумя цветными подсветками → пыль → ряд карточек
 * (каждая — две половины с тёмным швом) → анимация переворота: верхняя
 * половина старой цифры схлопывается к шву, затем снизу разворачивается
 * новая → двоеточия с мерцанием → световое пятно на «полу» → зерно.
 *
 * Время настоящее. Переворот запускается в момент смены цифры и длится
 * 0.62 с; прогресс считается от s.t, поэтому анимация не зависит от FPS.
 */
SS.start({
    title: 'Flip Clock',

    init(s) {
        s.random = SS.rng(20250425);

        // Пылинки в воздухе перед табло
        s.dust = [];
        for (let i = 0; i < 190; i++) {
            const near = i > 130;
            s.dust.push({
                x: s.random(),
                y: s.random(),
                r: near ? 0.8 + s.random() * 1.8 : 0.4 + s.random() * 1.0,
                a: near ? 0.10 + s.random() * 0.22 : 0.04 + s.random() * 0.12,
                vx: (s.random() - 0.5) * (near ? 0.014 : 0.005),
                vy: -(0.003 + s.random() * (near ? 0.014 : 0.006)),
                phase: s.random() * SS.TAU,
                speed: 0.5 + s.random() * 1.5,
                // Цвет пыли: бирюза → белый → фиолет
                hue: s.random() < 0.5 ? 186 : s.random() < 0.6 ? 275 : 205
            });
        }

        // Зерно
        const tile = document.createElement('canvas');
        tile.width = 128;
        tile.height = 128;
        const tc = tile.getContext('2d');
        const img = tc.createImageData(128, 128);
        for (let i = 0; i < img.data.length; i += 4) {
            img.data[i] = 90 + s.random() * 120;
            img.data[i + 1] = 90 + s.random() * 120;
            img.data[i + 2] = 90 + s.random() * 120;
            img.data[i + 3] = 255;
        }
        tc.putImageData(img, 0, 0);
        s.grain = s.ctx.createPattern(tile, 'repeat');

        // Шесть слотов: ЧЧ ММ СС
        const now = new Date();
        const str = this.timeString(now);
        s.slots = [];
        for (let i = 0; i < 6; i++) {
            s.slots.push({ from: str[i], to: str[i], t0: -100, p: 1 });
        }
    },

    timeString(now) {
        return (
            String(now.getHours()).padStart(2, '0') +
            String(now.getMinutes()).padStart(2, '0') +
            String(now.getSeconds()).padStart(2, '0')
        );
    },

    /** Длительность переворота в секундах. */
    FLIP: 0.26,

    frame(s) {
        const now = new Date();
        const str = this.timeString(now);

        for (let i = 0; i < 6; i++) {
            const slot = s.slots[i];
            if (slot.to !== str[i]) {
                slot.from = slot.to;
                slot.to = str[i];
                slot.t0 = s.t;
            }
            slot.p = SS.clamp((s.t - slot.t0) / this.FLIP, 0, 1);
        }

        const L = this.layout(s);

        this.drawRoom(s);
        this.drawDust(s);
        this.drawFloor(s, L);

        for (let i = 0; i < 8; i++) {
            const item = L.items[i];
            if (item.kind === 'card') {
                const slot = s.slots[item.slot];
                this.drawCard(s, item.x, L.y, L.cardW, L.cardH, slot.from, slot.to, slot.p);
            } else {
                this.drawColon(s, item.x, L.y, item.w, L.cardH);
            }
        }

        this.drawLabels(s, L);
        this.drawDate(s, L, now);
        this.drawGrain(s);
        SS.vignette(s.ctx, s.w, s.h, 0.86);
    },

    /** Раскладка: карточки и двоеточия одной строкой, по центру экрана. */
    layout(s) {
        const u = Math.min((s.w * 0.88) / 7.22, (s.h * 0.44) / 1.34);
        const cardW = u;
        const cardH = u * 1.34;
        const gap = u * 0.06;
        const colonW = u * 0.40;
        const widths = [cardW, cardW, colonW, cardW, cardW, colonW, cardW, cardW];
        let total = 0;
        for (let i = 0; i < widths.length; i++) total += widths[i];
        total += gap * (widths.length - 1);

        const startX = (s.w - total) * 0.5;
        const items = [];
        let x = startX;
        for (let i = 0; i < widths.length; i++) {
            const isColon = i === 2 || i === 5;
            items.push({
                x: x,
                w: widths[i],
                kind: isColon ? 'colon' : 'card',
                // Слоты цифр идут подряд: 0..5 без двоеточий
                slot: isColon ? -1 : i < 2 ? i : i < 5 ? i - 1 : i - 2
            });
            x += widths[i] + gap;
        }

        return { y: s.h * 0.46 - cardH * 0.5, cardW: cardW, cardH: cardH, items: items };
    },

    drawRoom(s) {
        const { ctx, w, h } = s;

        const bg = ctx.createRadialGradient(w * 0.5, h * 0.44, 0, w * 0.5, h * 0.44, Math.max(w, h) * 0.9);
        bg.addColorStop(0, '#141a30');
        bg.addColorStop(0.4, '#0b1020');
        bg.addColorStop(1, '#04060e');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Цветной свет: бирюза слева, фиолет справа
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const breathe = 0.85 + 0.15 * Math.sin(s.t * 0.32);
        SS.glow(ctx, w * 0.22, h * 0.28, Math.min(w, h) * 0.72, 'rgba(30,140,190,1)', 0.13 * breathe);
        SS.glow(ctx, w * 0.80, h * 0.62, Math.min(w, h) * 0.68, 'rgba(120,60,190,1)', 0.11 * breathe);
        SS.glow(ctx, w * 0.5, h * 0.44, Math.min(w, h) * 0.46, 'rgba(70,180,220,1)', 0.07 * breathe);
        SS.glow(ctx, w * 0.62, h * 0.10, Math.min(w, h) * 0.44, 'rgba(190,50,150,1)', 0.09 * breathe);
        SS.glow(ctx, w * 0.10, h * 0.86, Math.min(w, h) * 0.46, 'rgba(30,90,210,1)', 0.09 * breathe);
        ctx.restore();

        // Диагональная цветовая вуаль — чтобы фон не сливался в один тон
        const veil = ctx.createLinearGradient(0, h, w, 0);
        veil.addColorStop(0, 'rgba(24,52,120,0.24)');
        veil.addColorStop(0.35, 'rgba(20,34,66,0.06)');
        veil.addColorStop(0.7, 'rgba(70,30,90,0.12)');
        veil.addColorStop(1, 'rgba(24,84,110,0.18)');
        ctx.fillStyle = veil;
        ctx.fillRect(0, 0, w, h);
    },

    /** Карточка: фон двух половин + цифры + переворот. */
    drawCard(s, x, y, w, h, from, to, p) {
        const ctx = s.ctx;
        const cx = x + w * 0.5;
        const cy = y + h * 0.5;
        const rad = h * 0.075;
        const fs = h * 0.88;

        // Тень под карточкой
        ctx.save();
        ctx.shadowColor = 'rgba(0,0,0,0.6)';
        ctx.shadowBlur = h * 0.16;
        ctx.shadowOffsetY = h * 0.05;
        this.roundRect(ctx, x, y, w, h, rad);
        ctx.fillStyle = '#0a0e1a';
        ctx.fill();
        ctx.restore();

        // Фон верхней половины (светлее) и нижней (темнее)
        ctx.save();
        this.roundRect(ctx, x, y, w, h, rad);
        ctx.clip();

        const topBg = ctx.createLinearGradient(x, y, x, cy);
        topBg.addColorStop(0, '#28324e');
        topBg.addColorStop(1, '#1a2238');
        ctx.fillStyle = topBg;
        ctx.fillRect(x, y, w, h * 0.5);

        const botBg = ctx.createLinearGradient(x, cy, x, y + h);
        botBg.addColorStop(0, '#161d30');
        botBg.addColorStop(1, '#101525');
        ctx.fillStyle = botBg;
        ctx.fillRect(x, cy, w, h * 0.5);
        ctx.restore();

        if (p < 0.5) {
            // Фаза A: сверху уже видна новая цифра, старый верхний клапан
            // падает к шву и в тени становится темнее.
            this.clipHalf(s, x, y, w, h, 'top');
            this.paintDigit(s, to, cx, cy, fs, 1);
            s.ctx.restore();

            this.clipHalf(s, x, y, w, h, 'bottom');
            this.paintDigit(s, from, cx, cy, fs, 1);
            s.ctx.restore();

            const t = p * 2;
            this.clipHalf(s, x, y, w, h, 'top');
            ctx.save();
            ctx.translate(cx, cy);
            ctx.scale(1, Math.max(0.02, 1 - t));
            this.paintDigit(s, from, 0, 0, fs, 1);
            ctx.restore();
            // Клапан уходит из света: чем ближе к шву, тем темнее
            ctx.fillStyle = 'rgba(3,6,14,' + (0.10 + t * 0.62).toFixed(3) + ')';
            ctx.fillRect(x, y, w, h * 0.5);
            s.ctx.restore();
        } else {
            // Фаза B: снизу ещё старая цифра, поверх неё разворачивается
            // новый нижний клапан от шва вниз.
            this.clipHalf(s, x, y, w, h, 'top');
            this.paintDigit(s, to, cx, cy, fs, 1);
            s.ctx.restore();

            this.clipHalf(s, x, y, w, h, 'bottom');
            this.paintDigit(s, from, cx, cy, fs, 1);
            s.ctx.restore();

            const t = (p - 0.5) * 2;
            this.clipHalf(s, x, y, w, h, 'bottom');
            ctx.save();
            ctx.translate(cx, cy);
            ctx.scale(1, Math.max(0.02, t));
            this.paintDigit(s, to, 0, 0, fs, 1);
            ctx.restore();
            // Новый клапан выходит из тени на свет
            ctx.fillStyle = 'rgba(3,6,14,' + ((1 - t) * 0.42).toFixed(3) + ')';
            ctx.fillRect(x, cy, w, h * 0.5);
            s.ctx.restore();
        }

        // Тёмный шов посередине
        ctx.fillStyle = 'rgba(0,0,0,0.85)';
        ctx.fillRect(x, cy - Math.max(1, h * 0.004), w, Math.max(2, h * 0.008));

        // Внутренняя рамка и верхний блик
        ctx.save();
        this.roundRect(ctx, x, y, w, h, rad);
        ctx.strokeStyle = 'rgba(150,205,255,0.13)';
        ctx.lineWidth = Math.max(1, h * 0.008);
        ctx.stroke();

        const shine = ctx.createLinearGradient(x, y, x, y + h);
        shine.addColorStop(0, 'rgba(190,230,255,0.10)');
        shine.addColorStop(0.5, 'rgba(190,230,255,0)');
        ctx.fillStyle = shine;
        ctx.fill();
        ctx.restore();
    },

    /** Обрезка по половине карточки. Каждый вызов требует ctx.restore(). */
    clipHalf(s, x, y, w, h, half) {
        const ctx = s.ctx;
        ctx.save();
        ctx.beginPath();
        if (half === 'top') ctx.rect(x, y, w, h * 0.5);
        else ctx.rect(x, y + h * 0.5, w, h * 0.5);
        ctx.clip();
    },

    /** Цифра с аддитивным свечением и вертикальным градиентом заливки. */
    paintDigit(s, char, cx, cy, fs, alpha) {
        const ctx = s.ctx;
        ctx.font = 'bold ' + fs.toFixed(1) + 'px "Courier New", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = alpha * 0.22;
        ctx.fillStyle = '#1e9dc4';
        ctx.fillText(char, cx, cy + fs * 0.02);
        ctx.globalAlpha = alpha * 0.14;
        ctx.fillText(char, cx, cy + fs * 0.02);
        ctx.restore();

        // Градиент по высоте цифры: холодный верх → светлый центр → бирюзовый низ
        const grad = ctx.createLinearGradient(cx, cy - fs * 0.45, cx, cy + fs * 0.45);
        grad.addColorStop(0, '#a8f4ff');
        grad.addColorStop(0.35, '#63e9ff');
        grad.addColorStop(0.72, '#3fd0ec');
        grad.addColorStop(1, '#2ba8c8');

        ctx.globalAlpha = alpha;
        ctx.fillStyle = grad;
        ctx.fillText(char, cx, cy + fs * 0.02);
        ctx.globalAlpha = 1;
    },

    drawColon(s, x, y, w, h) {
        const ctx = s.ctx;
        const cx = x + w * 0.5;
        // Мигание: ярко в первую половину секунды
        const blink = 0.32 + 0.68 * SS.smoothstep(Math.sin(s.t * Math.PI) * 0.5 + 0.5);
        const r = w * 0.24;

        for (let i = 0; i < 2; i++) {
            const cy = y + h * (i === 0 ? 0.34 : 0.66);
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            SS.glow(ctx, cx, cy, r * 3.2, 'rgba(90,220,255,1)', 0.28 * blink);
            ctx.restore();

            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, SS.TAU);
            ctx.fillStyle = 'rgba(120,238,255,' + (0.55 + 0.45 * blink).toFixed(3) + ')';
            ctx.fill();
        }
    },

    drawLabels(s, L) {
        const ctx = s.ctx;
        const names = ['ЧАСЫ', 'МИНУТЫ', 'СЕКУНДЫ'];
        const pairs = [0, 3, 6];
        const y = L.y + L.cardH + L.cardH * 0.14;

        for (let i = 0; i < 3; i++) {
            const a = L.items[pairs[i]];
            const b = L.items[pairs[i] + 1];
            this.spacedText(ctx, names[i], (a.x + b.x + b.w) * 0.5, y, L.cardH * 0.075, 'rgba(130,186,220,0.55)');
        }
    },

    drawDate(s, L, now) {
        const ctx = s.ctx;
        const months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
            'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
        const days = ['воскресенье', 'понедельник', 'вторник', 'среда',
            'четверг', 'пятница', 'суббота'];
        const text = days[now.getDay()] + ', ' + now.getDate() + ' ' + months[now.getMonth()];
        const y = L.y + L.cardH + L.cardH * 0.30;
        this.spacedText(ctx, text.toUpperCase(), s.w * 0.5, y, L.cardH * 0.062, 'rgba(110,150,186,0.42)');
    },

    /** Мягкое световое пятно под табло — намёк на пол. */
    drawFloor(s, L) {
        const ctx = s.ctx;
        const cy = L.y + L.cardH * 1.12;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.translate(s.w * 0.5, cy);
        ctx.scale(1, 0.14);
        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, s.w * 0.42);
        g.addColorStop(0, 'rgba(60,190,235,0.16)');
        g.addColorStop(0.55, 'rgba(40,120,200,0.07)');
        g.addColorStop(1, 'rgba(20,60,140,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(0, 0, s.w * 0.42, 0, SS.TAU);
        ctx.fill();
        ctx.restore();
    },

    drawDust(s) {
        const { ctx, w, h, t } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            const x = (((d.x + d.vx * t) % 1) + 1) % 1 * w;
            const y = (((d.y + d.vy * t) % 1) + 1) % 1 * h;
            const tw = 0.4 + 0.6 * Math.sin(t * d.speed + d.phase);
            ctx.beginPath();
            ctx.arc(x, y, d.r, 0, SS.TAU);
            ctx.fillStyle = SS.hsl(d.hue, 75, 72, d.a * tw);
            ctx.fill();
        }
        ctx.restore();
    },

    drawGrain(s) {
        const ctx = s.ctx;
        ctx.save();
        ctx.globalCompositeOperation = 'overlay';
        ctx.globalAlpha = 0.09;
        ctx.fillStyle = s.grain;
        ctx.fillRect(0, 0, s.w, s.h);
        ctx.restore();
    },

    spacedText(ctx, text, cx, y, size, color) {
        ctx.font = size.toFixed(1) + 'px "Courier New", monospace';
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
