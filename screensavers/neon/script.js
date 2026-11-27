/* Neon — киберпанк-вывеска в ночном переулке.
 *
 * Композиция: над мокрой бетонной стеной видны дальние крыши с огнями окон,
 * на стене — неоновая вывеска из трубок. Буквы собраны из отрезков (без
 * шрифтов), каждая трубка рисуется тремя слоями: широкое гало → среднее
 * свечение → почти белое ядро. Одна буква «умирает» с заиканием дросселя.
 * Внизу — лужа, в которой вывеска отражается с рябью.
 *
 * Слои: небо → крыши с окнами → мокрая стена с потёками → засветка стены →
 * вывеска (offscreen-слой) → капли → лужа с отражением → дождевая дымка.
 */

/** Отрезки букв в единичном квадрате: [x1, y1, x2, y2]. */
const GLYPH_STROKES = {
    N: [[0, 1, 0, 0], [0, 0, 1, 1], [1, 1, 1, 0]],
    E: [[1, 0, 0, 0], [0, 0, 0, 1], [0, 0.5, 0.72, 0.5], [0, 1, 1, 1]],
    O: [[0, 0.18, 0, 0.82], [0, 0.82, 0.5, 1], [0.5, 1, 1, 0.82],
        [1, 0.82, 1, 0.18], [1, 0.18, 0.5, 0], [0.5, 0, 0, 0.18]],
    X: [[0, 0, 1, 1], [1, 0, 0, 1]],
    T: [[0, 0, 1, 0], [0.5, 0, 0.5, 1]],
    R: [[0, 1, 0, 0], [0, 0, 0.80, 0.05], [0.80, 0.05, 0.86, 0.44],
        [0.86, 0.44, 0, 0.50], [0.34, 0.50, 1, 1]],
    M: [[0, 1, 0, 0], [0, 0, 0.5, 0.50], [0.5, 0.50, 1, 0], [1, 0, 1, 1]],
    I: [[0.5, 0, 0.5, 1]]
};

