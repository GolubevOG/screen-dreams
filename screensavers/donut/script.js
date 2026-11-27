/* Donut — вращающийся ASCII-тор.
 *
 * Держим идею «бублика из символов», но вместо плоской заливки делаем
 * неоновую трубку в тёмной лаборатории: объёмный тор, вокруг него
 * ореол, снизу — отражение на глянцевом полу.
 *
 * Как строится объём. Тор задан параметрически: угол theta идёт по
 * большому кольцу, phi — по малой окружности трубки. Точку
 * поворачиваем двумя углами (A — вокруг X, B — вокруг Y), получаем
 * координаты в камере. Перспектива — деление на глубину: чем дальше
 * точка, тем ближе она к центру. Символ выбирается по освещённости:
 * нормаль поверхности умножаем на направление света. Такой Z-буфер
 * на символах даёт настоящий самоперекрывающийся тор, а не проекцию
 * контура.
 *
 * Плотность сетки привязана к размеру экрана: на 1280×720 это ~9000
 * сэмплов, из них на экран попадает ~3000 символов — предел по
 * стоимости рисования. Крупные символы рисуются по одному прямо
 * в canvas, без промежуточного буфера.
 */
SS.start({
    title: 'Donut',

    init(s) {
        s.random = SS.rng(7734);
        s._w = 0;
        s._h = 0;
        s.A = 0.60;
        s.B = 0.34;
        s.spin = 0;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.cell) return;
        s._w = w;
        s._h = h;

        /* Размер символа: тор должен занимать ~55% высоты экрана,
         * иначе на большом мониторе он теряется в пустоте. */
        const fontSize = Math.max(9, Math.round(h * 0.020));
        s.fontSize = fontSize;
        s.charW = fontSize * 0.60;
        s.cols = Math.max(32, Math.floor(w / s.charW));
        s.rows = Math.max(20, Math.floor(h / fontSize));
        s.zbuf = new Float32Array(s.cols * s.rows);
        s.chars = new Uint8Array(s.cols * s.rows);
        s.lums = new Float32Array(s.cols * s.rows);

        /* Плотность сетки: 114 колец × 70 трубок ≈ 8000 сэмплов.
         * Меньше — дыры между символами, больше — не влезаем в бюджет. */
        s.thetaStep = 0.055;
        s.phiStep = 0.090;

        /* Символы по яркости — от тени к свету */
        s.ramp = '.,-:;~=+*ox#%@';
        /* Цвет по глубине символа: холодная тень, тёплый блик */
        s.hue = 186;
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        this.layout(s);

        this.drawBackdrop(s, t);

        /* Кольцо вращается вокруг СВОЕЙ оси — силуэт при этом не меняется,
         * а блики текут по трубке. Наклон к камере держим в узком
         * коридоре: при полном обороте по второй оси тор встаёт торцом,
         * дырка пропадает и «бублик» перестаёт читаться. */
        s.spin += 0.55 * s.dt;
        s.A = 0.42 + 0.07 * Math.sin(t * 0.21);
        s.B = 0.20 + 0.09 * Math.sin(t * 0.17 + 1.3);

        this.drawDonut(s, t);
        this.drawFloor(s);

        SS.vignette(ctx, w, h, 0.86);
    },

    /* Фон: тёмная комната с неоновым свечением из центра.
     * Плоская заливка здесь была бы смертью сцены: тор висит в воздухе
     * и без опоры теряет масштаб. */
    drawBackdrop(s, t) {
        const { ctx, w, h } = s;

        const bg = ctx.createRadialGradient(
            w * 0.5, h * 0.48, 0,
            w * 0.5, h * 0.52, Math.max(w, h) * 0.85
        );
        bg.addColorStop(0, 'hsl(200, 40%, 9%)');
        bg.addColorStop(0.45, 'hsl(210, 38%, 5%)');
        bg.addColorStop(1, 'hsl(230, 30%, 2%)');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* Ореол тора — он же освещает «комнату» */
        const pulse = 0.5 + 0.5 * Math.sin(t * 0.9);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, h * 0.47, Math.min(w, h) * 0.62, 'rgba(40,200,255,0.9)', 0.085 + pulse * 0.03);
        SS.glow(ctx, w * 0.5, h * 0.47, Math.min(w, h) * 0.27, 'rgba(120,255,230,0.9)', 0.06 + pulse * 0.03);
        ctx.restore();

        /* Сетка перспективного пола: линии сходятся к точке схода.
         * Это тот единственный слой, который превращает «чёрный экран
         * с тором» в сцену с пространством. */
        const horizon = h * 0.70;
        ctx.save();
        ctx.globalAlpha = 0.20;
        ctx.strokeStyle = 'hsl(190, 70%, 55%)';
        ctx.lineWidth = 1;

        /* Поперечные линии: уходят вглубь с ускорением */
        const flow = (t * 0.35) % 1;
        for (let i = 0; i < 12; i++) {
            const k = ((i + flow) / 12);
            /* Нелинейно: редкие далёкие, частые близкие */
            const y = horizon + (h - horizon) * k * k;
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
        }

        /* Продольные линии, сходящиеся к центру горизонта */
        for (let i = -10; i <= 10; i++) {
            ctx.beginPath();
            ctx.moveTo(w * 0.5 + i * w * 0.045, horizon);
            ctx.lineTo(w * 0.5 + i * w * 0.32, h);
            ctx.stroke();
        }
        ctx.restore();
    },

    drawDonut(s, t) {
        const { ctx, w, h } = s;
        const cols = s.cols;
        const rows = s.rows;
        const zbuf = s.zbuf;
        const chars = s.chars;
        const lums = s.lums;

        zbuf.fill(0);

        const cosA = Math.cos(s.A);
        const sinA = Math.sin(s.A);
        const cosB = Math.cos(s.B);
        const sinB = Math.sin(s.B);

        /* Масштаб проекции в пикселях: тор диаметром ~0.62 высоты экрана */
        const kp = h * 1.70;
        const cx0 = w * 0.5;
        const cy0 = h * 0.47;
        const invCharW = 1 / s.charW;
        const invFont = 1 / s.fontSize;
        /* Радиус большого кольца и трубки в единицах модели */
        const R1 = 1.0;
        const R2 = 0.40;

        /* Свет слева-сверху-спереди: блик должен читаться на кромке трубки */
        const lx = -0.42;
        const ly = -0.62;
        const lz = -0.66;

        const rampLen = s.ramp.length;

        let theta = 0;
        for (let ti = 0; theta < SS.TAU; ti++) {
            theta = ti * s.thetaStep;
            const cosT = Math.cos(theta);
            const sinT = Math.sin(theta);

            /* Окружность трубки в системе тора */
            const cx = R1 + R2 * cosT;
            const cy = R2 * sinT;

            for (let pi = 0; pi < SS.TAU / s.phiStep; pi++) {
                const phi = pi * s.phiStep;
                const cosP = Math.cos(phi);
                const sinP = Math.sin(phi);

                /* Точка на торе в пространстве модели */
                const px = cx * cosP;
                const py = cx * sinP;
                const pz = cy;

                /* Поворот вокруг X (угол A) */
                const y1 = py * cosA - pz * sinA;
                const z1 = py * sinA + pz * cosA;
                /* Поворот вокруг Y (угол B) */
                const x2 = px * cosB + z1 * sinB;
                const z2 = -px * sinB + z1 * cosB;

                /* Камера отодвинута на 5 — иначе перспектива сходит с ума */
                const depth = z2 + 5.2;
                const ooz = 1 / depth;

                const sx = cx0 + kp * ooz * x2;
                const sy = cy0 - kp * ooz * y1;

                const xi = Math.round(sx * invCharW);
                const yi = Math.round(sy * invFont);
                if (xi < 0 || xi >= cols || yi < 0 || yi >= rows) continue;

                const idx = yi * cols + xi;
                if (ooz <= zbuf[idx]) continue;

                /* Нормаль поверхности: для тора это направление от оси
                 * трубки к точке, повёрнутое теми же углами. */
                const nx = cosT * cosP;
                const ny = cosT * sinP;
                const nz = sinT;

                const ny1 = ny * cosA - nz * sinA;
                const nz1 = ny * sinA + nz * cosA;
                const nx2 = nx * cosB + nz1 * sinB;
                const nz2 = -nx * sinB + nz1 * cosB;

                /* Ламберт: скалярное произведение нормали и света */
                let lum = nx2 * lx + ny1 * ly + nz2 * lz;
                lum = SS.clamp(lum * 1.35 + 0.32, 0, 1);

                /* Френель по краям трубки — узкая светлая кромка */
                const rim = Math.pow(1 - Math.abs(nz2), 3) * 0.5;

                /* Атмосферная перспектива: дальняя стенка тóра глуше,
                 * ближняя ярче. Без этого дырка сливается с телом —
                 * и «бублик» превращается в бесформенное облако. */
                const fog = SS.clamp((depth - 3.9) / 3.0, 0, 1);
                const dim = 1 - fog * 0.55;
                lum *= dim;

                /* Бегущая полоса по трубке: тор вращается вокруг своей
                 * оси, а поскольку форма симметрична, вращение видно
                 * только по такому «ползущему» блику. */
                const band = 0.5 + 0.5 * Math.sin(theta * 2 + phi * 2 - s.spin * 2.4);
                const rimF = rim * dim * (0.5 + band * 0.8);
                lum = SS.clamp(lum + band * 0.14, 0, 1);

                zbuf[idx] = ooz;
                const ci = 1 + Math.round((lum + rimF) * (rampLen - 1));
                chars[idx] = ci > rampLen - 1 ? rampLen - 1 : ci;
                lums[idx] = (lum + rimF) * (1 - fog * 0.45);
            }
        }

        /* --- Вывод буфера --- */
        ctx.save();
        ctx.font = s.fontSize + 'px ui-monospace, "Cascadia Mono", monospace';
        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';

        /* Свечение всей фигуры под символами: аддитивный ореол.
         * Обходим только занятые ячейки — это дешевле полного экрана. */
        ctx.globalCompositeOperation = 'lighter';

        let drawn = 0;
        for (let y = 0; y < rows; y++) {
            const rowOff = y * cols;
            for (let x = 0; x < cols; x++) {
                const ci = chars[rowOff + x];
                if (!ci) continue;
                drawn++;

                const lu = lums[rowOff + x];
                const ch = s.ramp[Math.min(rampLen - 1, ci - 1)];
                const px = x * s.charW;
                const py = y * s.fontSize;

                /* Цвет: холодный циан в тени → тёплый мятный блик.
                 * Один и тот же оттенок с разной светлотой держит палитру. */
                const hue = s.hue + lu * 34;
                const light = 34 + lu * 52;
                const sat = 82 - lu * 16;

                /* Ореол: та же ячейка, шире и прозрачнее */
                ctx.fillStyle = SS.hsl(hue, sat, Math.min(72, light + 12), 0.055 + lu * 0.09);
                ctx.fillText(ch, px, py);

                /* Тело символа */
                ctx.globalCompositeOperation = 'source-over';
                ctx.fillStyle = SS.hsl(hue, sat, light, 0.55 + lu * 0.45);
                ctx.fillText(ch, px, py);
                ctx.globalCompositeOperation = 'lighter';
            }
        }
        ctx.restore();
        s.drawn = drawn;
    },

    /* Отражение тора на полу: вертикальное зеркало с затуханием.
     * Дешёвый трюк, который сильно добавляет глубины. */
    drawFloor(s) {
        const { ctx, w, h } = s;
        const horizon = h * 0.70;

        const g = ctx.createLinearGradient(0, horizon, 0, h);
        g.addColorStop(0, 'rgba(20,180,210,0.055)');
        g.addColorStop(0.35, 'rgba(20,150,190,0.028)');
        g.addColorStop(1, 'rgba(20,120,160,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, horizon, w, h - horizon);
    }
});
