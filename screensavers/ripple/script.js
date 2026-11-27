/* Ripple — круги на воде от падающих капель.
 *
 * Поверхность воды настоящая: не набор колец, а поле высот, которое
 * подчиняется волновому уравнению. Каждая капля задаёт импульс в точке
 * падения, дальше волна расходится сама, отражается от краёв и
 * интерферирует с другими волнами. Это даёт честные кольца, которые
 * накладываются друг на друга, а не рисуются независимо.
 *
 * Поле считается на сетке в четверть разрешения — это в 16 раз меньше
 * работы, а картинка после растяжения выглядит гладко. Каждый пиксель
 * закрашивается по двум градиентам: яркость от наклона поверхности
 * (блик от света) и цвет от высоты волны.
 *
 * Слои: вода → блик от волн → отражение света → виньетка.
 */
SS.start({
    title: 'Ripple',

    init(s) {
        s.random = SS.rng(8128);

        /* Сетка поля высот */
        s.cols = 0;
        s.rows = 0;
        s.cur = null;
        s.prev = null;
        s.damping = 0.972;
        s.waveSpeed = 0.22;

        /* Внеэкранный холст: сюда рисуем поле, потом растягиваем на экран */
        s.field = document.createElement('canvas');
        s.fctx = s.field.getContext('2d');
        s.img = null;
        s.imgData = null;

        /* Капли */
        s.timer = 0;
        s.drops = [];

        s.hue = 196;
        s._w = 0;
        s._h = 0;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.cur) return;
        s._w = w;
        s._h = h;

        /* Шаг сетки: 3 px экрана на ячейку. Достаточно, чтобы кольца
         * были круглыми, и мало для скорости. */
        const step = 3;
        s.cols = Math.max(8, Math.ceil(w / step));
        s.rows = Math.max(8, Math.ceil(h / step));

        const n = s.cols * s.rows;
        s.cur = new Float32Array(n);
        s.prev = new Float32Array(n);

        s.field.width = s.cols;
        s.field.height = s.rows;
        s.img = s.fctx.createImageData(s.cols, s.rows);
        s.imgData = s.img.data;

        /* Стартовые капли: иначе первые кадры пустые */
        for (let i = 0; i < 10; i++) {
            this.drop(s, w * (0.1 + s.random() * 0.8), h * (0.1 + s.random() * 0.8),
                0.4 + s.random() * 0.6);
        }

        /* Цветовая база для воды */
        s.waterBase = [8, 18, 34];
    },

    /** Импульс: капля бьёт по поверхности, выбивая локальную ямку. */
    drop(s, x, y, strength) {
        const cx = Math.floor(x / s._w * s.cols);
        const cy = Math.floor(y / s._h * s.rows);
        const rad = 2.0;

        for (let dy = -Math.ceil(rad); dy <= Math.ceil(rad); dy++) {
            for (let dx = -Math.ceil(rad); dx <= Math.ceil(rad); dx++) {
                const gx = cx + dx;
                const gy = cy + dy;
                if (gx < 1 || gy < 1 || gx >= s.cols - 1 || gy >= s.rows - 1) continue;
                const d = Math.hypot(dx, dy);
                if (d > rad) continue;
                /* Гладкий профиль ямки */
                const v = -Math.cos((d / rad) * Math.PI * 0.5) * strength;
                s.prev[gy * s.cols + gx] += v;
            }
        }
    },

    frame(s) {
        const { ctx, w, h, dt } = s;
        this.layout(s);

        /* --- Капли: падают с неровным ритмом --- */
        s.timer -= dt;
        if (s.timer <= 0) {
            const r = s.random;
            /* Несколько капель подряд — поверхность всё время живая */
            const count = r() < 0.35 ? 3 : (r() < 0.6 ? 2 : 1);
            for (let i = 0; i < count; i++) {
                this.drop(s, w * (0.08 + r() * 0.84), h * (0.08 + r() * 0.84),
                    0.45 + r() * 0.55);
            }
            s.timer = 0.30 + r() * 0.85;
        }

        /* --- Шаг волнового уравнения ---
         * Простая явная схема: h(t+1) = 2h - h(t-1) + c²·∇²h.
         * Скорость волны подобрана так, чтобы за кадр волна не
         * проскакивала больше одной ячейки — иначе схема расходится. */
        const c2 = s.waveSpeed;
        const damping = s.damping;
        const cols = s.cols;
        const rows = s.rows;
        const cur = s.cur;
        const prev = s.prev;
        const W = w;
        const H = h;
        const img = s.imgData;

        for (let y = 1; y < rows - 1; y++) {
            const row = y * cols;
            const rowUp = row - cols;
            const rowDown = row + cols;

            for (let x = 1; x < cols - 1; x++) {
                const i = row + x;

                const avg = (cur[i - 1] + cur[i + 1] + cur[rowUp + x] + cur[rowDown + x]) * 0.25;
                const v = cur[i];
                /* Собственно волна */
                let nv = (v * 2 - prev[i] + (avg - v) * c2 * 2.0) * damping;

                /* Края: гасим, чтобы не было отражений от стенок */
                if (x < 3 || y < 3 || x > cols - 4 || y > rows - 4) nv *= 0.94;

                prev[i] = nv;
            }
        }

        /* Меняем буферы */
        s.cur = prev;
        s.prev = cur;

        /* --- Раскраска поля --- */
        const fld = s.cur;
        const n = cols * rows;

        /* Наклон поверхности даёт освещённость: свет сверху-слева */
        for (let y = 0; y < rows; y++) {
            const row = y * cols;
            for (let x = 0; x < cols; x++) {
                const i = row + x;
                const o = i * 4;

                const hgt = fld[i];
                /* Градиент по обеим осям (односторонний на краях) */
                const hL = x > 0 ? fld[i - 1] : hgt;
                const hR = x < cols - 1 ? fld[i + 1] : hgt;
                const hU = y > 0 ? fld[i - cols] : hgt;
                const hD = y < rows - 1 ? fld[i + cols] : hgt;

                const gx = (hR - hL) * 6.0;
                const gy = (hD - hU) * 6.0;

                /* Нормаль к поверхности: N = (-gx, -gy, 1).
                 * Свет L = (-0.5, -0.6, 0.62). Скалярное произведение. */
                const diff = (-gx * -0.5) + (-gy * -0.6) + 0.62;
                const spec = Math.pow(Math.max(0, diff), 3.0);

                /* Смещение высоты в цвет: гребни светлее, ямки темнее */
                const hShift = SS.clamp(hgt * 0.9, -1, 1);

                const base = s.waterBase;
                let r = base[0] + hShift * 26 + spec * 150;
                let g = base[1] + hShift * 44 + spec * 185;
                let b = base[2] + hShift * 62 + spec * 200;

                /* Глубина: у краёв вода темнее, будто уходит под берег */
                const edgeX = Math.min(x, cols - 1 - x) / cols;
                const edgeY = Math.min(y, rows - 1 - y) / rows;
                const edge = Math.min(1, Math.min(edgeX, edgeY) * 5.5);
                const edgeDark = 0.45 + edge * 0.55;
                r *= edgeDark;
                g *= edgeDark;
                b *= edgeDark;

                /* Едва заметный оттенок по глубине: вода не серая */
                const depthFade = 1 - Math.abs(y / rows - 0.45) * 0.3;
                r *= depthFade;
                g *= depthFade;
                b *= depthFade;

                /* Поляризация: у самого гребня добавляем голубизну */
                if (hgt > 0.25) {
                    const glint = Math.min(1, (hgt - 0.25) * 2.4);
                    r += glint * 40;
                    g += glint * 90;
                    b += glint * 120;
                }

                img[o] = r < 0 ? 0 : (r > 255 ? 255 : r);
                img[o + 1] = g < 0 ? 0 : (g > 255 ? 255 : g);
                img[o + 2] = b < 0 ? 0 : (b > 255 ? 255 : b);
                img[o + 3] = 255;
            }
        }

        s.fctx.putImageData(s.img, 0, 0);

        /* --- Вывод: растягиваем поле на экран со сглаживанием --- */
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(s.field, 0, 0, W, H);

        /* --- Свет сверху: мягкое пятно, как от лампы над водой --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, W * 0.42, H * 0.22, Math.max(W, H) * 0.55,
            'rgba(90,150,220,0.9)', 0.10);
        ctx.restore();

        SS.vignette(ctx, W, H, 0.90);
    }
});
