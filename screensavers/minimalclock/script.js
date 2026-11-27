/* Minimal Clock — минималистичные часы.
 *
 * Ничего лишнего: огромное тонкое время по центру, дата под ним и тонкая
 * дуга-прогресс секунд по краю экрана. Фон — почти чёрный с очень
 * медленной дымкой, чтобы экран не выглядел мёртвым.
 *
 * Время берётся из системных часов, поэтому заставка работает как часы.
 *
 * Слои: фон с дымкой → пылинки → дуга секунд → время → дата → виньетка.
 */
SS.start({
    title: 'Minimal Clock',

    init(s) {
        s.random = SS.rng(7171);
        s.noise = SS.makeNoise(1313);

        /* Пылинки: очень редкие, еле заметные */
        s.motes = [];
        for (let i = 0; i < 70; i++) {
            s.motes.push({
                x: s.random(),
                y: s.random(),
                r: 0.4 + s.random() * 1.3,
                a: 0.04 + s.random() * 0.14,
                sp: 0.004 + s.random() * 0.012,
                ph: s.random() * SS.TAU
            });
        }

        /* Сглаженное значение секунд — для плавной дуги, без рывков */
        s.smoothSec = 0;
        s.lastSec = -1;
        s.secFlash = 0;
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        const m = Math.min(w, h);

        const now = new Date();
        const hh = now.getHours();
        const mm = now.getMinutes();
        const ss = now.getSeconds();
        const ms = now.getMilliseconds();

        /* Плавные секунды: реальные секунды + доля от миллисекунд */
        const secFloat = ss + ms / 1000;
        if (ss !== s.lastSec) {
            s.lastSec = ss;
            s.secFlash = 1;
        }
        s.secFlash = Math.max(0, s.secFlash - dt * 2.6);
        s.smoothSec += (secFloat - s.smoothSec) * Math.min(1, dt * 14);

        /* Фон: почти чёрный, дымка плавает */
        ctx.fillStyle = '#050507';
        ctx.fillRect(0, 0, w, h);

        this.drawFog(s, t, w, h);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.motes.length; i++) {
            const p = s.motes[i];
            const y = ((p.y - t * p.sp) % 1 + 1) % 1;
            const a = p.a * (0.4 + 0.6 * Math.sin(t * 0.45 + p.ph));
            if (a < 0.01) continue;
            ctx.fillStyle = 'rgba(200,215,240,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(p.x * w, y * h, p.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* Дуга прогресса секунд — по низу экрана */
        const arcW = Math.min(w * 0.62, m * 0.9);
        const arcY = h * 0.5 + m * 0.20;
        const prog = (ss + ms / 1000) / 60;

        ctx.save();
        // Подложка дуги
        ctx.strokeStyle = 'rgba(255,255,255,0.055)';
        ctx.lineWidth = Math.max(1, m * 0.0022);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(w * 0.5 - arcW * 0.5, arcY);
        ctx.lineTo(w * 0.5 + arcW * 0.5, arcY);
        ctx.stroke();

        // Заполнение
        const grad = ctx.createLinearGradient(w * 0.5 - arcW * 0.5, 0, w * 0.5 + arcW * 0.5, 0);
        grad.addColorStop(0, 'rgba(120,170,255,0.75)');
        grad.addColorStop(1, 'rgba(255,190,120,0.85)');
        ctx.strokeStyle = grad;
        ctx.lineWidth = Math.max(1.4, m * 0.0032);
        ctx.beginPath();
        ctx.moveTo(w * 0.5 - arcW * 0.5, arcY);
        ctx.lineTo(w * 0.5 - arcW * 0.5 + arcW * prog, arcY);
        ctx.stroke();

        // Головка ползунка — короткая яркая риска
        const headX = w * 0.5 - arcW * 0.5 + arcW * prog;
        SS.glow(ctx, headX, arcY, m * 0.022, 'rgba(200,225,255,0.95)', 0.5 + s.secFlash * 0.4);
        ctx.restore();

        /* Время: крупные тонкие цифры */
        const timeStr = pad2(hh) + ':' + pad2(mm);
        const fontSize = Math.min(w * 0.17, h * 0.26);
        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '200 ' + fontSize + 'px "Helvetica Neue", "Segoe UI", system-ui, sans-serif';

        // Мягкое свечение вокруг цифр
        ctx.shadowColor = 'rgba(120,160,255,0.28)';
        ctx.shadowBlur = fontSize * 0.22;
        ctx.fillStyle = 'rgba(238,244,255,0.96)';
        ctx.fillText(timeStr, w * 0.5, h * 0.485);
        ctx.shadowBlur = 0;

        // Секунды — мелким шрифтом справа, приглушённо, по базовой линии минут
        const timeW = ctx.measureText(timeStr).width;
        ctx.font = '300 ' + fontSize * 0.2 + 'px "Helvetica Neue", "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = 'rgba(180,200,235,0.40)';
        ctx.fillText(pad2(ss), w * 0.5 + timeW * 0.5 + fontSize * 0.10, h * 0.485 + fontSize * 0.30);
        ctx.restore();

        /* Дата — под временем, разрядка в ширину */
        const days = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
        const months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
            'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
        const dateStr = days[now.getDay()] + ' · ' + now.getDate() + ' ' + months[now.getMonth()];

        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.font = '300 ' + Math.max(11, m * 0.026) + 'px "Helvetica Neue", "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = 'rgba(150,168,200,0.5)';
        // Разрядка по буквам — минималистичный приём
        this.drawSpacedText(ctx, dateStr, w * 0.5, h * 0.5 + m * 0.13, m * 0.0075);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.88);
    },

    /** Текст с увеличенным межбуквенным интервалом, по центру. */
    drawSpacedText(ctx, text, cx, cy, spacing) {
        const chars = Array.from(text);
        let total = 0;
        for (let i = 0; i < chars.length; i++) total += ctx.measureText(chars[i]).width + spacing;
        total -= spacing;
        let x = cx - total * 0.5;
        for (let i = 0; i < chars.length; i++) {
            const cw = ctx.measureText(chars[i]).width;
            ctx.fillText(chars[i], x + cw * 0.5, cy);
            x += cw + spacing;
        }
    },

    /** Очень медленная дымка: два пятна света, почти невидимые. */
    drawFog(s, t, w, h) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const x1 = w * (0.3 + 0.12 * Math.sin(t * 0.031));
        const y1 = h * (0.35 + 0.10 * Math.cos(t * 0.024));
        SS.glow(ctx, x1, y1, Math.min(w, h) * 0.85, 'rgba(60,90,180,0.9)', 0.085);
        const x2 = w * (0.72 + 0.10 * Math.cos(t * 0.027));
        const y2 = h * (0.68 + 0.09 * Math.sin(t * 0.035));
        SS.glow(ctx, x2, y2, Math.min(w, h) * 0.75, 'rgba(160,100,60,0.9)', 0.07);
        // Еле заметная подсветка за временем — цифры не висят в пустоте
        SS.glow(ctx, w * 0.5, h * 0.48, Math.min(w, h) * 0.40, 'rgba(90,130,220,0.9)', 0.055);
        ctx.restore();
    }
});

function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
}
