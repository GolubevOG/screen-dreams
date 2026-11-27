/* Geometric — изометрический мир неоновых фигур.
 *
 * Плоскость наклонена «изометрией»: узлы решётки проецируются на экран,
 * соединены тонкими линиями по осям X и Y. В каждом узле стоит фигура
 * (ромб, треугольник, шестиугольник), которая пульсирует, крутится вокруг
 * своей оси и переливается цветом. Вся решётка медленно вращается и дышит
 * масштабом; внизу кадра фигуры крупнее и контрастнее — это глубина.
 * Раз в ~10 с из центра расходится ударная волна с осколками.
 *
 * Слои: градиент глубины → пыль → решётка линий → фигуры → осколки →
 * bloom-слой свечения → виньетка.
 */

/** Базовые оттенки: жёлтый, циан, маджента. */
const HUES_GEOMETRIC = [48, 188, 307];

SS.start({
    title: 'Geometric',

    init(s) {
        s.random = SS.rng(31052025);

        // Слой свечения — половинное разрешение
        s.bloom = document.createElement('canvas');
        s.bloom.width = Math.max(2, Math.round(s.w / 2));
        s.bloom.height = Math.max(2, Math.round(s.h / 2));
        s.bloomCtx = s.bloom.getContext('2d');

        // Решётка: считаем так, чтобы узлы покрывали экран с запасом на поворот
        const TARGET = 900;
        const aspect = s.w / s.h;
        const cols = Math.max(14, Math.round(Math.sqrt(TARGET * aspect)));
        const rows = Math.max(11, Math.ceil(TARGET / cols));
        const cell = Math.max(
            (s.w * 1.55) / (cols * 0.866),
            (s.h * 1.55) / (rows * 0.5),
            24
        );
        s.grid = { cols: cols, rows: rows, cell: cell };

        // Предрасчёт узлов в мировых координатах изометрии
        s.nodes = [];
        s.points = new Float32Array(cols * rows * 2);
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const idx = r * cols + c;
                s.points[idx * 2] = (c - (cols - 1) * 0.5) * cell;
                s.points[idx * 2 + 1] = (r - (rows - 1) * 0.5) * cell;
                const zone = c / cols;
                s.nodes.push({
                    type: Math.floor(s.random() * 3),
                    sizeK: 0.22 + s.random() * 0.12,
                    // Запасной оттенок; фактический цвет считается по экранной X
                    hue: 186 + zone * 140,
                    phase: s.random() * SS.TAU,
                    pulse: 0.4 + s.random() * 0.8,
                    spin: (0.08 + s.random() * 0.4) * (s.random() > 0.5 ? 1 : -1),
                    tilt: s.random() * SS.TAU,
                    empty: s.random() > 0.90
                });
            }
        }

        // Экранные координаты текущего кадра — переиспользуемый буфер
        s.screen = new Float32Array(cols * rows * 3);

        // Пыль — самый дальний слой
        s.dust = [];
        const dustCount = Math.round((s.w * s.h) / 24000);
        for (let i = 0; i < dustCount; i++) {
            s.dust.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.4 + s.random() * 1.2,
                phase: s.random() * SS.TAU,
                speed: 0.15 + s.random() * 0.5
            });
        }

        s.shards = [];
        s.burstIndex = -1;
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        /* ---- Фон: глубина ---- */
        const bg = ctx.createLinearGradient(0, 0, 0, h);
        bg.addColorStop(0, '#05061a');
        bg.addColorStop(0.45, '#080820');
        bg.addColorStop(0.80, '#0c0a24');
        bg.addColorStop(1, '#04030d');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Общий источник света: три цветовые зоны совпадают с зонами фигур
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const aura = ctx.createRadialGradient(w * 0.5, h * 0.54, 0, w * 0.5, h * 0.54, Math.max(w, h) * 0.60);
        aura.addColorStop(0, 'rgba(46,32,92,0.28)');
        aura.addColorStop(0.45, 'rgba(22,18,56,0.13)');
        aura.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = aura;
        ctx.fillRect(0, 0, w, h);

        // Цветной туман по зонам: циан / маджента / жёлтый
        const breathA = 0.55 + 0.45 * Math.sin(t * 0.19);
        const zones = [[0.12, 186], [0.5, 302], [0.88, 48]];
        for (let i = 0; i < 3; i++) {
            const zx = w * zones[i][0];
            const zy = h * (0.40 + 0.18 * Math.sin(t * 0.11 + i * 2.1));
            const zr = Math.max(w, h) * (0.38 + 0.05 * Math.sin(t * 0.14 + i));
            const zg = ctx.createRadialGradient(zx, zy, 0, zx, zy, zr);
            zg.addColorStop(0, SS.hsl(zones[i][1], 90, 44, 0.26 * breathA));
            zg.addColorStop(0.5, SS.hsl(zones[i][1], 90, 34, 0.09 * breathA));
            zg.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = zg;
            ctx.fillRect(0, 0, w, h);
        }
        ctx.restore();

        /* ---- Пыль ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.dust.length; i++) {
            const d = s.dust[i];
            const a = 0.08 + 0.22 * (0.5 + 0.5 * Math.sin(t * d.speed + d.phase));
            ctx.fillStyle = 'rgba(150,190,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(d.x, d.y, d.r, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* ---- Волна взрыва ---- */
        const period = 10.5;
        const bp = (t % period) / period;
        const ringR = bp * 1.5;
        const ringFade = 1 - bp * 0.9;
        const cycleIndex = Math.floor(t / period);
        if (cycleIndex !== s.burstIndex) {
            s.burstIndex = cycleIndex;
            this.spawnShards(s);
        }
        this.updateShards(s);

        /* ---- Проекция решётки ---- */
        const cols = s.grid.cols;
        const rows = s.grid.rows;
        const cell = s.grid.cell;
        const ang = 0.32 + t * 0.040;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const breath = 1 + 0.03 * Math.sin(t * 0.24);
        const ox = w * 0.5;
        const oy = h * 0.5 + h * 0.02;
        const diag = Math.hypot(w, h);
        const pts = s.points;
        const scr = s.screen;

        for (let i = 0; i < cols * rows; i++) {
            const wx = pts[i * 2];
            const wy = pts[i * 2 + 1];
            // Изометрия: сжатие по X, сдвиг по Y
            const ix = (wx - wy) * 0.866;
            const iy = (wx + wy) * 0.5;
            scr[i * 3] = ox + (ix * ca - iy * sa) * breath;
            scr[i * 3 + 1] = oy + (ix * sa + iy * ca) * breath;
            scr[i * 3 + 2] = SS.clamp(scr[i * 3 + 1] / h, 0, 1);
        }

        /* ---- Решётка линий: по строкам и столбцам ---- */
        ctx.save();
        ctx.lineWidth = 1;
        for (let pass = 0; pass < 2; pass++) {
            for (let a = 0; a < (pass === 0 ? rows : cols); a++) {
                const len = pass === 0 ? cols : rows;
                ctx.beginPath();
                for (let b = 0; b < len; b++) {
                    const idx = pass === 0 ? a * cols + b : b * cols + a;
                    const x = scr[idx * 3];
                    const y = scr[idx * 3 + 1];
                    if (b === 0) ctx.moveTo(x, y);
                    else ctx.lineTo(x, y);
                }
                // Линии внизу ярче — плоскость «подсвечена» снизу
                const idxMid = pass === 0 ? a * cols + (cols >> 1) : (rows >> 1) * cols + a;
                const d = scr[idxMid * 3 + 2];
                ctx.strokeStyle = 'rgba(86,120,190,' + (0.05 + d * 0.13).toFixed(3) + ')';
                ctx.stroke();
            }
        }
        ctx.restore();

        /* ---- Фигуры ---- */
        s.bloomCtx.clearRect(0, 0, s.bloom.width, s.bloom.height);
        s.bloomCtx.globalCompositeOperation = 'lighter';

        const cellPx = cell * 0.866 * breath;
        for (let i = 0; i < cols * rows; i++) {
            const n = s.nodes[i];
            if (n.empty) continue;
            const x = scr[i * 3];
            const y = scr[i * 3 + 1];
            const depth = scr[i * 3 + 2];

            // Дальние узлы (верх) мельче и тусклее, ближние — крупнее
            const depthK = 0.30 + depth * 0.95;
            const cull = cellPx * 1.2 + 40;
            if (x < -cull || x > w + cull || y < -cull || y > h + cull) continue;

            const puls = 1 + 0.18 * Math.sin(t * n.pulse + n.phase);
            const dist = Math.hypot(x - ox, y - oy) / diag;
            const wave = Math.exp(-Math.pow((dist - ringR) / 0.05, 2)) * ringFade;

            const r = cell * n.sizeK * depthK * puls * (1 + wave * 0.9);
            if (r < 1.2) continue;
            const rot = n.tilt + t * n.spin;

            const alpha = SS.clamp((0.18 + depth * 0.55) * (1 - dist * 0.22) + wave * 0.6, 0, 1);
            // Оттенок по экранной X: циан слева → маджента в центре → жёлтый справа.
            // Три зоны с плавным переходом, плюс переливание фазой.
            const zone = x / w;
            const hue = (zone < 0.34 ? 186 : zone < 0.68 ? 302 : 46) + Math.sin(t * 0.4 + n.phase) * 14;
            const light = 44 + depth * 16 + wave * 20;

            shapePath(ctx, n.type, x, y, r, rot);
            ctx.strokeStyle = SS.hsl(hue, 100, Math.min(90, light + 24), Math.min(1, alpha));
            ctx.lineWidth = 1.1 + depth * 1.8 + wave * 1.4;
            ctx.stroke();

            // Очень прозрачная заливка грани
            ctx.fillStyle = SS.hsl(hue, 96, light * 0.45, 0.16 * alpha);
            ctx.fill();

            // Яркое ядро в узле — «источник света» фигуры
            if (r > 7) {
                ctx.fillStyle = SS.hsl(hue, 100, 82, 0.55 * alpha);
                ctx.beginPath();
                ctx.arc(x, y, Math.max(0.7, r * 0.10), 0, SS.TAU);
                ctx.fill();
            }

            // Внутренний повёрнутый контур — читается как объём
            if (r > 9) {
                shapePath(ctx, n.type, x, y, r * 0.48, rot * -1.4 + n.phase);
                ctx.strokeStyle = SS.hsl(hue + 14, 96, Math.min(90, light + 30), alpha * 0.40);
                ctx.lineWidth = 0.7 + depth * 0.7;
                ctx.stroke();
            }

            // Точка свечения в bloom-слой: узкий диск, размывается на композите
            if (depth > 0.45 || wave > 0.3) {
                const ba = (0.05 + wave * 0.30) * (0.35 + depth * 0.55);
                s.bloomCtx.fillStyle = SS.hsl(hue, 96, 62, ba);
                s.bloomCtx.beginPath();
                s.bloomCtx.arc(x * 0.5, y * 0.5, r * 0.9, 0, SS.TAU);
                s.bloomCtx.fill();
            }
        }

        s.bloomCtx.globalCompositeOperation = 'source-over';

        /* ---- Осколки взрыва ---- */
        this.drawShards(s, ox, oy);

        /* ---- Bloom ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(11 * s.quality) + 'px)';
        ctx.globalAlpha = 0.40;
        ctx.drawImage(s.bloom, 0, 0, w, h);
        ctx.filter = 'blur(' + Math.round(2 * s.quality) + 'px)';
        ctx.globalAlpha = 0.22;
        ctx.drawImage(s.bloom, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        /* ---- Ударное кольцо ---- */
        if (ringR < 1.5 && ringFade > 0.04) {
            ctx.save();
            ctx.globalCompositeOperation = 'lighter';
            ctx.beginPath();
            ctx.arc(ox, oy, ringR * diag, 0, SS.TAU);
            ctx.strokeStyle = 'rgba(120,215,255,' + (0.09 * ringFade).toFixed(3) + ')';
            ctx.lineWidth = 1 + 4 * ringFade;
            ctx.stroke();
            ctx.restore();
        }

        SS.vignette(ctx, w, h, 0.84);
    },

    /** Осколки: ромбы и треугольники, вылетающие из центра волны. */
    spawnShards(s) {
        s.shards.length = 0;
        for (let i = 0; i < 46; i++) {
            const a = s.random() * SS.TAU;
            const sp = 110 + s.random() * 400;
            s.shards.push({
                x: 0,
                y: 0,
                vx: Math.cos(a) * sp,
                vy: Math.sin(a) * sp * 0.60,
                r: 2.5 + s.random() * 9,
                rot: s.random() * SS.TAU,
                spin: (s.random() - 0.5) * 5,
                hue: HUES_GEOMETRIC[Math.floor(s.random() * HUES_GEOMETRIC.length)],
                life: 1,
                decay: 0.55 + s.random() * 0.6,
                type: Math.floor(s.random() * 3)
            });
        }
    },

    updateShards(s) {
        for (let i = s.shards.length - 1; i >= 0; i--) {
            const p = s.shards[i];
            p.x += p.vx * s.dt;
            p.y += p.vy * s.dt;
            p.vx *= Math.exp(-s.dt * 0.9);
            p.vy *= Math.exp(-s.dt * 0.9);
            p.rot += p.spin * s.dt;
            p.life -= s.dt * p.decay;
            if (p.life <= 0) s.shards.splice(i, 1);
        }
    },

    drawShards(s, ox, oy) {
        const { ctx } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.shards.length; i++) {
            const p = s.shards[i];
            const a = Math.max(0, p.life);
            const x = ox + p.x;
            const y = oy + p.y;
            shapePath(ctx, p.type, x, y, p.r * (0.6 + a * 0.7), p.rot);
            ctx.strokeStyle = SS.hsl(p.hue, 100, 72, a * 0.85);
            ctx.lineWidth = 1.2;
            ctx.stroke();
            ctx.fillStyle = SS.hsl(p.hue, 100, 58, a * 0.16);
            ctx.fill();
            if (a > 0.3) {
                SS.glow(ctx, x, y, p.r * 4.5, SS.hsl(p.hue, 100, 60, 0.7), a * 0.16);
            }
        }
        ctx.restore();
    }
});

/** Контур фигуры по типу: 0 — ромб, 1 — треугольник, 2 — шестиугольник. */
function shapePath(ctx, type, x, y, r, rot) {
    ctx.beginPath();
    if (type === 0) {
        // Ромб (изометрический квадрат)
        const ca = Math.cos(rot);
        const sa = Math.sin(rot);
        const pts = [[0, -1], [0.6, 0], [0, 1], [-0.6, 0]];
        for (let i = 0; i < 4; i++) {
            const px = x + (pts[i][0] * ca - pts[i][1] * sa) * r;
            const py = y + (pts[i][0] * sa + pts[i][1] * ca) * r;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.closePath();
    } else if (type === 1) {
        // Треугольник
        for (let i = 0; i < 3; i++) {
            const a = rot + (i / 3) * SS.TAU - Math.PI * 0.5;
            const px = x + Math.cos(a) * r;
            const py = y + Math.sin(a) * r;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.closePath();
    } else {
        // Шестиугольник
        for (let i = 0; i < 6; i++) {
            const a = rot + (i / 6) * SS.TAU;
            const px = x + Math.cos(a) * r;
            const py = y + Math.sin(a) * r;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.closePath();
    }
}
