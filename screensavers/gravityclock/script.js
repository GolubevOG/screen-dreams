/* Gravity Clock — часы с гравитацией.
 *
 * Цифры собраны из маленьких частиц. Когда разряд меняется, его частицы
 * теряют опору: падают, отскакивают от пола и пружиной возвращаются на
 * новые позиции. Меняется только тот разряд, который действительно
 * изменился — остальные стоят неподвижно.
 *
 * Для каждого из 8 разрядов (ЧЧ:ММ:СС) своя группа частиц. Маска каждого
 * символа сэмплируется из offscreen-канваса.
 *
 * Слои: тёмный фон с мягким светом → пол → частицы → отражение → виньетка.
 */
SS.start({
    title: 'Gravity Clock',

    /* Разряды времени: 8 позиций, включая два двоеточия */
    SLOTS: 8,

    init(s) {
        s.random = SS.rng(2468);

        /* Маска для одного символа */
        s.maskCanvas = document.createElement('canvas');
        s.maskCanvas.width = 60;
        s.maskCanvas.height = 96;
        s.maskCtx = s.maskCanvas.getContext('2d', { willReadFrequently: true });

        /* Группы частиц по разрядам */
        s.groups = [];
        for (let i = 0; i < this.SLOTS; i++) {
            s.groups.push({ glyph: null, particles: [] });
        }

        s.flash = 0;
        s.lastSecond = -1;

        /* Стартовое заполнение без анимации */
        this.syncTime(s, true);
    },

    /** Точки-цели для одного символа в нормированных координатах 0..1. */
    glyphPoints(s, ch) {
        const mw = s.maskCanvas.width;
        const mh = s.maskCanvas.height;
        const g = s.maskCtx;
        g.clearRect(0, 0, mw, mh);
        g.fillStyle = '#fff';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.font = 'bold 78px "Segoe UI", system-ui, sans-serif';
        g.fillText(ch, mw * 0.5, mh * 0.5);

        const data = g.getImageData(0, 0, mw, mh).data;
        const pts = [];
        const step = 2;
        for (let y = 0; y < mh; y += step) {
            for (let x = 0; x < mw; x += step) {
                if (data[(y * mw + x) * 4 + 3] > 130) {
                    pts.push({ x: x / mw, y: y / mh });
                }
            }
        }
        return pts;
    },

    /** Синхронизирует частицы с текущим временем. */
    syncTime(s, initial) {
        const now = new Date();
        const timeStr = pad2(now.getHours()) + ':' + pad2(now.getMinutes()) + ':' + pad2(now.getSeconds());
        const chars = timeStr.split('');

        let changed = false;

        for (let i = 0; i < chars.length; i++) {
            const group = s.groups[i];
            const ch = chars[i];
            if (group.glyph === ch) continue;

            group.glyph = ch;
            changed = true;
            const pts = this.glyphPoints(s, ch);

            if (initial || group.particles.length === 0) {
                /* Первый раз — ставим сразу на места */
                group.particles = pts.map((p) => ({
                    tx: p.x, ty: p.y, x: p.x, y: p.y, vx: 0, vy: 0,
                    size: 2.6 + s.random() * 1.6,
                    hue: 200 + s.random() * 45,
                    delay: 0
                }));
                continue;
            }

            /* Догоняем количество */
            while (group.particles.length < pts.length) {
                const donor = group.particles.length
                    ? group.particles[Math.floor(s.random() * group.particles.length)]
                    : { x: 0.5, y: 0.5 };
                group.particles.push({
                    tx: donor.x, ty: donor.y, x: donor.x, y: donor.y, vx: 0, vy: 0,
                    size: 2.6 + s.random() * 1.6,
                    hue: 200 + s.random() * 45,
                    delay: 0
                });
            }

            /* Перемешиваем цели внутри разряда, чтобы не ехали по порядку */
            const shuffled = pts.slice();
            for (let k = shuffled.length - 1; k > 0; k--) {
                const j = Math.floor(s.random() * (k + 1));
                const tmp = shuffled[k];
                shuffled[k] = shuffled[j];
                shuffled[j] = tmp;
            }

            for (let k = 0; k < group.particles.length; k++) {
                const p = group.particles[k];
                if (k < shuffled.length) {
                    p.tx = shuffled[k].x;
                    p.ty = shuffled[k].y;
                    // Лёгкий подброс: разряд «рассыпается» и собирается
                    p.vx = (s.random() - 0.5) * 0.30;
                    p.vy = -0.10 - s.random() * 0.22;
                    p.delay = s.random() * 0.10;
                } else {
                    // Лишние частицы уходят вниз за пределы кадра
                    p.tx = p.x;
                    p.ty = 1.8;
                    p.vx = (s.random() - 0.5) * 0.15;
                    p.vy = 0;
                    p.delay = 0;
                }
            }
        }

        if (changed && !initial) s.flash = 1;
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;

        const sec = new Date().getSeconds();
        if (sec !== s.lastSecond) {
            s.lastSecond = sec;
            this.syncTime(s, false);
        }
        s.flash = Math.max(0, s.flash - dt * 2.2);

        /* Фон */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.58, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.9);
        bg.addColorStop(0, '#0b1120');
        bg.addColorStop(0.5, '#05070d');
        bg.addColorStop(1, '#010103');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* Пол: линия, к которой падают частицы */
        const floorY = h * 0.84;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const floorGrad = ctx.createLinearGradient(0, floorY, 0, h);
        floorGrad.addColorStop(0, 'rgba(70,110,200,0.09)');
        floorGrad.addColorStop(1, 'rgba(40,70,140,0)');
        ctx.fillStyle = floorGrad;
        ctx.fillRect(0, floorY, w, h - floorY);
        ctx.restore();

        /* Геометрия всей строки времени */
        const pad = 0.012;                      // доля пробела между разрядами
        const totalCols = this.SLOTS + (this.SLOTS - 1) * pad;
        const rowH = Math.min(h * 0.30, w * 0.115);
        const colW = rowH * (60 / 96);          // пропорция маски символа
        const rowW = colW * totalCols;
        const ox = w * 0.5 - rowW * 0.5;
        const oy = h * 0.5 - rowH * 0.5;

        this.updateParticles(s, dt);

        /* Подсветка за цифрами */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, h * 0.5, rowW * 0.55, 'rgba(70,130,235,0.9)', 0.09 + s.flash * 0.07);
        ctx.restore();

        /* Частицы всех разрядов */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let gi = 0; gi < s.groups.length; gi++) {
            const group = s.groups[gi];
            const gx = ox + colW * (gi + gi * pad);
            for (let i = 0; i < group.particles.length; i++) {
                const p = group.particles[i];
                if (p.y > 1.3) continue;
                const px = gx + p.x * colW;
                const py = oy + p.y * rowH;
                const moving = p.delay > 0 ||
                    Math.abs(p.x - p.tx) + Math.abs(p.y - p.ty) > 0.006;
                const a = moving ? 0.75 : 0.95;
                const size = p.size * (moving ? 1.15 : 1);
                ctx.fillStyle = SS.hsl(p.hue, 80, moving ? 82 : 72, a);
                ctx.fillRect(px - size * 0.5, py - size * 0.5, size, size);
            }
        }
        ctx.restore();

        /* Отражение на полу: сильно ослабленная и сжатая копия */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let gi = 0; gi < s.groups.length; gi++) {
            const group = s.groups[gi];
            const gx = ox + colW * (gi + gi * pad);
            for (let i = 0; i < group.particles.length; i++) {
                const p = group.particles[i];
                if (p.y > 1.2) continue;
                const px = gx + p.x * colW;
                const py = oy + rowH + (1 - p.y) * rowH * 0.40;
                // Затухание с расстоянием от строки — отражение тает вниз
                const fade = 0.055 * Math.max(0, 1 - (py - oy - rowH) / (rowH * 0.5));
                if (fade <= 0) continue;
                ctx.fillStyle = SS.hsl(p.hue, 60, 65, fade);
                ctx.fillRect(px, py, p.size * 0.85, p.size);
            }
        }
        ctx.restore();

        SS.vignette(ctx, w, h, 0.88);
    },

    updateParticles(s, dt) {
        const gravity = 1.6;
        const k = 34;
        const damp = 9;

        for (let gi = 0; gi < s.groups.length; gi++) {
            const list = s.groups[gi].particles;
            for (let i = 0; i < list.length; i++) {
                const p = list[i];

                if (p.delay > 0) {
                    p.delay -= dt;
                    p.vy += gravity * dt;
                    p.x += p.vx * dt;
                    p.y += p.vy * dt;
                    if (p.y > 0.98 && p.vy > 0) {
                        p.y = 0.98;
                        p.vy *= -0.38;
                        p.vx *= 0.7;
                    }
                    continue;
                }

                // Пружина к цели
                p.vx += (p.tx - p.x) * k * dt;
                p.vy += (p.ty - p.y) * k * dt;
                p.vx *= Math.max(0, 1 - damp * dt);
                p.vy *= Math.max(0, 1 - damp * dt);
                p.x += p.vx * dt;
                p.y += p.vy * dt;

                // Пружина не всегда успевает удержать — возвращаем жёстко при сближении
                if (Math.abs(p.x - p.tx) < 0.0008 && Math.abs(p.y - p.ty) < 0.0008) {
                    p.x = p.tx;
                    p.y = p.ty;
                    p.vx = 0;
                    p.vy = 0;
                }
            }
        }
    }
});

function pad2(n) {
    return n < 10 ? '0' + n : '' + n;
}
