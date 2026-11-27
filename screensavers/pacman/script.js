/* Pac-Man — лабиринт, точки, Пакман и призрак-преследователь.
 *
 * Лабиринт генерируется один раз на старте (и при resize): обход в глубину по
 * нечётной сетке, затем ~14 % стен выбивается, чтобы появились петли — иначе
 * аркада выглядит как обычный лабиринт, а не как Pac-Man.
 *
 * Слои (сзади вперёд):
 *   1. ночное поле: градиент, «дыхание» подсветки, цветное зерно
 *   2. стены: offscreen-слой один раз; кладётся дважды — размытый ореол + резкий контур
 *   3. точки и энергетики (крупные, пульсируют)
 *   4. Пакман: круг с вырезанным клином рта, направление — по вектору движения
 *   5. призрак: купол, волнистый низ, глаза с зрачком в сторону погони
 *   6. скан-линии из offscreen-слоя и виньетка
 */
SS.start({
    title: 'Pac-Man',

    init(s) {
        s.seed = (s.seed || 1993) + 7;
        s.random = SS.rng(s.seed);

        // Сетка лабиринта: GW×GH ячеек, разметка — (2GW+1)×(2GH+1) символов
        s.GW = 17;
        s.GH = 9;
        s.mw = s.GW * 2 + 1;
        s.mh = s.GH * 2 + 1;

        const cs = Math.min((s.w * 0.90) / s.mw, (s.h * 0.82) / s.mh);
        s.cs = cs;
        s.ox = (s.w - s.mw * cs) * 0.5;
        s.oy = (s.h - s.mh * cs) * 0.5;

        // Скан-линии — один раз в offscreen
        s.scan = document.createElement('canvas');
        s.scan.width = 8;
        s.scan.height = Math.max(3, Math.round(s.h));
        const sc = s.scan.getContext('2d');
        sc.fillStyle = 'rgba(0,0,0,0.26)';
        for (let y = 0; y < s.scan.height; y += 3) sc.fillRect(0, y, 8, 1);
        s.scanPattern = null;

        // Цветное зерно
        s.grain = document.createElement('canvas');
        s.grain.width = 180;
        s.grain.height = 180;
        const gr = s.grain.getContext('2d');
        const img = gr.createImageData(180, 180);
        for (let i = 0; i < img.data.length; i += 4) {
            const a = s.random();
            const b = s.random();
            const c = s.random();
            img.data[i] = 8 + a * 150;
            img.data[i + 1] = 10 + b * 170;
            img.data[i + 2] = 30 + c * 220;
            img.data[i + 3] = 255;
        }
        gr.putImageData(img, 0, 0);
        s.grainPattern = null;

        this.buildMaze(s);
        this.paintWalls(s);
        this.spawnActors(s);
    },

    /* ---------------- лабиринт ---------------- */

    buildMaze(s) {
        const mw = s.mw;
        const mh = s.mh;
        const grid = new Uint8Array(mw * mh).fill(1);
        const at = (x, y) => y * mw + x;
        const rnd = s.random;

        // Обход в глубину по ячейкам с шагом 2
        const stack = [[1, 1]];
        grid[at(1, 1)] = 0;
        while (stack.length) {
            const [cx, cy] = stack[stack.length - 1];
            const dirs = [[2, 0], [-2, 0], [0, 2], [0, -2]];
            // Перемешиваем направления сидом
            for (let i = dirs.length - 1; i > 0; i--) {
                const j = (rnd() * (i + 1)) | 0;
                const tmp = dirs[i];
                dirs[i] = dirs[j];
                dirs[j] = tmp;
            }

            let moved = false;
            for (let i = 0; i < dirs.length; i++) {
                const nx = cx + dirs[i][0];
                const ny = cy + dirs[i][1];
                if (nx <= 0 || ny <= 0 || nx >= mw - 1 || ny >= mh - 1) continue;
                if (grid[at(nx, ny)] === 0) continue;
                grid[at(cx + dirs[i][0] / 2, cy + dirs[i][1] / 2)] = 0;
                grid[at(nx, ny)] = 0;
                stack.push([nx, ny]);
                moved = true;
                break;
            }
            if (!moved) stack.pop();
        }

        // Петли: выбиваем часть стен между двумя открытыми клетками
        for (let y = 1; y < mh - 1; y++) {
            for (let x = 1; x < mw - 1; x++) {
                if (grid[at(x, y)] === 0) continue;
                const hOpen = grid[at(x - 1, y)] === 0 && grid[at(x + 1, y)] === 0;
                const vOpen = grid[at(x, y - 1)] === 0 && grid[at(x, y + 1)] === 0;
                if ((hOpen || vOpen) && rnd() < 0.14) grid[at(x, y)] = 0;
            }
        }

        s.grid = grid;
        s.open = [];
        for (let y = 1; y < mh - 1; y++) {
            for (let x = 1; x < mw - 1; x++) {
                if (grid[at(x, y)] === 0) s.open.push({ x: x, y: y });
            }
        }
    },

    /** Стены в offscreen-слой: тёмная заливка + светлая кромка по границе с коридором. */
    paintWalls(s) {
        const cs = s.cs;
        const mw = s.mw;
        const mh = s.mh;
        const pad = Math.ceil(cs * 0.5);
        const layer = document.createElement('canvas');
        layer.width = Math.ceil(mw * cs + pad * 2);
        layer.height = Math.ceil(mh * cs + pad * 2);
        const c = layer.getContext('2d');
        c.translate(pad, pad);

        const at = (x, y) => y * mw + x;
        const solid = (x, y) => x < 0 || y < 0 || x >= mw || y >= mh || s.grid[at(x, y)] === 1;

        // Тело стен: блок чуть шире клетки — коридоры сужаются, стены массивнее
        const e = cs * 0.08;
        for (let y = 0; y < mh; y++) {
            for (let x = 0; x < mw; x++) {
                if (!solid(x, y)) continue;
                c.fillStyle = '#070d2b';
                c.fillRect(x * cs - e, y * cs - e, cs + e * 2, cs + e * 2);
            }
        }

        // Кромки: только там, где стена граничит с коридором. Это и есть рисунок стен.
        c.lineCap = 'round';
        c.lineJoin = 'round';
        c.lineWidth = Math.max(1.6, cs * 0.09);

        // Сначала тусклый широкий контур
        c.strokeStyle = 'rgba(46,86,230,0.55)';
        c.beginPath();
        this.traceWallEdges(c, s, solid, cs, mw, mh);
        c.stroke();

        // Затем тонкая яркая линия поверх — неоновый кант
        c.lineWidth = Math.max(0.9, cs * 0.04);
        c.strokeStyle = '#8db6ff';
        c.beginPath();
        this.traceWallEdges(c, s, solid, cs, mw, mh);
        c.stroke();

        s.wallLayer = layer;
        s.wallPad = pad;
    },

    /** Общий путь по граням стен, обращённым к коридору. */
    traceWallEdges(c, s, solid, cs, mw, mh) {
        for (let y = 0; y < mh; y++) {
            for (let x = 0; x < mw; x++) {
                if (!solid(x, y)) continue;
                const x0 = x * cs;
                const y0 = y * cs;
                const x1 = x0 + cs;
                const y1 = y0 + cs;
                // Только внешние грани: сосед — коридор или край поля
                if (!solid(x, y - 1)) { c.moveTo(x0, y0); c.lineTo(x1, y0); }
                if (!solid(x, y + 1)) { c.moveTo(x0, y1); c.lineTo(x1, y1); }
                if (!solid(x - 1, y)) { c.moveTo(x0, y0); c.lineTo(x0, y1); }
                if (!solid(x + 1, y)) { c.moveTo(x1, y0); c.lineTo(x1, y1); }
            }
        }
    },

    /* ---------------- персонажи и точки ---------------- */

    spawnActors(s) {
        const rnd = s.random;

        // Точки: все открытые клетки, кроме стартовой позиции Пакмана
        const start = s.open[(rnd() * s.open.length) | 0];
        s.dots = new Map();
        for (let i = 0; i < s.open.length; i++) {
            const cell = s.open[i];
            if (cell.x === start.x && cell.y === start.y) continue;
            s.dots.set(cell.y * s.mw + cell.x, 1);
        }

        // Четыре энергетика — самые дальние от центра клетки
        const corners = [
            { x: 1, y: 1 },
            { x: s.mw - 2, y: 1 },
            { x: 1, y: s.mh - 2 },
            { x: s.mw - 2, y: s.mh - 2 }
        ];
        for (let i = 0; i < corners.length; i++) {
            const cell = this.nearestOpen(s, corners[i].x, corners[i].y);
            if (cell) s.dots.set(cell.y * s.mw + cell.x, 2);
        }

        s.pac = { cx: start.x, cy: start.y, x: start.x, y: start.y, dir: { x: 1, y: 0 }, prog: 0, mouth: 0 };
        const gstart = this.nearestOpen(s, start.x, start.y + 4) || start;
        s.ghost = { cx: gstart.x, cy: gstart.y, x: gstart.x, y: gstart.y, dir: { x: 0, y: 1 }, prog: 0 };
        s.trail = [];
        s.flash = 0;
    },

    nearestOpen(s, x, y) {
        let best = null;
        let bestD = 1e9;
        for (let i = 0; i < s.open.length; i++) {
            const c = s.open[i];
            const d = (c.x - x) * (c.x - x) + (c.y - y) * (c.y - y);
            if (d < bestD) {
                bestD = d;
                best = c;
            }
        }
        return best;
    },

    isOpen(s, x, y) {
        if (x < 0 || y < 0 || x >= s.mw || y >= s.mh) return false;
        return s.grid[y * s.mw + x] === 0;
    },

    /** Волна расстояний от клетки по коридорам (BFS). */
    bfs(s, sx, sy) {
        const mw = s.mw;
        const dist = new Int16Array(mw * s.mh).fill(-1);
        const queue = new Int32Array(mw * s.mh);
        let head = 0;
        let tail = 0;
        dist[sy * mw + sx] = 0;
        queue[tail++] = sy * mw + sx;

        while (head < tail) {
            const cur = queue[head++];
            const cx = cur % mw;
            const cy = (cur / mw) | 0;
            const d = dist[cur] + 1;
            if (this.isOpen(s, cx + 1, cy) && dist[cur + 1] < 0) { dist[cur + 1] = d; queue[tail++] = cur + 1; }
            if (this.isOpen(s, cx - 1, cy) && dist[cur - 1] < 0) { dist[cur - 1] = d; queue[tail++] = cur - 1; }
            if (this.isOpen(s, cx, cy + 1) && dist[cur + mw] < 0) { dist[cur + mw] = d; queue[tail++] = cur + mw; }
            if (this.isOpen(s, cx, cy - 1) && dist[cur - mw] < 0) { dist[cur - mw] = d; queue[tail++] = cur - mw; }
        }
        return dist;
    },

    /* ---------------- шаг ---------------- */

    frame(s) {
        this.update(s);
        this.draw(s);
    },

    update(s) {
        const dt = s.dt;
        const pacSpeed = 4.2;
        const ghostSpeed = 4.35;

        this.stepPac(s, pacSpeed * dt);
        this.stepGhost(s, ghostSpeed * dt);
        s.flash = Math.max(0, s.flash - dt * 1.6);
    },

    stepPac(s, amount) {
        const p = s.pac;
        p.mouth += amount * 2.4;
        if (p.mouth > 1) p.mouth -= 1;

        p.prog += amount;
        if (p.prog < 1) {
            p.x = p.cx + p.dir.x * p.prog;
            p.y = p.cy + p.dir.y * p.prog;
            return;
        }

        // Дошли до центра следующей клетки
        p.cx += p.dir.x;
        p.cy += p.dir.y;
        p.x = p.cx;
        p.y = p.cy;
        p.prog = 0;

        // Съедаем точку
        const key = p.cy * s.mw + p.cx;
        if (s.dots.has(key)) {
            s.dots.delete(key);
            if (s.dots.size === 0) {
                // Лабиринт очищен — заново раскладываем точки и мигаем
                for (let i = 0; i < s.open.length; i++) {
                    const cell = s.open[i];
                    if (cell.x === p.cx && cell.y === p.cy) continue;
                    s.dots.set(cell.y * s.mw + cell.x, 1);
                }
                s.flash = 1;
            }
        }

        s.trail.push({ x: p.cx, y: p.cy });
        if (s.trail.length > 40) s.trail.shift();

        const next = this.pickPacDir(s);
        if (next) p.dir = next;
    },

    pickPacDir(s) {
        const p = s.pac;
        const dist = this.bfs(s, p.cx, p.cy);

        // Ближайшая точка
        let bestD = 1e9;
        for (const [key, kind] of s.dots) {
            const d = dist[key];
            if (d < 0) continue;
            // Крупные энергетики притягивают сильнее на той же дистанции
            const score = kind === 2 ? d - 6 : d;
            if (score < bestD) bestD = score;
        }
        if (bestD > 1e8) bestD = 0;

        const dirs = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }];
        let best = null;
        let bestScore = 1e9;
        for (let i = 0; i < dirs.length; i++) {
            const d = dirs[i];
            const nx = p.cx + d.x;
            const ny = p.cy + d.y;
            if (!this.isOpen(s, nx, ny)) continue;
            let score = dist[ny * s.mw + nx];
            if (score < 0) continue;
            // Не разворачиваться без нужды — иначе дёргается на месте
            if (d.x === -p.dir.x && d.y === -p.dir.y) score += 8;
            if (score < bestScore) {
                bestScore = score;
                best = d;
            }
        }
        return best;
    },

    stepGhost(s, amount) {
        const g = s.ghost;
        g.prog += amount;
        if (g.prog < 1) {
            g.x = g.cx + g.dir.x * g.prog;
            g.y = g.cy + g.dir.y * g.prog;
            return;
        }
        g.cx += g.dir.x;
        g.cy += g.dir.y;
        g.x = g.cx;
        g.y = g.cy;
        g.prog = 0;

        // Идёт ровно по следам Пакмана — так и выглядит погоня по коридору
        if (s.trail.length > 1) {
            const head = s.trail[0];
            if (head.x === g.cx && head.y === g.cy) s.trail.shift();
        }

        const next = this.pickGhostDir(s);
        if (next) g.dir = next;
    },

    pickGhostDir(s) {
        const g = s.ghost;
        const dirs = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }];

        // Цель — следующая клетка следа, иначе сам Пакман
        let target = s.trail.length ? s.trail[0] : { x: s.pac.cx, y: s.pac.cy };

        // След мог отстать: если целевая клетка не соседняя, берём BFS к ней
        const adjacent = Math.abs(target.x - g.cx) + Math.abs(target.y - g.cy) === 1;
        if (adjacent) {
            return { x: target.x - g.cx, y: target.y - g.cy };
        }

        const dist = this.bfs(s, target.x, target.y);
        let best = null;
        let bestScore = 1e9;
        for (let i = 0; i < dirs.length; i++) {
            const d = dirs[i];
            const nx = g.cx + d.x;
            const ny = g.cy + d.y;
            if (!this.isOpen(s, nx, ny)) continue;
            let score = dist[ny * s.mw + nx];
            if (score < 0) continue;
            if (d.x === -g.dir.x && d.y === -g.dir.y) score += 6;
            if (score < bestScore) {
                bestScore = score;
                best = d;
            }
        }
        return best;
    },

    /* ---------------- рисование ---------------- */

    draw(s) {
        const { ctx, w, h, t } = s;

        /* 1. Фон */
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.hypot(w, h) * 0.68);
        bg.addColorStop(0, '#101a44');
        bg.addColorStop(0.42, '#0a1030');
        bg.addColorStop(0.76, '#060a1e');
        bg.addColorStop(1, '#02030a');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Дыхание подсветки за лабиринтом, период ~15 с
        const breath = 0.5 + 0.5 * Math.sin(t * 0.42);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, w * 0.5, h * 0.5, Math.max(w, h) * 0.52, 'rgba(40,70,190,0.55)', 0.12 + 0.07 * breath);
        if (s.flash > 0) {
            SS.glow(ctx, w * 0.5, h * 0.5, Math.max(w, h) * 0.6, 'rgba(180,220,255,0.6)', 0.34 * s.flash);
        }
        ctx.restore();

        // Зерно
        if (!s.grainPattern) s.grainPattern = ctx.createPattern(s.grain, 'repeat');
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.24;
        ctx.fillStyle = s.grainPattern;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();

        /* 2. Стены: размытый ореол + резкий слой */
        const pad = s.wallPad;
        const dx = s.ox - pad;
        const dy = s.oy - pad;
        const dw = s.wallLayer.width;
        const dh = s.wallLayer.height;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(10 * s.quality) + 'px)';
        ctx.globalAlpha = 0.44;
        ctx.drawImage(s.wallLayer, dx, dy, dw, dh);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.drawImage(s.wallLayer, dx, dy, dw, dh);
        ctx.restore();

        /* 3. Точки */
        this.drawDots(s, t);

        /* 4–5. Персонажи */
        this.drawPac(s, t);
        this.drawGhost(s, t);

        /* 6. Финал */
        if (!s.scanPattern) s.scanPattern = ctx.createPattern(s.scan, 'repeat');
        ctx.globalAlpha = 0.5;
        ctx.fillStyle = s.scanPattern;
        ctx.fillRect(0, 0, w, h);
        ctx.globalAlpha = 1;

        SS.vignette(ctx, w, h, 0.82);
    },

    drawDots(s, t) {
        const { ctx } = s;
        const cs = s.cs;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (const [key, kind] of s.dots) {
            const x = key % s.mw;
            const y = (key / s.mw) | 0;
            const px = s.ox + (x + 0.5) * cs;
            const py = s.oy + (y + 0.5) * cs;

            if (kind === 2) {
                // Энергетик: крупный, пульсирует
                const pulse = 0.62 + 0.38 * Math.sin(t * 4.2 + x + y);
                const r = cs * (0.17 + 0.05 * pulse);
                SS.glow(ctx, px, py, r * 5, 'rgba(255,210,110,0.6)', 0.34 * pulse);
                ctx.fillStyle = 'rgba(255,240,190,' + (0.72 + 0.28 * pulse).toFixed(3) + ')';
                ctx.beginPath();
                ctx.arc(px, py, r, 0, SS.TAU);
                ctx.fill();
            } else {
                const r = Math.max(1.2, cs * 0.075);
                SS.glow(ctx, px, py, r * 4, 'rgba(255,226,150,0.55)', 0.26);
                ctx.fillStyle = 'rgba(255,236,186,0.92)';
                ctx.beginPath();
                ctx.arc(px, py, r, 0, SS.TAU);
                ctx.fill();
            }
        }
        ctx.restore();
    },

    drawPac(s, t) {
        const { ctx } = s;
        const cs = s.cs;
        const p = s.pac;
        const px = s.ox + (p.x + 0.5) * cs;
        const py = s.oy + (p.y + 0.5) * cs;
        const r = cs * 0.46;

        // Рот открывается и закрывается, пока Пакман в движении
        const open = 0.06 + 0.34 * Math.abs(Math.sin(p.mouth * Math.PI));
        const ang = Math.atan2(p.dir.y, p.dir.x);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, px, py, r * 3.4, 'rgba(255,214,40,0.6)', 0.34);
        ctx.restore();

        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(ang);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, r, open, SS.TAU - open);
        ctx.closePath();

        const g = ctx.createRadialGradient(-r * 0.28, -r * 0.3, r * 0.1, 0, 0, r);
        g.addColorStop(0, '#fff8c4');
        g.addColorStop(0.55, '#ffe01e');
        g.addColorStop(1, '#e8a600');
        ctx.fillStyle = g;
        ctx.fill();

        ctx.strokeStyle = 'rgba(255,250,210,0.55)';
        ctx.lineWidth = Math.max(0.8, cs * 0.03);
        ctx.stroke();
        ctx.restore();
    },

    drawGhost(s, t) {
        const { ctx } = s;
        const cs = s.cs;
        const g0 = s.ghost;
        const px = s.ox + (g0.x + 0.5) * cs;
        const py = s.oy + (g0.y + 0.5) * cs;
        const r = cs * 0.44;

        const phase = t * 6;
        const dx = s.pac.x - g0.x;
        const dy = s.pac.y - g0.y;
        const len = Math.hypot(dx, dy) || 1;
        const lookX = (dx / len) * r * 0.16;
        const lookY = (dy / len) * r * 0.16;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, px, py, r * 3.2, 'rgba(255,110,200,0.55)', 0.30);
        ctx.restore();

        ctx.save();
        // Тело: купол сверху и четыре волны снизу
        ctx.beginPath();
        ctx.arc(px, py - r * 0.16, r, Math.PI, 0);
        ctx.lineTo(px + r, py + r * 0.66);

        const humps = 4;
        const hw = (r * 2) / humps;
        for (let i = 0; i < humps; i++) {
            const x1 = px + r - hw * i;
            const x2 = x1 - hw;
            const wob = Math.sin(phase + i * 1.4) * r * 0.13;
            ctx.quadraticCurveTo(x1 - hw * 0.5, py + r * 0.66 + r * 0.34 + wob, x2, py + r * 0.66);
        }
        ctx.closePath();

        const body = ctx.createLinearGradient(px, py - r, px, py + r);
        body.addColorStop(0, '#ff9ade');
        body.addColorStop(0.55, '#ff5fbe');
        body.addColorStop(1, '#c92a86');
        ctx.fillStyle = body;
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,214,240,0.42)';
        ctx.lineWidth = Math.max(0.7, cs * 0.026);
        ctx.stroke();

        // Глаза
        const ex = r * 0.36;
        const ey = -r * 0.20;
        const ew = r * 0.27;
        const eh = r * 0.34;
        for (let side = -1; side <= 1; side += 2) {
            ctx.beginPath();
            ctx.ellipse(px + side * ex, py + ey, ew, eh, 0, 0, SS.TAU);
            ctx.fillStyle = '#f6f8ff';
            ctx.fill();

            ctx.beginPath();
            ctx.arc(px + side * ex + lookX, py + ey + lookY, r * 0.13, 0, SS.TAU);
            ctx.fillStyle = '#1b2a8a';
            ctx.fill();
        }
        ctx.restore();
    }
});