SS.start({
    title: 'Neon',

    init(s) {
        s.random = SS.rng(88112);
        s.noise = SS.makeNoise(2024);

        // Вывеска: слово из букв-трубок и тёплая мелкая строка под ним
        s.sign = [];
        const word = 'NEON';
        for (let i = 0; i < word.length; i++) {
            s.sign.push({
                glyph: GLYPH_STROKES[word[i]] || GLYPH_STROKES.O,
                // Чётные — маджента, нечётные — циан
                hue: i % 2 === 0 ? 320 : 188,
                flick: 1
            });
        }
        s.subSign = [];
        const sub = 'XTRM';
        for (let i = 0; i < sub.length; i++) {
            s.subSign.push({ glyph: GLYPH_STROKES[sub[i]] || GLYPH_STROKES.I });
        }

        // Буква-«дефект»: гаснет рывками
        s.deadIndex = 1;
        s.deadOn = true;
        s.deadTimer = 1.2 + s.random() * 2.5;

        // Слой вывески — на нём рисуем трубки, потом масштабируем в отражение
        s.signLayer = document.createElement('canvas');
        s.signLayer.width = Math.max(2, Math.round(s.w * 0.5));
        s.signLayer.height = Math.max(2, Math.round(s.h * 0.5));
        s.signCtx = s.signLayer.getContext('2d');

        // Мокрый бетон: вертикальные потёки
        s.streaks = [];
        for (let i = 0; i < 80; i++) {
            s.streaks.push({
                x: s.random(),
                w: 0.001 + s.random() * 0.009,
                a: 0.02 + s.random() * 0.09,
                len: 0.28 + s.random() * 0.72,
                y0: s.random() * 0.5
            });
        }

        // Капли, стекающие по стене
        s.drops = [];
        for (let i = 0; i < 24; i++) {
            s.drops.push({
                x: 0.04 + s.random() * 0.92,
                y: s.random(),
                speed: 0.02 + s.random() * 0.08,
                size: 0.7 + s.random() * 2.0,
                wobble: s.random() * SS.TAU
            });
        }

        // Дальние крыши над стеной
        s.skyline = [];
        let sx = -0.05;
        while (sx < 1.05) {
            const bw = 0.035 + s.random() * 0.075;
            s.skyline.push({
                x: sx,
                w: bw,
                h: 0.09 + s.random() * 0.26,
                hue: s.random() > 0.55 ? 188 : 320,
                winSeed: s.random()
            });
            sx += bw * (0.88 + s.random() * 0.45);
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        // Ключевые линии композиции
        const roofsY = h * 0.32;      // линия крыш — верх стены
        const waterY = h * 0.80;      // кромка лужи
        const signCY = h * 0.50;
        const signW = Math.min(w * 0.62, h * 1.20);
        const signX = (w - signW) * 0.5;
        const signH = signW * 0.24;

        /* ---- 1. Небо ---- */
        const sky = ctx.createLinearGradient(0, 0, 0, roofsY + 10);
        sky.addColorStop(0, '#060410');
        sky.addColorStop(0.45, '#12081e');
        sky.addColorStop(0.80, '#251033');
        sky.addColorStop(1, '#3a1533');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, roofsY + 10);

        // Засветка города у линии крыш
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const haze = ctx.createRadialGradient(w * 0.5, roofsY, 0, w * 0.5, roofsY, Math.max(w, h) * 0.68);
        haze.addColorStop(0, 'rgba(170,36,100,0.34)');
        haze.addColorStop(0.4, 'rgba(80,20,80,0.16)');
        haze.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = haze;
        ctx.fillRect(0, 0, w, roofsY + 10);
        ctx.restore();

        /* ---- 2. Крыши с огнями окон ---- */
        for (let i = 0; i < s.skyline.length; i++) {
            const b = s.skyline[i];
            const bx = b.x * w;
            const bw = b.w * w;
            const bh = b.h * h;
            ctx.fillStyle = '#080311';
            ctx.fillRect(bx, roofsY - bh, bw, bh + 4);

            // Окна: детерминированно «включённые» ячейки
            const cols = Math.max(1, Math.floor(bw / 10));
            const rows = Math.max(1, Math.floor(bh / 13));
            for (let r = 0; r < rows; r++) {
                for (let c = 0; c < cols; c++) {
                    const v = Math.sin(b.winSeed * 93.1 + r * 17.3 + c * 7.7) * 0.5 + 0.5;
                    if (v < 0.46) continue;
                    const flick = 0.6 + 0.4 * Math.sin(t * 0.5 + r * 2.1 + b.winSeed * 9);
                    ctx.fillStyle = SS.hsl(b.hue, 85, 62, 0.30 * flick);
                    ctx.fillRect(bx + c * 10 + 3, roofsY - bh + r * 13 + 4, 3, 4);
                }
            }
        }

        /* ---- 3. Мокрая стена ---- */
        const wall = ctx.createLinearGradient(0, roofsY, 0, h);
        wall.addColorStop(0, '#14101f');
        wall.addColorStop(0.35, '#191228');
        wall.addColorStop(0.75, '#1d1230');
        wall.addColorStop(1, '#100a1a');
        ctx.fillStyle = wall;
        ctx.fillRect(0, roofsY, w, h - roofsY);

        // Кладка: блоки со сдвигом по рядам, швы темнее тела стены
        const blockH = Math.max(16, h * 0.038);
        const blockW = Math.max(46, w * 0.072);
        ctx.strokeStyle = 'rgba(0,0,0,0.30)';
        ctx.lineWidth = 1;
        for (let row = 0, y = roofsY; y < waterY; row++, y += blockH) {
            const offset = (row % 2) * blockW * 0.5;
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
            for (let x = -offset; x < w; x += blockW) {
                ctx.beginPath();
                ctx.moveTo(x, y);
                ctx.lineTo(x, Math.min(y + blockH, waterY));
                ctx.stroke();
            }
        }

        // Потёки по бетону
        for (let i = 0; i < s.streaks.length; i++) {
            const st = s.streaks[i];
            const sx = st.x * w;
            const sy = roofsY + st.y0 * (waterY - roofsY);
            const sh = Math.max(20, st.len * (waterY - roofsY) * 0.8);
            const g = ctx.createLinearGradient(0, sy, 0, sy + sh);
            g.addColorStop(0, 'rgba(120,85,175,0)');
            g.addColorStop(0.35, 'rgba(125,95,185,' + (st.a * 1.5).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(90,55,140,0)');
            ctx.fillStyle = g;
            ctx.fillRect(sx, sy, Math.max(1, st.w * w), sh);
        }

        // Горизонтальные швы плит
        ctx.strokeStyle = 'rgba(0,0,0,0.34)';
        ctx.lineWidth = 1;
        for (let i = 1; i < 5; i++) {
            const y = roofsY + (waterY - roofsY) * (i / 5);
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
        }

        // Мокрые блики: короткие светлые штрихи — стена отражает вывеску
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 130; i++) {
            const hx = ((i * 197.3) % (w + 40)) - 20;
            const hy = roofsY + ((i * 71.7) % (waterY - roofsY));
            const near = 1 - Math.min(1, Math.abs(hx - w * 0.5) / (w * 0.62));
            const a = (0.012 + 0.05 * near) * (0.6 + 0.4 * Math.sin(t * 0.8 + i * 0.7));
            if (a <= 0) continue;
            ctx.fillStyle = 'rgba(210,150,240,' + a.toFixed(4) + ')';
            ctx.fillRect(hx, hy, 3 + (i % 5) * 4, 1);
        }
        ctx.restore();

        /* ---- 4. Засветка стены от вывески ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const spill = ctx.createRadialGradient(w * 0.5, signCY, 0, w * 0.5, signCY, signW * 1.05);
        spill.addColorStop(0, 'rgba(200,40,140,0.22)');
        spill.addColorStop(0.32, 'rgba(140,30,120,0.11)');
        spill.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = spill;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();

        /* ---- 5. Вывеска: рисуем в offscreen, затем композит ---- */
        this.updateSign(s, t);

        const sc = s.signCtx;
        const half = s.signLayer.width / w;
        sc.clearRect(0, 0, s.signLayer.width, s.signLayer.height);
        sc.save();
        sc.scale(half, half);

        // Направляющие концы трубок — «монтаж» вывески
        sc.save();
        sc.globalCompositeOperation = 'lighter';
        sc.strokeStyle = 'rgba(90,50,120,0.40)';
        sc.lineWidth = 2;
        sc.beginPath();
        sc.moveTo(signX - signW * 0.09, signCY);
        sc.lineTo(signX - signW * 0.02, signCY);
        sc.moveTo(signX + signW * 1.02, signCY);
        sc.lineTo(signX + signW * 1.09, signCY);
        sc.stroke();
        sc.restore();

        this.renderWord(s, sc, signX, signCY, signW, signH, t);
        this.renderSub(s, sc, signX, signCY + signH * 0.80, signW * 0.56, signH * 0.30, t);

        sc.restore();

        /* ---- 6. Отражение вывески в луже ---- */
        this.drawPuddle(s, waterY, t);

        // Отражение: берём область вывески из слоя и растягиваем полосами
        // вниз по луже. Чем ниже полоса — тем сильнее рябь и слабее яркость.
        const reflTop = waterY + 2;
        const reflH = Math.min(h - reflTop - 3, h * 0.20);
        const bands = 48;
        // Область источника: строка вывески целиком, с запасом на гало
        const srcX = (signX - signW * 0.06) * half;
        const srcW = signW * 1.12 * half;
        const srcTop = (signCY - signH * 1.05) * half;
        const srcH = signH * 2.15 * half;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(1.6 * s.quality) + 'px)';
        for (let i = 0; i < bands; i++) {
            const p = i / (bands - 1);
            const dy = reflTop + p * reflH;
            const bandH = reflH / bands + 2.4;
            const wob = Math.sin(t * 1.5 + i * 0.5) * (1 + p * 7);
            const grow = 1 + p * 0.09;
            // Источник идёт снизу вверх — отражение перевёрнуто
            const srcY = srcTop + srcH * (1 - p) * 0.99;
            const srcBH = Math.max(1, srcH / bands);

            ctx.globalAlpha = 0.46 * Math.pow(1 - p, 1.4);
            ctx.drawImage(
                s.signLayer,
                srcX, srcY, srcW, srcBH,
                signX - signW * (grow - 1) * 0.5 + wob, dy, signW * grow, bandH
            );
        }
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        /* ---- 7. Сама вывеска поверх отражения ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.drawImage(s.signLayer, 0, 0, w, h);
        ctx.restore();

        /* ---- 8. Капли по стене ---- */
        this.drawDrops(s, t, roofsY, waterY);

        /* ---- 9. Дождевая дымка ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 80; i++) {
            const px = ((i * 137.5 + t * 24) % (w + 120)) - 60;
            const py = ((i * 91.7 + t * 205) % (h + 110)) - 55;
            ctx.fillStyle = 'rgba(180,200,255,0.05)';
            ctx.fillRect(px, py, 1.1, 9 + (i % 5) * 3);
        }
        ctx.restore();

        SS.vignette(ctx, w, h, 0.90);
    },

    /** Мерцание: одна буква «умирает» рывками, остальные чуть дышат. */
    updateSign(s, t) {
        s.deadTimer -= s.dt;
        if (s.deadTimer <= 0) {
            s.deadOn = !s.deadOn;
            const r = s.random();
            // Погасла — держим темноту коротко, зажглась — долго
            s.deadTimer = s.deadOn ? 0.5 + r * 2.6 : 0.05 + r * 0.38;
        }
        for (let i = 0; i < s.sign.length; i++) {
            const g = s.sign[i];
            g.flick = i === s.deadIndex
                ? (s.deadOn ? 1 : 0.05)
                : 0.82 + 0.18 * Math.sin(t * 1.7 + i * 1.9);
        }
    },

    /** Основное слово: буквы в ряд по центру вывески. */
    renderWord(s, c, x0, cy, width, height, t) {
        const n = s.sign.length;
        const letterW = height * 0.60;
        const gap = (width - letterW * n) / (n + 1);

        for (let i = 0; i < n; i++) {
            const g = s.sign[i];
            const lx = x0 + gap + i * (letterW + gap);
            const ly = cy - height * 0.5;
            const a = g.flick;

            // Гало, свечение, ядро — три слоя
            this.strokeGlyph(s, c, g.glyph, lx, ly, letterW, height, g.hue, a * 0.80, 0);
            this.strokeGlyph(s, c, g.glyph, lx, ly, letterW, height, g.hue, a, 1);
            if (a > 0.85) {
                this.strokeGlyph(s, c, g.glyph, lx, ly, letterW, height, g.hue, 0.95, 2);
            }

            // Электрод крепления слева от буквы
            c.save();
            c.globalCompositeOperation = 'lighter';
            c.fillStyle = SS.hsl(g.hue, 100, 76, 0.5 * a);
            c.beginPath();
            c.arc(lx - gap * 0.45, cy, 1.8, 0, SS.TAU);
            c.fill();
            c.restore();
        }
    },

    /** Тёплая мелкая строка под вывеской. */
    renderSub(s, c, x0, cy, width, height, t) {
        const n = s.subSign.length;
        const letterW = height * 0.52;
        const gap = (width - letterW * n) / (n - 1);
        const choral = 0.70 + 0.30 * Math.sin(t * 3.1);
        for (let i = 0; i < n; i++) {
            const lx = x0 + i * (letterW + gap);
            this.strokeGlyph(s, c, s.subSign[i].glyph, lx, cy - height * 0.5, letterW, height, 42, choral * 0.8, 0);
            this.strokeGlyph(s, c, s.subSign[i].glyph, lx, cy - height * 0.5, letterW, height, 42, choral, 2);
        }
    },

    /** Одна буква из отрезков. layer: 0 — гало, 1 — свечение, 2 — ядро. */
    strokeGlyph(s, c, glyph, x, y, w, h, hue, alpha, layer) {
        if (alpha <= 0.01) return;
        const prevOp = c.globalCompositeOperation;
        c.globalCompositeOperation = 'lighter';

        if (layer === 0) {
            c.filter = 'blur(' + Math.round(10 * s.quality) + 'px)';
            c.strokeStyle = SS.hsl(hue, 100, 54, alpha * 0.9);
            c.lineWidth = h * 0.17;
        } else if (layer === 1) {
            c.filter = 'blur(' + Math.round(3.5 * s.quality) + 'px)';
            c.strokeStyle = SS.hsl(hue, 100, 64, alpha);
            c.lineWidth = h * 0.085;
        } else {
            c.filter = 'none';
            c.strokeStyle = SS.hsl(hue, 100, 93, alpha);
            c.lineWidth = Math.max(1.5, h * 0.038);
        }

        c.lineCap = 'round';
        c.lineJoin = 'round';
        c.beginPath();
        for (let i = 0; i < glyph.length; i++) {
            const seg = glyph[i];
            c.moveTo(x + seg[0] * w, y + seg[1] * h);
            c.lineTo(x + seg[2] * w, y + seg[3] * h);
        }
        c.stroke();

        c.filter = 'none';
        c.globalCompositeOperation = prevOp;
    },

    drawDrops(s, t, roofsY, waterY) {
        const { ctx, w } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.drops.length; i++) {
            const d = s.drops[i];
            d.y += d.speed * s.dt;
            if (d.y > 1) {
                d.y = -0.02;
                d.x = 0.04 + s.random() * 0.92;
            }
            const x = (d.x + Math.sin(t * 0.7 + d.wobble) * 0.004) * w;
            const y = roofsY + d.y * (waterY - roofsY);

            // Тёмное тело капли и яркий блик — «мокрый» вид
            ctx.fillStyle = 'rgba(8,5,15,0.55)';
            ctx.beginPath();
            ctx.ellipse(x, y, d.size, d.size * 1.9, 0, 0, SS.TAU);
            ctx.fill();

            ctx.fillStyle = 'rgba(205,155,245,' + (0.18 + 0.14 * Math.sin(t * 2 + d.wobble)).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x - d.size * 0.28, y - d.size * 0.5, d.size * 0.42, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawPuddle(s, waterY, t) {
        const { ctx, w, h } = s;

        // Асфальт
        const road = ctx.createLinearGradient(0, waterY, 0, h);
        road.addColorStop(0, '#0e091a');
        road.addColorStop(0.45, '#080510');
        road.addColorStop(1, '#040208');
        ctx.fillStyle = road;
        ctx.fillRect(0, waterY, w, h - waterY);

        // Светлая кромка воды
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const rim = ctx.createLinearGradient(0, waterY - 5, 0, waterY + 7);
        rim.addColorStop(0, 'rgba(190,90,200,0)');
        rim.addColorStop(0.5, 'rgba(205,115,215,0.18)');
        rim.addColorStop(1, 'rgba(150,70,180,0)');
        ctx.fillStyle = rim;
        ctx.fillRect(0, waterY - 5, w, 12);
        ctx.restore();

        // Мокрые блики на асфальте
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 34; i++) {
            const px = (i * 173.3) % w;
            const py = waterY + 6 + ((i * 47.9) % Math.max(1, h - waterY - 8));
            const a = 0.05 + 0.05 * Math.sin(t * 1.6 + i);
            ctx.fillStyle = 'rgba(185,155,235,' + Math.max(0, a).toFixed(3) + ')';
            ctx.fillRect(px, py, 12 + (i % 7) * 9, 1.2);
        }
        ctx.restore();
    }
});
