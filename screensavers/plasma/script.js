/* Plasma — плазменное поле: слоистый свет, который медленно перетекает.
 *
 * Классическая плазма считается суммой синусов в каждой точке экрана.
 * Прежняя версия так и делала, но в полный размер и с радужной
 * палитрой по всему кругу HSV — получалась пёстрая каша.
 *
 * Здесь три вещи исправлены.
 *
 * Первое: поле считается в маленьком буфере (примерно 1/5 экрана) и
 * растягивается на весь кадр билинейной интерполяцией. Плазма по своей
 * природе гладкая, высоких частот в ней нет — значит, считать каждый
 * пиксель впустую. Это и даёт скорость, и даёт мягкость: резкие
 * пиксельные границы исчезают.
 *
 * Второе: поле не сумма синусов по осям, а доменное искажение.
 * Координаты точки сначала смещаются другим шумовым полем, и только
 * потом считается плазма. Без искажения видно «клетку» — правильные
 * волны, пересекающиеся под прямым углом. С искажением волокна
 * закручиваются, как в реальном разряде.
 *
 * Третье: палитра — не весь круг HSV, а узкий переход от глубокого
 * индиго через бирюзу к тёплой лаванде. Пять стопов в таблице
 * подстановки, поэтому цвет всегда согласован.
 *
 * Поверх поля живут ещё два слоя: медленные сгустки энергии
 * (аддитивные пятна, привязанные к узлам поля) и тонкие волокна
 * разряда, прочерчивающие кадр. Они дают то, чего у плоской плазмы
 * нет — глубину и «толщину» среды.
 */
