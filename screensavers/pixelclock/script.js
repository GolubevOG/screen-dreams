/* Pixel Clock — пиксельные часы на светодиодной матрице.
 *
 * Время собрано из крупных пикселей по шрифту 3×5. Каждый пиксель —
 * не квадрат, а «светодиод»: скруглённый блок с ореолом и лёгким
 * мерцанием. Оттенок плавно едет по спектру слева направо, поэтому
 * цифры переливаются, как настоящая LED-панель.
 *
 * Фон — та же матрица, но погашенная: еле заметная сетка точек,
 * по которой пробегает волна яркости.
 *
 * Слои: фон-матрица → сетка точек → пиксели времени → прогресс секунд →
 * скан-линии → виньетка.
 */
SS.start({
    title: 'Pixel Clock',

    /* Пиксельный шрифт 3×5: строка = ряд, '1' — горит */
    GLYPHS: {
        '0': ['111', '101', '101', '101', '111'],
        '1': ['010', '110', '010', '010', '111'],
        '2': ['111', '001', '111', '100', '111'],
        '3': ['111', '001', '111', '001', '111'],
        '4': ['101', '101', '111', '001', '001'],
        '5': ['111', '100', '111', '001', '111'],
        '6': ['111', '100', '111', '101', '111'],
        '7': ['111', '001', '001', '001', '001'],
        '8': ['111', '101', '111', '101', '111'],
        '9': ['111', '101', '111', '001', '111'],
        ':': ['000', '010', '000', '010', '000']
    },

    init(s) {
        s.random = SS.rng(4242);

        /* Погашенная матрица фона */
        s.grid = [];
        for (let i = 0; i < 900; i++) {
            s.grid.push({ ph: s.random() * SS.TAU, sp: 0.2 + s.random() * 0.8 });
        }

        s.lastSec = -1;
        s.secFlash = 0;
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        const m = Math.min(w, h);

        /* Фон */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.8);
        bg.addColorStop(0, '#0a0c14');
        bg.addColorStop(0.55, '#05060b');
        bg.addColorStop(1, '#010102');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* Время */
        const now = new Date();
        const pad = (n) => (n < 10 ? '0' + n : '' + n);
        const hh = pad(now.getHours());
        const mm = pad(now.getMinutes());
        const ss = pad(now.getSeconds());
        const timeStr = hh + ':' + mm + ':' + ss;

        if (now.getSeconds() !== s.lastSec) {
            s.lastSec = now.getSeconds();
            s.secFlash = 1;
        }
        s.secFlash = Math.max(0, s.secFlash - dt * 2.4);

        /* Геометрия матрицы: 3×5 на символ, 1 пиксель пробела между символами */
        const chars = timeStr.split('');
        const glyphH = 5;
        const glyphW = 3;
        const gap = 1;
        let cols = 0;
        for (let i = 0; i < chars.length; i++) {
            cols += glyphW;
            if (i < chars.length - 1) cols += gap;
        }

        /* Размер пикселя подбираем так, чтобы матрица заняла ~62% ширины.
         * Шаг пикселя учитываем сразу — иначе блок вылезает за поля. */
        const pitchRatio = 1.06;
        const pxSize = Math.min(
            (w * 0.74) / (cols * pitchRatio),
            (h * 0.40) / (glyphH * pitchRatio)
        );
        const pitch = pxSize * pitchRatio;      // шаг между пикселями
        const blockW = cols * pitch;
        const blockH = glyphH * pitch;
        const ox = w * 0.5 - blockW * 0.5;
        const oy = h * 0.5 - blockH * 0.5;

        /* Фоновая матрица: редкие точки по всему полю */
        this.drawBackMatrix(s, t, w, h, pitch, ox, oy, blockW, blockH);

        /* Пиксели времени */
        let col = 0;
        for (let ci = 0; ci < chars.length; ci++) {
            const glyph = this.GLYPHS[chars[ci]] || this.GLYPHS['0'];
            for (let row = 0; row < glyphH; row++) {
                const line = glyph[row];
                for (let cx = 0; cx < glyphW; cx++) {
                    if (line[cx] !== '1') continue;

                    const px = ox + (col + cx) * pitch;
                    const py = oy + row * pitch;

                    // Оттенок зависит от горизонтальной позиции — перелив
                    const hue = (195 + (col + cx) / cols * 130) % 360;
                    // Волна яркости идёт по диагонали
                    const wave = 0.78 + 0.22 * Math.sin(t * 1.7 - (col + cx) * 0.16 - row * 0.28);
                    const a = wave;

                    this.drawPixel(s, px, py, pxSize, hue, a, true);
                }
            }
            col += glyphW + gap;
        }

        /* Прогресс секунды: ряд мелких пикселей под часами */
        this.drawProgress(s, now, w, h, oy, blockH, pxSize);

        /* Погашенная подпись под часами — пиксельная дата */
        this.drawDate(s, now, w, h, oy + blockH, pxSize);

        /* Скан-линии */
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = 'rgba(0,0,0,0.30)';
        for (let y = 0; y < h; y += 3) ctx.fillRect(0, y, w, 1);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.88);
    },

    /** Один светодиод: ореол, тело, блик. */
    drawPixel(s, x, y, size, hue, alpha, glowOn) {
        const { ctx } = s;
        // Ореол не должен забивать соседей — держим его компактным
        const realSize = size * 1.0;
        const bx = x + (size - realSize) * 0.5;
        const by = y + (size - realSize) * 0.5;

        if (glowOn && alpha > 0.5) {
            const prev = ctx.globalCompositeOperation;
            ctx.globalCompositeOperation = 'lighter';
            const gr = ctx.createRadialGradient(bx + realSize * 0.5, by + realSize * 0.5, 0,
                bx + realSize * 0.5, by + realSize * 0.5, realSize * 1.25);
            gr.addColorStop(0, SS.hsl(hue, 95, 62, alpha * 0.30));
            gr.addColorStop(0.5, SS.hsl(hue, 95, 55, alpha * 0.08));
            gr.addColorStop(1, SS.hsl(hue, 95, 50, 0));
            ctx.fillStyle = gr;
            ctx.fillRect(bx - realSize * 1.3, by - realSize * 1.3, realSize * 3.6, realSize * 3.6);
            ctx.globalCompositeOperation = prev;
        }

        /* Тело светодиода: скруглённый квадрат */
        const r = realSize * 0.22;
        const grad = ctx.createLinearGradient(bx, by, bx + realSize, by + realSize);
        grad.addColorStop(0, SS.hsl(hue, 90, 76, alpha));
        grad.addColorStop(0.5, SS.hsl(hue, 92, 62, alpha));
        grad.addColorStop(1, SS.hsl(hue, 92, 47, alpha));
        ctx.fillStyle = grad;
        this.roundRect(ctx, bx, by, realSize, realSize, r);
        ctx.fill();

        /* Блик в верхнем левом углу — пиксель выглядит выпуклым */
        if (alpha > 0.4) {
            ctx.fillStyle = 'rgba(255,255,255,' + (alpha * 0.22).toFixed(3) + ')';
            this.roundRect(ctx, bx + realSize * 0.16, by + realSize * 0.16,
                realSize * 0.30, realSize * 0.30, r * 0.5);
            ctx.fill();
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
    },

    /** Матрица на фоне: точки с шагом пикселя, погашенные. */
    drawBackMatrix(s, t, w, h, pitch, ox, oy, blockW, blockH) {
        const { ctx } = s;
        const size = pitch * 0.34;
        const cols = Math.ceil(w / pitch);
        const rows = Math.ceil(h / pitch);

        ctx.save();
        for (let gy = 0; gy < rows; gy++) {
            for (let gx = 0; gx < cols; gx++) {
                const x = gx * pitch;
                const y = gy * pitch;
                // Не рисуем под часами — там свои пиксели
                if (x > ox - pitch && x < ox + blockW + pitch &&
                    y > oy - pitch && y < oy + blockH + pitch) continue;

                // Волна яркости, бегущая по диагонали
                const wave = Math.sin(t * 0.55 - gx * 0.22 - gy * 0.34);
                const a = 0.018 + Math.max(0, wave) * 0.075;
                const hue = (210 + gx * 0.6 + gy * 0.4) % 360;
                ctx.fillStyle = SS.hsl(hue, 60, 55, a);
                ctx.beginPath();
                ctx.arc(x + size * 0.5, y + size * 0.5, size * 0.5, 0, SS.TAU);
                ctx.fill();
            }
        }
        ctx.restore();
    },

    /** Полоса прогресса секунды: 60 мелких пикселей. */
    drawProgress(s, now, w, h, oy, blockH, pxSize) {
        const { ctx } = s;
        const sec = now.getSeconds() + now.getMilliseconds() / 1000;
        const count = 60;
        const cell = pxSize * 0.62;
        const gapPx = cell * 0.42;
        const totalW = count * cell + (count - 1) * gapPx;
        const sx = w * 0.5 - totalW * 0.5;
        const sy = oy + blockH + pxSize * 2.0;

        for (let i = 0; i < count; i++) {
            const x = sx + i * (cell + gapPx);
            const lit = i < sec;
            const hue = (195 + i / count * 130) % 360;
            if (lit) {
                ctx.fillStyle = SS.hsl(hue, 88, 62, 0.9);
            } else {
                ctx.fillStyle = 'rgba(70,85,120,0.16)';
            }
            ctx.fillRect(x, sy, cell, cell * 0.55);
        }

        /* Отметки каждые 10 секунд — чуть выше */
        for (let i = 0; i <= 60; i += 10) {
            const x = sx + i * (cell + gapPx) - gapPx * 0.5;
            if (i === 60) continue;
            ctx.fillStyle = 'rgba(120,150,200,0.22)';
            ctx.fillRect(x, sy - cell * 0.55, Math.max(1, gapPx * 0.6), cell * 1.7);
        }
    },

    /** Дата мелкой пиксельной сеткой — поддерживает стиль. */
    drawDate(s, now, w, h, bottomY, pxSize) {
        const { ctx } = s;
        const days = ['ВС', 'ПН', 'ВТ', 'СР', 'ЧТ', 'ПТ', 'СБ'];
        const months = ['ЯНВ', 'ФЕВ', 'МАР', 'АПР', 'МАЙ', 'ИЮН',
            'ИЮЛ', 'АВГ', 'СЕН', 'ОКТ', 'НОЯ', 'ДЕК'];
        const text = days[now.getDay()] + '  ' + now.getDate() + '  ' + months[now.getMonth()];

        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const fs = Math.max(9, pxSize * 0.62);
        ctx.font = '600 ' + fs + 'px "Cascadia Mono", "Consolas", monospace';
        ctx.fillStyle = 'rgba(130,160,215,0.42)';
        // Разрядка по буквам — пиксельная эстетика
        let width = 0;
        const spacing = fs * 0.28;
        for (let i = 0; i < text.length; i++) width += ctx.measureText(text[i]).width + spacing;
        width -= spacing;
        let cx = w * 0.5 - width * 0.5;
        for (let i = 0; i < text.length; i++) {
            ctx.fillText(text[i], cx + ctx.measureText(text[i]).width * 0.5, bottomY + pxSize * 3.4);
            cx += ctx.measureText(text[i]).width + spacing;
        }
        ctx.restore();
    }
});
