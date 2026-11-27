/* Sand — песочные часы, которые действительно идут.
 *
 * Физика здесь одна, и на ней держится вся сцена: если под песчинкой
 * пусто — она падает; если занято — пробует скользнуть по диагонали;
 * иначе лежит. Из этого правила сами собой получаются осыпающиеся
 * склоны, угол естественного откоса и ровная поверхность горки.
 *
 * Чтобы песок не утёк из сосуда, поле размечается маской: клетка
 * внутри стекла или нет. Песчинка не может шагнуть в клетку вне
 * маски — это и есть стекло.
 *
 * Форма колбы считается по профилю: у горловины узко, к дну плавно
 * расширяется по дуге окружности. Дуга даёт пузырь, степенная
 * функция давала конус.
 *
 * Слои: тёмная комната → ореол лампы → стекло с тенями и бликами →
 * песок верхней колбы → струя в горловине → горка внизу → пыль → виньетка.
 */
SS.start({
    title: 'Sand',

    init(s) {
        s.random = SS.rng(1973);
        this.setup(s);
    },

    /** Геометрия часов, маска и поле песка. Пересобирается при resize. */
    setup(s) {
        const { w, h } = s;

        /* Ячейка 4 px: мелко, но не микроскопически. На 1280×720 это
         * около 320×180 клеток — физика уже ощутима глазом. */
        s.cell = 4;
        s.ox = 0;
        s.oy = 0;
        s.cols = Math.ceil(w / s.cell);
        s.rows = Math.ceil(h / s.cell);
        s._w = w;
        s._h = h;

        const n = s.cols * s.rows;
        s.grid = new Uint8Array(n);
        s.tone = new Uint8Array(n);
        s.mask = new Uint8Array(n);

        /* --- Геометрия часов --- */
        s.cx = w * 0.5;
        s.topY = h * 0.085;
        s.neckY = h * 0.500;
        s.botY = h * 0.915;
        s.wideW = Math.min(w * 0.42, h * 0.52);
        /* Горловина шириной 2.5 клетки — это примерно 10 px. Уже песок
         * застревает пробкой, шире струя превращается в толстый канат
         * и перестаёт читаться как песок. */
        s.neckW = s.cell * 2.5;

        s.halfW = (y) => {
            if (y <= s.topY || y >= s.botY) return s.neckW * 0.5;
            /* t — удалённость от горловины: 0 в горловине, 1 у дна.
             * Раньше t считалась от дна, профиль переворачивался,
             * и получалось яйцо вместо песочных часов. */
            const t = y < s.neckY
                ? (s.neckY - y) / (s.neckY - s.topY)
                : (y - s.neckY) / (s.botY - s.neckY);
            /* Нижняя колба уже верхней: так горка внизу собирается
             * в читаемый конус, а не размазывается тонким слоем
             * по широкому плоскому дну. */
            const wide = y < s.neckY ? s.wideW : s.wideW * 0.66;
            const u = Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t)));
            return s.neckW * 0.5 + (wide * 0.5 - s.neckW * 0.5) * u;
        };

        /* Маска: всё, что внутри стекла. Отступ у горловины не даём —
         * иначе к полуширине добавлялась клетка, и горловина на экране
         * становилась вдвое шире профиля: вместо струи выходил канат. */
        for (let y = 0; y < s.rows; y++) {
            const py = (y + 0.5) * s.cell;
            if (py < s.topY - s.cell || py > s.botY + s.cell) continue;
            const hw = s.halfW(py) - s.cell * 0.5;
            const x0 = Math.max(0, Math.floor((s.cx - hw) / s.cell));
            const x1 = Math.min(s.cols - 1, Math.ceil((s.cx + hw) / s.cell));
            for (let x = x0; x <= x1; x++) s.mask[y * s.cols + x] = 1;
        }

        /* Настоящая горловина уже профиля: в маске она ограничена
         * парой клеток, поэтому песок протекает тонкой струёй, а не
         * сплошным столбом. */
        const neckRow0 = Math.floor((s.neckY - s.cell * 2) / s.cell);
        const neckRow1 = Math.floor((s.neckY + s.cell * 2) / s.cell);
        const cxCell0 = Math.round(s.cx / s.cell);
        for (let y = neckRow0; y <= neckRow1; y++) {
            if (y < 0 || y >= s.rows) continue;
            for (let x = 0; x < s.cols; x++) {
                if (Math.abs(x - cxCell0) > 1) s.mask[y * s.cols + x] = 0;
            }
        }

        this.fill(s);

        /* Пыль в воздухе у лампы */
        s.dust = [];
        for (let i = 0; i < 70; i++) {
            s.dust.push({
                x: s.random(),
                y: s.random(),
                size: 0.5 + s.random() * 1.7,
                rise: 0.004 + s.random() * 0.011,
                phase: s.random() * SS.TAU
            });
        }

        s.flip = 0;
        s.phase = 'run';
        s.phaseTime = 0;
        s.acc = 0;
    },

    /** Засыпка: верхняя колба полна примерно на две трети, внизу
     *  уже есть небольшая горка — часы уже идут. */
    fill(s) {
        const r = s.random;
        const level = s.topY + (s.neckY - s.topY) * 0.26;

        for (let y = 0; y < s.rows; y++) {
            const py = (y + 0.5) * s.cell;
            if (py < level) continue;
            if (py > s.neckY) break;
            for (let x = 0; x < s.cols; x++) {
                const idx = y * s.cols + x;
                if (!s.mask[idx]) continue;
                s.grid[idx] = 1;
                s.tone[idx] = 1 + ((r() * 3) | 0);
            }
        }

        /* Начальная горка внизу: настоящие часы не начинают с пустого
         * дна. Конус с углом откоса собирается сам, но за минуту —
         * а сцена должна читаться сразу, поэтому сажаем его заранее. */
        const coneH = (s.botY - s.neckY) * 0.30;
        const coneBase = s.botY;
        for (let y = 0; y < s.rows; y++) {
            const py = (y + 0.5) * s.cell;
            const depth = coneBase - py;
            if (depth < 0 || depth > coneH) continue;
            /* Полуширина конуса растёт линейно: угол откоса ~35° */
            const hw = depth * 1.05 + s.cell;
            const x0 = Math.max(0, Math.floor((s.cx - hw) / s.cell));
            const x1 = Math.min(s.cols - 1, Math.ceil((s.cx + hw) / s.cell));
            for (let x = x0; x <= x1; x++) {
                const idx = y * s.cols + x;
                if (!s.mask[idx]) continue;
                s.grid[idx] = 1;
                s.tone[idx] = 1 + ((r() * 3) | 0);
            }
        }
    },

    /**
     * Один шаг физики. Проходим снизу вверх: песчинка, ушедшая вниз,
     * не должна обработаться повторно в этом же шаге.
     */
    step(s, parity) {
        const { cols, rows, grid, tone, mask } = s;

        for (let y = rows - 2; y >= 0; y--) {
            /* Направление обхода чередуем по строкам, иначе куча
             * всегда сваливается в одну сторону */
            const ltr = ((y + parity) & 1) === 0;

            for (let k = 0; k < cols; k++) {
                const x = ltr ? k : cols - 1 - k;
                const idx = y * cols + x;
                if (!grid[idx]) continue;

                const below = idx + cols;

                /* 1. Падение вниз */
                if (mask[below] && !grid[below]) {
                    grid[below] = 1;
                    tone[below] = tone[idx];
                    grid[idx] = 0;
                    continue;
                }

                /* 2. Скольжение по диагонали. Порядок случайный, иначе
                 * склон всегда получается с одной стороны. */
                const first = Math.random() < 0.5 ? -1 : 1;
                let moved = false;
                for (let d = 0; d < 2; d++) {
                    const dir = d === 0 ? first : -first;
                    const nx = x + dir;
                    if (nx < 0 || nx >= cols) continue;
                    const diag = below + dir;
                    if (!mask[diag] || grid[diag]) continue;

                    /* Скользит, только если рядом стенка кучи.
                     * На открытом краю песчинка не «летит» наискось —
                     * потому и получается угол естественного откоса. */
                    const side = idx + dir;
                    if (!grid[side] && !grid[below]) continue;

                    grid[diag] = 1;
                    tone[diag] = tone[idx];
                    grid[idx] = 0;
                    moved = true;
                    break;
                }
                if (moved) continue;
            }
        }
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;

        if (w !== s._w || h !== s._h) this.setup(s);

        /* --- Фон: тёмная комната, свет сходится к часам --- */
        const bg = ctx.createRadialGradient(
            w * 0.5, h * 0.45, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.80
        );
        bg.addColorStop(0, '#241a14');
        bg.addColorStop(0.40, '#140f0c');
        bg.addColorStop(1, '#050403');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* Тёплый ореол за часами: они стоят на столе у лампы */
        ctx.save();
        SS.glow(ctx, w * 0.5, h * 0.5, Math.min(w, h) * 0.74,
            'rgba(255,170,80,0.9)', 0.12);
        SS.glow(ctx, w * 0.5, h * 0.5, Math.min(w, h) * 0.26,
            'rgba(255,205,140,0.9)', 0.10);
        ctx.restore();

        /* --- Фаза переворота --- */
        if (s.phase === 'run') {
            s.phaseTime += dt;
            /* Проверяем, не опустела ли верхняя колба. Раз в полсекунды:
             * полный подсчёт поля каждый кадр — лишняя работа. */
            s.checkAcc = (s.checkAcc || 0) + dt;
            if (s.checkAcc > 0.5) {
                s.checkAcc = 0;
                if (this.topEmpty(s)) {
                    s.phase = 'flip';
                    s.phaseTime = 0;
                }
            }
        } else if (s.phase === 'flip') {
            /* 1.4 секунды на поворот. Угол идёт по гладкой кривой,
             * поэтому нет рывка в начале и в конце. */
            const p = SS.clamp(s.phaseTime / 1.4, 0, 1);
            s.flip = SS.smoothstep(p) * Math.PI;
            if (p >= 1) {
                s.flip = 0;
                s.grid.fill(0);
                s.tone.fill(0);
                this.fill(s);
                s.phase = 'run';
                s.phaseTime = 0;
                s.acc = 0;
            }
        }

        /* --- Физика --- */
        if (s.phase === 'run') {
            s.acc += dt;
            /* Шаг физики примерно 11 раз в секунду: двадцать шагов
             * в секунду опорожняли колбу за три секунды, а песочные
             * часы должны идти медленно и завораживать. */
            const stepTime = 1 / 26;
            let guard = 0;
            while (s.acc >= stepTime && guard < 2) {
                this.step(s, guard);
                s.acc -= stepTime;
                guard++;
            }
        }

        /* --- Часы целиком под наклоном во время переворота --- */
        ctx.save();
        if (s.flip > 0.001) {
            ctx.translate(w * 0.5, h * 0.5);
            ctx.rotate(s.flip);
            ctx.translate(-w * 0.5, -h * 0.5);
        }

        this.drawGlass(s, t);
        this.drawSand(s, t);
        this.drawStream(s, t);
        this.drawShine(s, t);
        ctx.restore();

        this.drawDust(s, t);

        SS.vignette(ctx, w, h, 0.88);
    },

    /** Верхняя колба пуста? Достаточно найти десяток песчинок выше
     *  горловины, чтобы ответить «нет». */
    topEmpty(s) {
        const neckRow = Math.floor(s.neckY / s.cell);
        let count = 0;
        for (let y = 0; y < neckRow; y++) {
            const off = y * s.cols;
            for (let x = 0; x < s.cols; x++) {
                if (s.grid[off + x]) {
                    count++;
                    if (count > 12) return false;
                }
            }
        }
        return true;
    },

    /** Стекло: две колбы одним контуром, стойки сверху и снизу. */
    drawGlass(s, t) {
        const { ctx } = s;
        const cell = s.cell;

        /* Контур по профилю: левая половина снизу вверх, правая
         * сверху вниз. Один путь на всю форму. */
        const left = [];
        const right = [];
        const steps = 72;
        for (let i = 0; i <= steps; i++) {
            const y = s.topY + (i / steps) * (s.botY - s.topY);
            const hw = s.halfW(y);
            left.push({ x: s.cx - hw, y: y });
            right.push({ x: s.cx + hw, y: y });
        }

        const trace = () => {
            ctx.beginPath();
            ctx.moveTo(left[0].x, left[0].y);
            for (let i = 1; i < left.length; i++) ctx.lineTo(left[i].x, left[i].y);
            for (let i = right.length - 1; i >= 0; i--) ctx.lineTo(right[i].x, right[i].y);
            ctx.closePath();
        };

        /* Задняя стенка: едва заметная заливка. Без неё песок
         * висит в воздухе, а не лежит в сосуде. */
        trace();
        const inner = ctx.createLinearGradient(s.cx - s.wideW * 0.5, 0, s.cx + s.wideW * 0.5, 0);
        inner.addColorStop(0, 'rgba(255,225,180,0.07)');
        inner.addColorStop(0.35, 'rgba(200,225,240,0.022)');
        inner.addColorStop(0.75, 'rgba(200,225,240,0.012)');
        inner.addColorStop(1, 'rgba(255,225,180,0.055)');
        ctx.fillStyle = inner;
        ctx.fill();

        /* Контур: главная обводка стекла */
        ctx.strokeStyle = 'rgba(222,238,242,0.34)';
        ctx.lineWidth = Math.max(1.2, cell * 0.42);
        trace();
        ctx.stroke();

        /* Вторая, тонкая и светлая — грань стекла */
        ctx.strokeStyle = 'rgba(255,255,252,0.18)';
        ctx.lineWidth = Math.max(0.7, cell * 0.18);
        trace();
        ctx.stroke();

        /* Деревянные стойки: часы стоят, а не летают */
        const capW = s.wideW * 1.30;
        const capH = Math.max(9, s.h * 0.016);
        for (let i = 0; i < 2; i++) {
            const cy = i === 0 ? s.topY : s.botY;
            const grad = ctx.createLinearGradient(0, cy - capH, 0, cy + capH);
            grad.addColorStop(0, SS.hsl(28, 44, 24, 0.96));
            grad.addColorStop(0.5, SS.hsl(31, 50, 15, 0.96));
            grad.addColorStop(1, SS.hsl(24, 42, 8, 0.96));
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.roundRect(s.cx - capW * 0.5, cy - capH * 0.5, capW, capH, capH * 0.40);
            ctx.fill();
            ctx.strokeStyle = 'rgba(255,205,145,0.20)';
            ctx.lineWidth = Math.max(0.8, cell * 0.22);
            ctx.stroke();
        }
    },

    /** Песок. Три тона — три заливки, а не тысяча мелких. */
    drawSand(s, t) {
        const { ctx } = s;
        const cell = s.cell;
        const px = cell - 0.5;

        const tones = [
            { hue: 40, sat: 66, light: 80 },
            { hue: 33, sat: 70, light: 66 },
            { hue: 25, sat: 66, light: 50 }
        ];

        /* Градиент по вертикали общий: верх песка под стеклом в тени,
         * нижняя горка у лампы светлее. Один градиент на все тона —
         * дешевле, чем свой на каждую ячейку. */
        for (let tn = 0; tn < 3; tn++) {
            const tc = tones[tn];
            ctx.beginPath();
            let any = false;
            for (let y = 0; y < s.rows; y++) {
                const rowOff = y * s.cols;
                const py = y * cell;
                for (let x = 0; x < s.cols; x++) {
                    const idx = rowOff + x;
                    if (!s.grid[idx] || s.tone[idx] !== tn + 1) continue;
                    ctx.rect(x * cell, py, px, px);
                    any = true;
                }
            }
            if (!any) continue;
            const g = ctx.createLinearGradient(0, s.topY, 0, s.botY);
            g.addColorStop(0, SS.hsl(tc.hue + 6, tc.sat - 14, tc.light - 34, 0.97));
            g.addColorStop(0.42, SS.hsl(tc.hue + 2, tc.sat - 6, tc.light - 16, 0.97));
            g.addColorStop(0.72, SS.hsl(tc.hue, tc.sat, tc.light - 4, 0.97));
            g.addColorStop(1, SS.hsl(tc.hue - 3, tc.sat, tc.light + 4, 0.97));
            ctx.fillStyle = g;
            ctx.fill();
        }

        /* Свечение на верхушке нижней горки */
        const peak = this.pilePeak(s);
        if (peak > 0) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.fillStyle = 'rgba(255,198,124,0.14)';
            ctx.beginPath();
            ctx.ellipse(s.cx, peak, s.halfW(peak) * 0.95, cell * 3.6, 0, 0, SS.TAU);
            ctx.fill();
            ctx.restore();
        }
    },

    /** Высота верхушки нижней горки — для струи и свечения. */
    pilePeak(s) {
        const cxCell = Math.round(s.cx / s.cell);
        const startRow = Math.floor(s.neckY / s.cell);
        for (let y = startRow; y < s.rows; y++) {
            for (let dx = -2; dx <= 2; dx++) {
                const x = cxCell + dx;
                if (x < 0 || x >= s.cols) continue;
                if (s.grid[y * s.cols + x]) return y * s.cell;
            }
        }
        return 0;
    },

    /** Струя: тонкая светлая нить от горловины до горки. */
    drawStream(s, t) {
        const ctx = s.ctx;
        if (s.phase !== 'run') return;

        const peak = this.pilePeak(s);
        const bottom = peak > 0 ? peak : s.botY;
        const topY = s.neckY + s.cell * 2;
        if (bottom <= topY + s.cell) return;

        const sway = Math.sin(t * 2.4) * s.cell * 0.5;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Широкая мягкая полоса — пыль вокруг струи */
        const g = ctx.createLinearGradient(0, topY, 0, bottom);
        g.addColorStop(0, 'rgba(255,205,140,0.16)');
        g.addColorStop(0.6, 'rgba(255,190,120,0.09)');
        g.addColorStop(1, 'rgba(255,170,100,0.03)');
        ctx.strokeStyle = g;
        ctx.lineWidth = s.cell * 1.5;
        ctx.beginPath();
        ctx.moveTo(s.cx, topY);
        ctx.quadraticCurveTo(s.cx + sway, (topY + bottom) * 0.5, s.cx + sway * 0.4, bottom);
        ctx.stroke();

        /* Ядро струи — яркая нить, но тонкая: это песок, а не вода */
        ctx.strokeStyle = 'rgba(255,240,208,0.55)';
        ctx.lineWidth = Math.max(1, s.cell * 0.5);
        ctx.beginPath();
        ctx.moveTo(s.cx, topY);
        ctx.quadraticCurveTo(s.cx + sway, (topY + bottom) * 0.5, s.cx + sway * 0.4, bottom);
        ctx.stroke();
        ctx.restore();
    },

    /** Блики стекла: длинные полосы вдоль колб, слева от оси. */
    drawShine(s, t) {
        const { ctx } = s;
        const flick = 0.85 + 0.15 * Math.sin(t * 0.7);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < 2; i++) {
            const y0 = i === 0 ? s.topY : s.neckY;
            const y1 = i === 0 ? s.neckY : s.botY;
            for (let k = 1; k <= 2; k++) {
                const x = s.cx - s.halfW(y0 + (y1 - y0) * 0.38) * (0.92 - k * 0.15);
                const grad = ctx.createLinearGradient(x, y0, x, y1);
                grad.addColorStop(0, 'rgba(255,255,240,0)');
                grad.addColorStop(0.35, 'rgba(255,255,240,' + (0.13 * flick / k).toFixed(3) + ')');
                grad.addColorStop(1, 'rgba(255,255,240,0)');
                ctx.strokeStyle = grad;
                ctx.lineWidth = Math.max(1.2, s.cell * (1.6 - k * 0.45));
                ctx.beginPath();
                ctx.moveTo(x, y0 + (y1 - y0) * 0.06);
                ctx.lineTo(s.cx - s.halfW(y1) * (0.88 - k * 0.14), y1 - (y1 - y0) * 0.08);
                ctx.stroke();
            }
        }
        ctx.restore();
    },

    /** Пыль в луче лампы: у краёв кадра её почти нет. */
    drawDust(s, t) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            const y = ((d.y - t * d.rise) % 1 + 1) % 1 * h;
            const x = d.x * w;
            const edge = 1 - Math.abs(x - w * 0.5) / (w * 0.55);
            if (edge <= 0) continue;
            const a = edge * (0.4 + 0.6 * Math.sin(t * 1.1 + d.phase)) * 0.11;
            if (a <= 0) continue;
            ctx.fillStyle = 'rgba(255,215,165,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x, y, d.size, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
