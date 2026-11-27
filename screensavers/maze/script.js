/* Maze — лабиринт, который проходят на глазах у зрителя.
 *
 * Лабиринт строится алгоритмом «рекурсивный откат»: из стартовой клетки
 * пробиваемся в случайного непосещённого соседа, снося стену между
 * ними, и идём дальше. Уперлись в тупик — откатываемся по стеку к первой
 * клетке, где ещё есть куда идти. Так рождается «идеальный» лабиринт:
 * между любыми двумя точками ровно один путь, никаких петель.
 *
 * Сцена живёт тремя фазами, и это главное в ней:
 *   1. Рост. Стены прорастают от старта, как корни: видно, где
 *      строитель сейчас — там светится искра.
 *   2. Поиск. По готовому лабиринту ходит решатель. Он идёт вслепую
 *      и откатывается из тупиков, а не «знает» путь заранее.
 *   3. Показ. Найденный путь обводится нитью, затем лабиринт
 *      растворяется и всё начинается заново.
 *
 * Слои: градиентная тьма → тени стен → тело стен → светлая кромка →
 * след решателя → путь → искры → виньетка.
 */
SS.start({
    title: 'Maze',

    init(s) {
        s.random = SS.rng(20250426);
        this.generate(s);
    },

    /* Направления: N, E, S, W. dx/dy для перехода. */
    DIRS: [[0, -1], [1, 0], [0, 1], [-1, 0]],
    OPP: [2, 3, 0, 1],

    /** Полная генерация поля. Вызывается при старте, resize и сбросе. */
    generate(s) {
        const { w, h } = s;

        /* Поле не должно прилипать к краям экрана: вплотную лабиринт
         * читается как текстура-заливка, а с полями — как предмет,
         * лежащий на столе. Поэтому считаем площадь с отступом. */
        const padX = w * 0.055;
        const padY = h * 0.070;
        s.cell = Math.max(18, Math.min(44, Math.round(Math.min(w * 0.89, h * 0.86) / 20)));
        s.cols = Math.max(6, Math.floor((w - padX * 2) / s.cell));
        s.rows = Math.max(6, Math.floor((h - padY * 2) / s.cell));
        s.ox = (w - s.cols * s.cell) * 0.5;
        s.oy = (h - s.rows * s.cell) * 0.5;
        s._w = w;
        s._h = h;

        const n = s.cols * s.rows;

        /* walls: битовая маска N/E/S/W. 1 — стена на месте. */
        s.walls = new Uint8Array(n).fill(15);
        s.visited = new Uint8Array(n);
        s.orderCount = 0;

        /* Стек рекурсивного отката — массив индексов */
        s.stack = [0];
        s.visited[0] = 1;
        s.orderCount = 1;

        s.phase = 'grow';
        s.phaseTime = 0;
        s.done = 0;

        /* Решатель */
        s.solver = null;
        s.trail = new Uint8Array(n);
        /* Яркость следа: гаснет во времени, поэтому за решателем
         * остаётся тающий след, а не залитые коричневым коридоры.
         * Без затухания к середине поиска половина поля становится
         * грязно-бурой и стены теряются. */
        s.trailGlow = new Float32Array(n);
        s.path = [];

        /* Искры: пыль, поднятая строителем. Без них картинка
         * слишком стерильна — это же не чертёж, а живой процесс. */
        s.sparks = [];
    },

    /** Один шаг генерации: снимаем стену и переходим в новую клетку. */
    growStep(s) {
        const { cols, rows, walls, visited, stack } = s;

        if (!stack.length) {
            s.phase = 'solve';
            s.phaseTime = 0;
            s.solver = { stack: [0], goal: cols * rows - 1, cur: 0 };
            s.trail[0] = 1;
            return;
        }

        const cur = stack[stack.length - 1];
        const cx = cur % cols;
        const cy = (cur / cols) | 0;

        /* Собираем непосещённых соседей */
        const cd = [];
        const ci = [];
        for (let d = 0; d < 4; d++) {
            const nx = cx + this.DIRS[d][0];
            const ny = cy + this.DIRS[d][1];
            if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
            const ni = ny * cols + nx;
            if (visited[ni]) continue;
            cd.push(d);
            ci.push(ni);
        }

        if (!cd.length) {
            /* Тупик: откат по стеку, пока не найдём развилку */
            stack.pop();
            return;
        }

        const k = (s.random() * cd.length) | 0;
        const d = cd[k];
        const ni = ci[k];

        /* Сносим стену с обеих сторон: лабиринт симметричен */
        walls[cur] &= ~(1 << d);
        walls[ni] &= ~(1 << this.OPP[d]);

        visited[ni] = 1;
        s.orderCount++;
        stack.push(ni);

        /* Искра в месте, где только что пробили стену */
        const px = s.ox + (cx + 0.5 + this.DIRS[d][0] * 0.5) * s.cell;
        const py = s.oy + (cy + 0.5 + this.DIRS[d][1] * 0.5) * s.cell;
        s.sparks.push({
            x: px, y: py, life: 1,
            vx: (s.random() - 0.5) * 40,
            vy: -10 - s.random() * 30
        });
    },

    /**
     * Решатель: поиск в глубину от входа к выходу. Он идёт вслепую,
     * поэтому в тупиках откатывается — и зритель видит, как путь
     * отступает. Это честнее, чем сразу нарисовать готовый маршрут.
     */
    solveStep(s) {
        const sv = s.solver;
        if (!sv) return;

        const { cols, walls } = s;

        if (sv.cur === sv.goal) {
            /* Дошли: копия стека и есть маршрут */
            s.path = sv.stack.slice();
            s.phase = 'show';
            s.phaseTime = 0;
            return;
        }

        const cur = sv.cur;
        const cx = cur % cols;
        const cy = (cur / cols) | 0;

        /* Кандидаты — соседи без стены и ещё не пройденные */
        const cand = [];
        for (let d = 0; d < 4; d++) {
            if (walls[cur] & (1 << d)) continue;
            const nx = cx + this.DIRS[d][0];
            const ny = cy + this.DIRS[d][1];
            if (nx < 0 || nx >= cols || ny < 0 || ny >= s.rows) continue;
            const ni = ny * cols + nx;
            if (s.trail[ni]) continue;
            cand.push(ni);
        }

        if (cand.length) {
            const ni = cand[(s.random() * cand.length) | 0];
            sv.stack.push(ni);
            sv.cur = ni;
            s.trail[ni] = 1;
            s.trailGlow[ni] = 1;
        } else {
            /* Тупик: шаг назад. Откат тоже помечаем — видно, что
             * решатель здесь уже был */
            sv.stack.pop();
            if (sv.stack.length) {
                sv.cur = sv.stack[sv.stack.length - 1];
                s.trailGlow[sv.cur] = 0.7;
            }
        }
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;

        /* При resize пересобираем поле: лабиринт должен совпадать с окном */
        if (w !== s._w || h !== s._h) this.generate(s);

        /* --- Фон: глубокая ночь с холодным свечением из центра --- */
        const bg = ctx.createRadialGradient(
            w * 0.5, h * 0.45, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.80
        );
        bg.addColorStop(0, '#101a2e');
        bg.addColorStop(0.45, '#080d18');
        bg.addColorStop(1, '#020308');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        /* Два цветных сгустка: лабиринт освещён неравномерно, один
         * бок уходит в тёплый фиолетовый, другой — в холодный синий.
         * Это даёт объём плоской сетке. */
        SS.glow(ctx, w * 0.22, h * 0.80, Math.max(w, h) * 0.50,
            'rgba(120,80,190,0.9)', 0.10);
        SS.glow(ctx, w * 0.80, h * 0.20, Math.max(w, h) * 0.45,
            'rgba(60,140,190,0.9)', 0.09);

        /* Фонарь: свет идёт за тем, кто работает. Стены рядом с ним
         * светлее — лабиринт перестаёт быть равномерной сеткой и
         * превращается в освещённый лабиринт в темноте. */
        const worker = s.phase === 'solve' && s.solver ? s.solver.cur
            : (s.phase === 'grow' && s.stack.length ? s.stack[s.stack.length - 1] : -1);
        if (worker >= 0) {
            const lx = s.ox + (worker % s.cols + 0.5) * s.cell;
            const ly = s.oy + (((worker / s.cols) | 0) + 0.5) * s.cell;
            const warm = s.phase === 'grow' ? 'rgba(110,200,255,0.95)' : 'rgba(255,170,95,0.95)';
            SS.glow(ctx, lx, ly, s.cell * 7.5, warm, 0.16);
            SS.glow(ctx, lx, ly, s.cell * 3.0, warm, 0.14);
        }

        /* --- Машина времени сцены --- */
        s.phaseTime += dt;
        const total = s.cols * s.rows;

        if (s.phase === 'grow') {
            /* Рост идёт рывками, но быстро: лабиринт должен собраться
             * за несколько секунд, а не за минуту. Число шагов в
             * секунду привязано к площади поля, чтобы на большом
             * экране сцена не тянулась вдвое дольше. */
            const perSecond = Math.max(60, total * 1.6);
            s.done += perSecond * dt;
            let guard = 0;
            while (s.done >= 1 && guard < 200) {
                this.growStep(s);
                s.done -= 1;
                guard++;
                if (s.phase !== 'grow') break;
            }
        } else if (s.phase === 'solve') {
            /* Скорость решателя. total*0.5 — это весь лабиринт за две
             * секунды: след заливал поле целиком. 0.13 — примерно
             * двенадцать секунд на проход, и движение читается. */
            const perSecond = Math.max(14, total * 0.13);
            s.done += perSecond * dt;
            let guard = 0;
            while (s.done >= 1 && guard < 60) {
                this.solveStep(s);
                s.done -= 1;
                guard++;
                if (s.phase !== 'solve') break;
            }
        } else if (s.phase === 'show') {
            if (s.phaseTime > 5.2) {
                /* Сброс: лабиринт уходит, начинается новый */
                this.generate(s);
            }
        }

        this.drawMaze(s, t);
        this.drawTrail(s, t, dt);
        this.drawPath(s, t);
        this.drawSparks(s, dt);

        SS.vignette(ctx, w, h, 0.86);
    },

    /** Стены: тень, тело, светлая кромка — три прохода по одному пути. */
    drawMaze(s, t) {
        const { ctx } = s;
        const cell = s.cell;
        const total = s.cols * s.rows;
        const prog = s.orderCount / total;

        ctx.save();
        ctx.lineCap = 'square';

        /* Подложка под лабиринтом: мягкая тень смещена вниз. Лабиринт
         * лежит на поверхности, а не проступает из чёрноты. */
        const shadowGrad = ctx.createLinearGradient(0, s.oy, 0, s.oy + s.rows * cell);
        shadowGrad.addColorStop(0, 'rgba(8,14,26,0.55)');
        shadowGrad.addColorStop(1, 'rgba(6,10,20,0.70)');
        ctx.fillStyle = shadowGrad;
        ctx.fillRect(s.ox - cell * 0.5, s.oy - cell * 0.5,
            s.cols * cell + cell, s.rows * cell + cell);

        /* Тёплый отсвет снизу: холодные стены на тёплой земле —
         * это и есть контраст, которого не хватало плоской картинке */
        const floor = ctx.createRadialGradient(
            s.ox + s.cols * cell * 0.55, s.oy + s.rows * cell,
            0,
            s.ox + s.cols * cell * 0.55, s.oy + s.rows * cell,
            s.rows * cell * 0.9
        );
        floor.addColorStop(0, 'rgba(150,96,50,0.30)');
        floor.addColorStop(0.5, 'rgba(110,70,40,0.12)');
        floor.addColorStop(1, 'rgba(60,40,30,0)');
        ctx.fillStyle = floor;
        ctx.fillRect(s.ox - cell, s.oy - cell,
            s.cols * cell + cell * 2, s.rows * cell + cell * 2);

        /* Тень стен: широкий тёмный штрих под телом. Даёт ощущение,
         * что стены стоят над полом, а не лежат на нём. */
        ctx.strokeStyle = 'rgba(0,0,0,0.55)';
        ctx.lineWidth = Math.max(2.5, cell * 0.22);
        this.traceWalls(s, ctx);
        ctx.stroke();

        /* Тело стен: холодный синий. Градиент по вертикали —
         * верхние стены светлее, нижние тонут в тени. */
        const wallGrad = ctx.createLinearGradient(0, s.oy, 0, s.oy + s.rows * cell);
        wallGrad.addColorStop(0, SS.hsl(205, 70, 56, 0.98));
        wallGrad.addColorStop(0.45, SS.hsl(214, 64, 40, 0.98));
        wallGrad.addColorStop(1, SS.hsl(226, 58, 26, 0.98));
        ctx.strokeStyle = wallGrad;
        ctx.lineWidth = Math.max(1.4, cell * 0.10);
        this.traceWalls(s, ctx);
        ctx.stroke();

        /* Светлая кромка: стена подсвечена сверху, как грань камня */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = SS.hsl(196, 95, 72, 0.26);
        ctx.lineWidth = Math.max(0.8, cell * 0.032);
        this.traceWalls(s, ctx);
        ctx.stroke();
        ctx.restore();

        ctx.restore();

        /* --- Строитель: яркий холодный маяк --- */
        if (s.phase === 'grow' && s.stack.length) {
            const cur = s.stack[s.stack.length - 1];
            const cx = s.ox + (cur % s.cols + 0.5) * cell;
            const cy = s.oy + (((cur / s.cols) | 0) + 0.5) * cell;
            const pulse = 0.6 + 0.4 * Math.sin(t * 6);
            SS.glow(ctx, cx, cy, cell * 3.4, 'rgba(120,215,255,0.95)', 0.26 * pulse);
            SS.glow(ctx, cx, cy, cell * 1.1, 'rgba(225,250,255,0.95)', 0.50 * pulse);
        }

        /* --- Решатель: тёплый огонёк, другой по цвету --- */
        if (s.phase === 'solve' && s.solver) {
            const cur = s.solver.cur;
            const cx = s.ox + (cur % s.cols + 0.5) * cell;
            const cy = s.oy + (((cur / s.cols) | 0) + 0.5) * cell;
            const pulse = 0.6 + 0.4 * Math.sin(t * 5);
            SS.glow(ctx, cx, cy, cell * 2.8, 'rgba(255,170,90,0.95)', 0.32 * pulse);
            SS.glow(ctx, cx, cy, cell * 0.9, 'rgba(255,242,215,0.95)', 0.58 * pulse);
        }

        this.drawGates(s, t, prog);
        /* Пылинки в луче фонаря: крошечные светящиеся точки, которые
         * делают воздух видимым. Без них лабиринт — просто чертёж. */
        const worker = s.phase === 'solve' && s.solver ? s.solver.cur
            : (s.phase === 'grow' && s.stack.length ? s.stack[s.stack.length - 1] : -1);
        if (worker >= 0) {
            const lx = s.ox + (worker % s.cols + 0.5) * cell;
            const ly = s.oy + (((worker / s.cols) | 0) + 0.5) * cell;
            this.drawDust(s, t, lx, ly);
        }
    },

    /** Пыль в конусе света над лабиринтом. */
    drawDust(s, t, lx, ly) {
        const { ctx } = s;
        if (!s.dust) {
            const r = s.random;
            s.dust = [];
            for (let i = 0; i < 80; i++) {
                s.dust.push({
                    a: r() * SS.TAU,
                    d: 0.2 + r() * 1.0,
                    z: 0.3 + r() * 0.7,
                    spin: (r() - 0.5) * 0.5,
                    bob: r() * SS.TAU
                });
            }
        }

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const rr = s.cell * 9;
        for (let i = 0; i < s.dust.length; i++) {
            const p = s.dust[i];
            const ang = p.a + t * p.spin * 0.4;
            const dist = p.d * rr * (0.55 + 0.45 * Math.sin(t * 0.6 + p.bob));
            const x = lx + Math.cos(ang) * dist;
            const y = ly + Math.sin(ang) * dist * 0.62
                + Math.sin(t * 0.9 + p.bob) * s.cell * 0.4;
            /* Чем дальше от фонаря, тем бледнее пылинка */
            const falloff = 1 - dist / rr;
            if (falloff <= 0.03) continue;
            const a = 0.28 * falloff * falloff * (0.6 + 0.4 * Math.sin(t * 2.1 + p.bob));

            ctx.fillStyle = 'rgba(210,235,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(x, y, p.z * 1.5, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /**
     * Обводка стен одним путём. Верх и лево каждой клетки рисуем всегда,
     * низ и право — только на границе поля: так каждая стена попадает
     * в путь ровно один раз, и полупрозрачные слои не складываются.
     */
    traceWalls(s, ctx) {
        const { cols, rows, walls } = s;
        const cell = s.cell;

        ctx.beginPath();
        for (let y = 0; y < rows; y++) {
            for (let x = 0; x < cols; x++) {
                const m = walls[y * cols + x];
                const px = s.ox + x * cell;
                const py = s.oy + y * cell;

                if (m & 1) {
                    ctx.moveTo(px, py);
                    ctx.lineTo(px + cell, py);
                }
                if (m & 8) {
                    ctx.moveTo(px, py);
                    ctx.lineTo(px, py + cell);
                }
                if (y === rows - 1 && (m & 4)) {
                    ctx.moveTo(px, py + cell);
                    ctx.lineTo(px + cell, py + cell);
                }
                if (x === cols - 1 && (m & 2)) {
                    ctx.moveTo(px + cell, py);
                    ctx.lineTo(px + cell, py + cell);
                }
            }
        }
    },

    /** Вход и выход: ромб на старте, круг на финише, оба пульсируют. */
    drawGates(s, t, prog) {
        const { ctx } = s;
        const cell = s.cell;
        const pulse = 0.7 + 0.3 * Math.sin(t * 2.2);

        /* Вход — левый верхний угол */
        const ex = s.ox + cell * 0.5;
        const ey = s.oy + cell * 0.5;
        ctx.save();
        ctx.strokeStyle = SS.hsl(42, 92, 62, 0.80 * pulse);
        ctx.lineWidth = Math.max(1.4, cell * 0.065);
        ctx.beginPath();
        ctx.moveTo(ex, ey - cell * 0.26);
        ctx.lineTo(ex + cell * 0.26, ey);
        ctx.lineTo(ex, ey + cell * 0.26);
        ctx.lineTo(ex - cell * 0.26, ey);
        ctx.closePath();
        ctx.stroke();
        ctx.restore();

        /* Выход — правый нижний угол. Показываем только когда
         * лабиринт достроен, иначе это спойлер */
        if (prog > 0.90) {
            const gx = s.ox + (s.cols - 0.5) * cell;
            const gy = s.oy + (s.rows - 0.5) * cell;
            SS.glow(ctx, gx, gy, cell * 2.2, 'rgba(255,220,140,0.95)', 0.26 * pulse);
            ctx.strokeStyle = SS.hsl(48, 95, 66, 0.85 * pulse);
            ctx.lineWidth = Math.max(1.4, cell * 0.065);
            ctx.beginPath();
            ctx.arc(gx, gy, cell * 0.28, 0, SS.TAU);
            ctx.stroke();
        }
    },

    /** След решателя: клетки, где он уже был. Яркость гаснет. */
    drawTrail(s, t, dt) {
        if (s.phase !== 'solve' && s.phase !== 'show') return;
        const { ctx } = s;
        const cell = s.cell;

        /* Затухание: след живёт около полутора секунд. Умножаем на
         * dt-независимый коэффициент, чтобы скорость не зависела от fps */
        const fade = Math.pow(0.10, dt);
        for (let i = 0; i < s.trailGlow.length; i++) {
            if (s.trailGlow[i] > 0.004) s.trailGlow[i] *= fade;
            else if (s.trailGlow[i] !== 0) s.trailGlow[i] = 0;
        }

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Три уровня яркости вместо одного: альфа заливки должна
         * зависеть от свежести следа, иначе погасшие клетки рисуются
         * с той же силой, что и только что пройденные. */
        const levels = [0.055, 0.13, 0.26];
        for (let lv = 0; lv < levels.length; lv++) {
            const lo = lv === 0 ? 0.02 : (lv === 1 ? 0.25 : 0.6);
            const hi = lv === 0 ? 0.25 : (lv === 1 ? 0.6 : 1.01);

            ctx.beginPath();
            let any = false;
            for (let y = 0; y < s.rows; y++) {
                for (let x = 0; x < s.cols; x++) {
                    const idx = y * s.cols + x;
                    const g = s.trailGlow[idx];
                    if (g < lo || g >= hi) continue;
                    /* Ромб внутри клетки: след не сливается со стенами */
                    const cx = s.ox + (x + 0.5) * cell;
                    const cy = s.oy + (y + 0.5) * cell;
                    const r = cell * 0.16;
                    ctx.moveTo(cx, cy - r);
                    ctx.lineTo(cx + r, cy);
                    ctx.lineTo(cx, cy + r);
                    ctx.lineTo(cx - r, cy);
                    ctx.closePath();
                    any = true;
                }
            }
            if (!any) continue;
            ctx.fillStyle = 'rgba(255,190,120,' + levels[lv] + ')';
            ctx.fill();
        }
        ctx.restore();
    },

    /** Найденный путь: нить по центрам клеток. */
    drawPath(s, t) {
        if (s.phase !== 'show' || s.path.length < 2) return;
        const { ctx } = s;
        const cell = s.cell;

        /* Нить прорисовывается постепенно — так видно направление */
        const drawTime = Math.min(1, s.phaseTime / 2.2);
        const count = Math.max(2, Math.floor(s.path.length * drawTime));

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        /* Широкий ореол, затем ядро — два прохода */
        for (let pass = 0; pass < 2; pass++) {
            ctx.beginPath();
            for (let i = 0; i < count; i++) {
                const idx = s.path[i];
                const cx = s.ox + (idx % s.cols + 0.5) * cell;
                const cy = s.oy + (((idx / s.cols) | 0) + 0.5) * cell;
                if (i === 0) ctx.moveTo(cx, cy);
                else ctx.lineTo(cx, cy);
            }
            if (pass === 0) {
                ctx.strokeStyle = 'rgba(255,150,70,0.16)';
                ctx.lineWidth = cell * 0.44;
            } else {
                ctx.strokeStyle = 'rgba(255,238,205,0.90)';
                ctx.lineWidth = cell * 0.090;
            }
            ctx.stroke();
        }

        /* Голова нити — светлячок, добежавший до финиша */
        if (drawTime >= 1) {
            const idx = s.path[s.path.length - 1];
            const hx = s.ox + (idx % s.cols + 0.5) * cell;
            const hy = s.oy + (((idx / s.cols) | 0) + 0.5) * cell;
            SS.glow(ctx, hx, hy, cell * 2.4, 'rgba(255,214,150,0.95)', 0.28);
        }
        ctx.restore();
    },

    /** Искры от строителя: короткая жизнь, гравитация вниз. */
    drawSparks(s, dt) {
        const { ctx } = s;
        if (!s.sparks.length) return;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = s.sparks.length - 1; i >= 0; i--) {
            const sp = s.sparks[i];
            sp.life -= dt * 1.6;
            if (sp.life <= 0) {
                s.sparks.splice(i, 1);
                continue;
            }
            sp.x += sp.vx * dt;
            sp.y += sp.vy * dt;
            sp.vy += 34 * dt;

            ctx.fillStyle = 'rgba(170,235,255,' + (sp.life * 0.55).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(sp.x, sp.y, 1.4 * sp.life + 0.4, 0, SS.TAU);
            ctx.fill();
        }
        /* Ограничиваем длину списка: за минуту роста искр много */
        if (s.sparks.length > 220) s.sparks.splice(0, s.sparks.length - 220);
        ctx.restore();
    }
});
