/* Matrix — цифровой дождь.
 *
 * Каждый столбец — независимый поток символов. Голова потока ярко-белая,
 * хвост гаснет через зелёный. Символы меняются на лету, у части столбцов
 * «глифы» вспыхивают ярче — как в фильме.
 *
 * Слои: глубокий фон с зелёной дымкой → дальний дождь (мелкий, тусклый) →
 * основной дождь → ближний крупный дождь → свечение голов → скан-линии → виньетка.
 */
SS.start({
    title: 'Matrix',

    init(s) {
        s.random = SS.rng(1999);
        s.noise = SS.makeNoise(31337);
        s.chars = 'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲンヴヵヶｦｧｨｩｪｫｬｭｮｯ0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ:・.=*+-<>¦｜╌';
        s.charsArr = [...s.chars];

        // Два пласта дождя: дальний мелкий и основной крупный.
        // Плотность 1 — каждый столбец занят, иначе дождь выглядит обрывками.
        s.layers = [
            { fontSize: 13, speedMul: 0.40, alpha: 0.18, density: 0.28, lenMin: 9, lenMax: 20 },
            { fontSize: 19, speedMul: 1.0, alpha: 0.85, density: 0.34, lenMin: 14, lenMax: 34 }
        ];

        // Слой свечения голов: рисуется отдельно и размывается
        s.bloom = document.createElement('canvas');
        s.bloom.width = Math.max(2, Math.round(s.w / 2));
        s.bloom.height = Math.max(2, Math.round(s.h / 2));
        s.bloomCtx = s.bloom.getContext('2d');

        s.columns = [];
        this.buildColumns(s);

        // Скан-слой: горизонтальные линии ЭЛТ
        s.scan = document.createElement('canvas');
        this.buildScanLayer(s);

        // Событие: иногда «пролетает» яркая волна — усиливает головы
        s.surge = 0;
        s.surgeTimer = 3;
    },

    buildColumns(s) {
        const { ctx } = s;
        s.columns = [];

        for (let l = 0; l < s.layers.length; l++) {
            const layer = s.layers[l];
            const fs = layer.fontSize;
            ctx.font = fs + 'px "Courier New", monospace';
            const cellW = fs * 0.92;
            const cols = Math.floor(s.w / cellW);
            const rows = Math.ceil(s.h / (fs * 1.05));

            const set = [];
            for (let i = 0; i < cols; i++) {
                if (s.random() > layer.density) {
                    set.push(null);
                    continue;
                }
                set.push({
                    // Голова потока в «строках» сетки
                    head: s.random() * rows * 1.6 - rows * 0.3,
                    speed: (4 + s.random() * 14) * layer.speedMul,
                    len: layer.lenMin + Math.floor(s.random() * (layer.lenMax - layer.lenMin)),
                    chars: [],
                    flash: s.random() > 0.72,
                    flashPhase: s.random() * SS.TAU
                });
                // Начальные символы
                const col = set[set.length - 1];
                for (let k = 0; k < col.len; k++) {
                    col.chars.push(s.charsArr[Math.floor(s.random() * s.charsArr.length)]);
                }
            }
            s.columns.push({ layer: layer, cellW: cellW, rowH: fs * 1.05, cols: cols, rows: rows, set: set, fs: fs });
        }
    },

    buildScanLayer(s) {
        const { ctx } = s;
        s.scan.width = s.w;
        s.scan.height = s.h;
        const g = s.scan.getContext('2d');
        g.clearRect(0, 0, s.w, s.h);
        g.fillStyle = 'rgba(0,0,0,0.10)';
        for (let y = 0; y < s.h; y += 3) {
            g.fillRect(0, y, s.w, 1);
        }
        // Слегка вертикальный градиент — трубка ЭЛТ темнее по краям
        const vg = g.createLinearGradient(0, 0, 0, s.h);
        vg.addColorStop(0, 'rgba(0,0,0,0.22)');
        vg.addColorStop(0.5, 'rgba(0,0,0,0)');
        vg.addColorStop(1, 'rgba(0,0,0,0.30)');
        g.fillStyle = vg;
        g.fillRect(0, 0, s.w, s.h);
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;

        /* Фон: почти чёрный с зелёной дымкой по центру */
        ctx.fillStyle = '#000603';
        ctx.fillRect(0, 0, w, h);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const haze = ctx.createRadialGradient(w * 0.5, h * 0.35, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.7);
        haze.addColorStop(0, 'rgba(0,70,28,0.45)');
        haze.addColorStop(0.5, 'rgba(0,34,14,0.22)');
        haze.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = haze;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();

        // Волна усиления
        s.surgeTimer -= dt;
        if (s.surgeTimer <= 0) {
            s.surge = 0.9;
            s.surgeTimer = 5.5 + s.random() * 6;
        }
        s.surge *= Math.exp(-dt * 1.1);

        // Дальние пласты сначала
        if (s.bloomCtx) s.bloomCtx.clearRect(0, 0, s.bloom.width, s.bloom.height);
        for (let l = 0; l < s.columns.length; l++) {
            this.drawLayer(s, s.columns[l], l, t, dt);
        }

        // Свечение голов: растягиваем половинный слой с блюром
        if (s.bloomCtx) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.filter = 'blur(' + Math.round(9 * s.quality) + 'px)';
            ctx.globalAlpha = 0.55;
            ctx.drawImage(s.bloom, 0, 0, w, h);
            ctx.filter = 'blur(' + Math.round(3 * s.quality) + 'px)';
            ctx.globalAlpha = 0.35;
            ctx.drawImage(s.bloom, 0, 0, w, h);
            ctx.filter = 'none';
            ctx.globalAlpha = 1;
            ctx.restore();
        }

        /* Скан-линии и виньетка */
        ctx.drawImage(s.scan, 0, 0);

        // Медленная «тряска» яркости целого кадра
        const flicker = 0.97 + 0.03 * Math.sin(t * 21);
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = 'rgba(255,255,255,' + flicker.toFixed(3) + ')';
        ctx.fillRect(0, 0, w, h);
        ctx.restore();

        // Световая полоса, ползущая сверху вниз
        const bandY = ((t * 0.12) % 1.4 - 0.2) * h;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const band = ctx.createLinearGradient(0, bandY - h * 0.06, 0, bandY + h * 0.06);
        band.addColorStop(0, 'rgba(60,255,120,0)');
        band.addColorStop(0.5, 'rgba(60,255,120,0.045)');
        band.addColorStop(1, 'rgba(60,255,120,0)');
        ctx.fillStyle = band;
        ctx.fillRect(0, bandY - h * 0.06, w, h * 0.12);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.62);
    },

    drawLayer(s, layerData, layerIndex, t, dt) {
        const { ctx, w, h } = s;
        const { layer, cellW, rowH, rows, set, fs } = layerData;

        ctx.save();
        ctx.font = fs + 'px "Courier New", monospace';
        ctx.textBaseline = 'top';

        // Ближний слой — с размытием, для глубины резкости
        if (layer.blur) ctx.filter = 'blur(' + layer.blur * s.quality + 'px)';

        for (let i = 0; i < set.length; i++) {
            const col = set[i];
            if (!col) continue;

            const x = i * cellW;
            col.head += col.speed * dt;

            // Перезапуск потока
            if (col.head - col.len > rows) {
                col.head = -s.random() * rows * 0.4;
                col.speed = (4 + s.random() * 14) * layer.speedMul;
                col.len = layer.lenMin + Math.floor(s.random() * (layer.lenMax - layer.lenMin));
                col.flash = s.random() > 0.72;
                col.flashPhase = s.random() * SS.TAU;
                col.chars.length = 0;
                for (let k = 0; k < col.len; k++) {
                    col.chars.push(s.charsArr[Math.floor(s.random() * s.charsArr.length)]);
                }
            }

            // Смена символа: чем ближе к голове, тем чаще
            const mutate = 0.06 + s.surge * 0.4;
            if (s.random() < mutate) {
                const idx = Math.floor(s.random() * col.chars.length);
                col.chars[idx] = s.charsArr[Math.floor(s.random() * s.charsArr.length)];
            }

            const headRow = Math.floor(col.head);

            for (let k = 0; k < col.len; k++) {
                const row = headRow - k;
                if (row < 0 || row >= rows) continue;

                const ch = col.chars[k % col.chars.length];
                // Яркость: голова яркая, плавное затухание к хвосту
                const depth = k / col.len;
                let alpha = Math.pow(1 - depth, 1.7) * layer.alpha * 1.35;
                if (alpha < 0.02) continue;

                const y = row * rowH;
                let color;

                if (k === 0) {
                    // Голова — яркая, почти белая
                    const headBoost = 0.75 + s.surge * 0.25;
                    const headA = Math.min(1, alpha * 2.6 + 0.25);
                    color = 'rgba(' +
                        Math.round(200 + 55 * headBoost) + ',' +
                        '255,' +
                        Math.round(205 + 50 * headBoost) + ',' +
                        headA.toFixed(3) + ')';
                } else if (k <= 2) {
                    color = 'rgba(170,255,195,' + Math.min(1, alpha * 1.7).toFixed(3) + ')';
                } else if (col.flash && k < col.len * 0.5) {
                    // Вспыхивающий столбец — холоднее
                    const f = 0.5 + 0.5 * Math.sin(t * 6 + col.flashPhase);
                    const green = Math.round(200 + 55 * f);
                    color = 'rgba(' + Math.round(40 + 80 * f) + ',' + green + ',' + Math.round(90 + 60 * f) + ',' + alpha.toFixed(3) + ')';
                } else {
                    // Обычный след: зелёный, ярче у головы
                    const g = Math.round(120 + 130 * Math.pow(1 - depth, 1.2));
                    color = 'rgba(0,' + g + ',80,' + Math.min(1, alpha * 2.6).toFixed(3) + ')';
                }

                // Контрастнее: хвост гасим быстрее
                if (alpha < 0.015) continue;

                ctx.fillStyle = color;
                ctx.fillText(ch, x, y);
            }

            // Свечение головы: пишем в половинный bloom-слой
            if (headRow >= 0 && headRow < rows && s.bloomCtx) {
                const bx = (x + fs * 0.4) * 0.5;
                const by = (headRow * rowH + fs * 0.5) * 0.5;
                const br = fs * 2.2 * 0.5;
                const bg = s.bloomCtx.createRadialGradient(bx, by, 0, bx, by, br);
                const bgAlpha = (0.30 + s.surge * 0.25) * layer.alpha;
                bg.addColorStop(0, 'rgba(120,255,150,' + bgAlpha.toFixed(3) + ')');
                bg.addColorStop(1, 'rgba(0,180,60,0)');
                s.bloomCtx.fillStyle = bg;
                s.bloomCtx.beginPath();
                s.bloomCtx.arc(bx, by, br, 0, SS.TAU);
                s.bloomCtx.fill();
            }
        }

        ctx.restore();
    }
});