SS.start({
    title: 'Plasma',

    init(s) {
        s.rnd = SS.rng(8642);
        s.noise = SS.makeNoise(4321);

        /* Таблица цветов: 256 значений по узкой палитре.
         * Стопы подобраны так, чтобы соседние оттенки были различимы,
         * но вся гамма оставалась холодной с одним тёплым акцентом. */
        const stops = [
            [0.00, [8, 10, 34]],      // почти чёрный индиго
            [0.22, [26, 34, 96]],     // глубокий синий
            [0.44, [30, 110, 150]],   // бирюза в тени
            [0.62, [70, 200, 205]],   // бирюза в свете
            [0.78, [150, 205, 240]],  // льдистый голубой
            [0.90, [225, 200, 245]],  // тёплая лаванда
            [1.00, [255, 250, 245]]   // ядро разряда
        ];

        s.lut = new Uint8Array(256 * 3);
        for (let i = 0; i < 256; i++) {
            const p = i / 255;
            /* Ищем отрезок палитры, в который попала точка */
            let k = 0;
            while (k < stops.length - 2 && p > stops[k + 1][0]) k++;
            const a = stops[k];
            const b = stops[k + 1];
            const f = (p - a[0]) / (b[0] - a[0] || 1);
            s.lut[i * 3] = Math.round(SS.lerp(a[1][0], b[1][0], f));
            s.lut[i * 3 + 1] = Math.round(SS.lerp(a[1][1], b[1][1], f));
            s.lut[i * 3 + 2] = Math.round(SS.lerp(a[1][2], b[1][2], f));
        }

        /* Сгустки энергии: медленно дрейфуют по полю, светятся ярче
         * самого поля — они «горячие точки» разряда */
        s.knots = [];
        for (let i = 0; i < 9; i++) {
            s.knots.push({
                x: 0.12 + s.rnd() * 0.76,
                y: 0.14 + s.rnd() * 0.72,
                rad: 0.10 + s.rnd() * 0.16,
                ax: 0.03 + s.rnd() * 0.07,
                ay: 0.02 + s.rnd() * 0.05,
                sx: 0.06 + s.rnd() * 0.10,
                sy: 0.05 + s.rnd() * 0.09,
                ph: s.rnd() * SS.TAU,
                hue: 178 + s.rnd() * 60
            });
        }

        /* Пылинки в плазме: мелкие частицы, которые течение несёт по кругу.
         * Они дают масштаб — без них не понятно, насколько крупные волокна. */
        s.motes = [];
        for (let i = 0; i < 150; i++) {
            s.motes.push({
                x: s.rnd(),
                y: s.rnd(),
                r: 0.4 + s.rnd() * 1.6,
                sp: 0.006 + s.rnd() * 0.022,
                a: 0.10 + s.rnd() * 0.35,
                ph: s.rnd() * SS.TAU
            });
        }

        s.bufW = 0;
        s.bufH = 0;
        this.allocBuffer(s);
    },

    /* Буфер плазмы. Размер зависит от экрана: примерно пятая часть по
     * каждой оси даёт гладкое поле и укладывается в доли миллисекунды. */
    allocBuffer(s) {
        const { w, h } = s;
        /* Он не должен пересоздаваться на каждом кадре — только при
         * resize. Делим на 5 и округляем вниз. */
        const bw = Math.max(64, Math.floor(w / 5));
        const bh = Math.max(40, Math.floor(h / 5));
        if (bw === s.bufW && bh === s.bufH) return;
        s.bufW = bw;
        s.bufH = bh;

        s.bufCanvas = document.createElement('canvas');
        s.bufCanvas.width = bw;
        s.bufCanvas.height = bh;
        s.bufCtx = s.bufCanvas.getContext('2d');
        s.imageData = s.bufCtx.createImageData(bw, bh);
        s.pixels = s.imageData.data;
        /* Альфа постоянна — выставим один раз */
        for (let i = 3; i < s.pixels.length; i += 4) s.pixels[i] = 255;
    },

    frame(s) {
        const { ctx, w, h, t } = s;
        this.allocBuffer(s);

        this.computePlasma(s, t);

        /* Растягиваем буфер на весь экран. Сглаживание включено — именно
         * оно превращает сетку в гладкую среду. */
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(s.bufCanvas, 0, 0, w, h);
        ctx.imageSmoothingQuality = 'low';

        /* --- Сгустки энергии поверх поля --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.knots.length; i++) {
            const k = s.knots[i];
            const kx = (k.x + Math.sin(t * k.sx + k.ph) * k.ax) * w;
            const ky = (k.y + Math.cos(t * k.sy + k.ph * 1.7) * k.ay) * h;
            /* Дыхание: сгусток то вспыхивает, то гаснет */
            const breath = 0.55 + 0.45 * Math.sin(t * 0.42 + k.ph);

            SS.glow(ctx, kx, ky, Math.min(w, h) * k.rad * 1.8,
                SS.hsl(k.hue, 70, 66, 0.9), 0.10 * breath);
            SS.glow(ctx, kx, ky, Math.min(w, h) * k.rad * 0.55,
                SS.hsl(k.hue + 12, 85, 82, 0.95), 0.20 * breath);
        }
        ctx.restore();

        /* --- Волокна разряда: длинные светящиеся дуги, которые
         * проходят по полю и гаснут. Это верхний слой атмосферы. --- */
        this.drawFilaments(s, t);

        /* --- Пылинки, несомые течением --- */
        this.drawMotes(s, t, s.dt);

        /* --- Плёнка: очень слабое затемнение по краям, чтобы центр
         * поля держал внимание --- */
        SS.vignette(ctx, w, h, 0.62);
    },

    /* Основной расчёт. Классическая сумма синусов, но координаты перед
     * ней искажаются другим полем — доменное искажение. */
    computePlasma(s, t) {
        const px = s.pixels;
        const lut = s.lut;
        const bw = s.bufW;
        const bh = s.bufH;
        const noise = s.noise;

        /* Масштабы в нормализованных координатах: так картинка не
         * зависит от размера окна */
        const kx = 6.0;
        const ky = 4.0;

        for (let y = 0; y < bh; y++) {
            /* ny ∈ [-1, 1] — удобно для симметричных формул */
            const ny = (y / bh) * 2 - 1;
            let row = y * bw * 4;

            /* Доменное искажение считаем по строке: горизонтальная
             * составляющая зависит только от x, поэтому её можно
             * разложить на медленную часть от y и быструю от x */
            const warpY1 = Math.sin(ny * 1.7 + t * 0.31) * 0.9 +
                Math.sin(ny * 3.3 - t * 0.19 + 1.3) * 0.45;

            for (let x = 0; x < bw; x++) {
                const nx = (x / bw) * 2 - 1;

                /* Два поля искажения: одно закручивает по горизонтали,
                 * другое по вертикали. Вместе они дают не «клетку», а
                 * тянущиеся волокна. */
                const wx = nx * kx + Math.sin(ny * 2.1 + t * 0.24) * 1.6 +
                    Math.sin(nx * 1.3 - t * 0.15) * 0.8;
                const wy = ny * ky + warpY1 * 1.4 +
                    Math.cos(nx * 1.9 + t * 0.21) * 1.3;

                /* Сама плазма: суперпозиция волн с несоизмеримыми
                 * периодами. Несоизмеримость важна — при кратных
                 * периодах рисунок повторяется и виден как решётка. */
                let v = Math.sin(wx) * 0.55 +
                    Math.sin(wy * 1.21 + t * 0.27) * 0.50 +
                    Math.sin((wx + wy) * 0.73 - t * 0.35) * 0.42 +
                    Math.cos(Math.sqrt(wx * wx + wy * wy) * 1.35 + t * 0.44) * 0.38;

                /* Медленная крупная волна: задаёт общий «бассейн», в
                 * котором плавают мелкие детали */
                v += Math.sin(nx * 2.2 + ny * 1.4 + t * 0.12) * 0.30;

                /* Нормируем в 0..1. Сумма максимум ≈ 2.15 */
                let f = (v / 2.15 + 1) * 0.5;
                if (f < 0) f = 0;
                else if (f > 1) f = 1;

                /* Контраст: без него плазма бледная и мутная. Кривая
                 * чуть вытягивает середину и поджимает края. */
                f = f * f * (3 - 2 * f);

                const ci = (f * 255) | 0;
                const c3 = ci * 3;
                px[row] = lut[c3];
                px[row + 1] = lut[c3 + 1];
                px[row + 2] = lut[c3 + 2];
                row += 4;
            }
        }

        s.bufCtx.putImageData(s.imageData, 0, 0);
    },

    /* Волокна разряда. Разряд в газе — не линия: это объём светящегося
     * газа вдоль канала. Поэтому рисуем не штрих, а цепочку мягких
     * пятен вдоль кривой. Штрих любой толщины даёт «проволоку»,
     * пятна — свечение. */
    drawFilaments(s, t) {
        const { ctx, w, h } = s;
        const noise = s.noise;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        const COUNT = 4;
        for (let f = 0; f < COUNT; f++) {
            /* Каждый разряд живёт свой цикл: вспыхнул, прошёл, погас */
            const life = (t * 0.05 + f * 0.26) % 1;
            const bright = Math.sin(life * Math.PI);
            if (bright < 0.08) continue;

            const yBase = h * (0.20 + f * 0.20);
            const amp = h * (0.05 + (f % 3) * 0.04);

            /* Канал входит в кадр и уходит из него: концы за краем */
            const p0 = 0.05 + ((f * 0.29) % 0.22);
            const p1 = p0 + 0.60 + (f % 3) * 0.10;

            const STEPS = 26;
            for (let i = 0; i <= STEPS; i++) {
                const q = i / STEPS;
                const p = p0 + (p1 - p0) * q;
                const x = w * p;

                /* Фрактальное смещение: три октавы шума дают излом на
                 * разных масштабах — канал дрожит, а не качается */
                const drift = (noise(p * 3.1 + f * 7.7, t * 0.22) - 0.5) * amp * 1.7 +
                    (noise(p * 9.4 + f * 3.3, t * 0.4) - 0.5) * amp * 0.7 +
                    Math.sin(p * 7.3 + t * 0.9 + f * 2.1) * amp * 0.30;
                /* Огибающая: концы прижаты к средней линии */
                const env = Math.sin(q * Math.PI);
                const y = yBase + drift * env;

                /* Яркость вдоль канала: вспышка в середине пути */
                const fade = Math.sin(q * Math.PI);
                const a = 0.055 * bright * fade;
                if (a < 0.004) continue;

                /* Пятно крупнее шага (шаг ≈ 0.6·радиуса) — цепочка
                 * сливается в сплошной канал с мягкими краями */
                const rad = Math.min(w, h) * (0.030 + (f % 2) * 0.012);
                const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
                g.addColorStop(0, SS.hsl(186 + f * 16, 60, 80, a * 1.6));
                g.addColorStop(0.45, SS.hsl(190 + f * 14, 55, 66, a * 0.7));
                g.addColorStop(1, SS.hsl(196 + f * 10, 50, 56, 0));
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(x, y, rad, 0, SS.TAU);
                ctx.fill();
            }
        }
        ctx.restore();
    },

    drawMotes(s, t, dt) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.motes.length; i++) {
            const m = s.motes[i];
            /* Частицы текут по кругу вокруг центра кадра: плазма
             * вращается, и пыль вращается вместе с ней */
            m.ph += m.sp * dt;
            const cxp = w * 0.5;
            const cyp = h * 0.5;
            const dx = m.x - 0.5;
            const dy = m.y - 0.5;
            const ang = Math.atan2(dy, dx) + m.sp * dt * 2.2;
            const rad = Math.hypot(dx, dy) * (1 + Math.sin(t * 0.3 + m.ph) * 0.02);
            const x = cxp + Math.cos(ang) * rad * w;
            const y = cyp + Math.sin(ang) * rad * h;

            const a = m.a * (0.5 + 0.5 * Math.sin(t * 1.3 + m.ph));
            if (a < 0.03) continue;
            ctx.fillStyle = 'rgba(214,240,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x, y, m.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
