/* Jellyfish — медузы в толще воды.
 *
 * Слои (сзади вперёд):
 *   1. вода: вертикальный градиент + далёкая дымка у горизонта
 *   2. столбы света сверху (god rays) — offscreen-слой половинного разрешения
 *   3. дальний план: мелкие размытые медузы, еле читаемые силуэты
 *   4. биолюминесцентный планктон в толще
 *   5. средний план: медузы со щупальцами, полупрозрачные купола
 *   6. ближний план: крупная медуза, щупальца уходят за кадр
 *   7. муть и виньетка
 *
 * Свет: сверху, от поверхности. Купала преломляют его в голубой ореол,
 * ропалии и кончики щупалец светятся розово-сиреневым.
 */
SS.start({
    title: 'Jellyfish',

    init(s) {
        s.noise = SS.makeNoise(3131);
        s.random = SS.rng(9081);

        s.gw = Math.max(2, Math.round(s.w / 2));
        s.gh = Math.max(2, Math.round(s.h / 2));

        // Слой света — столбы и крупные ореолы
        s.lightCv = document.createElement('canvas');
        s.lightCv.width = s.gw;
        s.lightCv.height = s.gh;
        s.lightCtx = s.lightCv.getContext('2d');

        // Сгустки биолюминесценции в толще воды: цветные мягкие пятна
        s.blobs = [];
        for (let i = 0; i < 22; i++) {
            s.blobs.push({
                x: s.random(),
                y: s.random(),
                r: 0.10 + s.random() * 0.30,
                hue: 168 + s.random() * 130,
                phase: s.random() * SS.TAU,
                speed: 0.10 + s.random() * 0.25,
                drift: (s.random() - 0.5) * 0.05
            });
        }

        // Медузы. depth: 0 — дальний план, 1 — ближний.
        s.jellies = [];
        const defs = [
            { x: 0.30, y: 0.36, r: 0.062, depth: 0.30, phase: 0.0, hue: 190 },
            { x: 0.68, y: 0.24, r: 0.040, depth: 0.22, phase: 1.9, hue: 205 },
            { x: 0.86, y: 0.58, r: 0.048, depth: 0.34, phase: 3.4, hue: 300 },
            { x: 0.13, y: 0.68, r: 0.052, depth: 0.38, phase: 5.1, hue: 196 },
            { x: 0.50, y: 0.14, r: 0.028, depth: 0.18, phase: 2.6, hue: 208 },
            { x: 0.24, y: 0.22, r: 0.024, depth: 0.16, phase: 4.4, hue: 172 },
            { x: 0.78, y: 0.34, r: 0.022, depth: 0.14, phase: 0.7, hue: 318 },
            { x: 0.40, y: 0.62, r: 0.030, depth: 0.26, phase: 3.9, hue: 286 },
            { x: 0.60, y: 0.70, r: 0.026, depth: 0.24, phase: 1.2, hue: 200 }
        ];
        for (let i = 0; i < defs.length; i++) {
            const d = defs[i];
            s.jellies.push({
                x0: d.x,
                y0: d.y,
                r0: d.r,
                depth: d.depth,
                phase: d.phase,
                hue: d.hue,
                // Период пульсации: крупные медленнее
                period: 6.5 + (1 - d.depth) * 9 + s.random() * 3,
                drift: 0.06 + s.random() * 0.10,
                tentacles: 6 + Math.floor(s.random() * 5),
                seed: s.random() * 100
            });
        }

        // Отдельная крупная медуза на переднем плане — главный объект
        s.hero = {
            x0: 0.5,
            y0: 0.78,
            r0: 0.185,
            phase: 2.2,
            hue: 192,
            period: 11.5,
            depth: 1,
            tentacles: 11,
            seed: 7.3
        };

        // Планктон
        s.plankton = [];
        const pn = Math.round((s.w * s.h) / 3400);
        for (let i = 0; i < pn; i++) {
            const hv = s.random();
            s.plankton.push({
                x: s.random() * s.w,
                y: s.random() * s.h,
                r: 0.5 + s.random() * 2.2,
                vy: -3 - s.random() * 12,
                vx: (s.random() - 0.5) * 6,
                phase: s.random() * SS.TAU,
                rate: 0.5 + s.random() * 1.8,
                // 0 — бирюза, 1 — сирень, 2 — розовый, 3 — зелёный
                tint: hv < 0.42 ? 0 : hv < 0.72 ? 1 : hv < 0.90 ? 2 : 3
            });
        }

        // Крупные пузырьки
        s.bubbles = [];
        for (let i = 0; i < 46; i++) {
            s.bubbles.push({
                x: s.random() * s.w,
                y: s.random() * (s.h + 120),
                r: 1.2 + s.random() * 4.5,
                vy: -14 - s.random() * 34,
                phase: s.random() * SS.TAU
            });
        }
    },

    frame(s) {
        const { ctx, w, h } = s;

        this.drawWater(s);
        this.drawBlobs(s);
        this.buildLight(s);
        this.blitLight(s);
        this.drawJellies(s, 'far');
        this.drawPlankton(s);
        this.drawJellies(s, 'near');
        this.drawHero(s);
        this.drawBubbles(s);
        this.drawSurface(s);
        SS.vignette(ctx, w, h, 0.9);
    },

    drawWater(s) {
        const { ctx, w, h } = s;
        const g = ctx.createLinearGradient(0, 0, 0, h);
        g.addColorStop(0, '#0d4358');
        g.addColorStop(0.10, '#0b3549');
        g.addColorStop(0.28, '#082741');
        g.addColorStop(0.50, '#071d33');
        g.addColorStop(0.72, '#051324');
        g.addColorStop(0.88, '#040c16');
        g.addColorStop(1, '#02060c');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);

        // Объём воды: холодный синий слева, тёплый бирюзовый справа от света,
        // сиреневая примесь внизу — там биолюминесценция
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const left = ctx.createRadialGradient(w * 0.14, h * 0.32, 0, w * 0.14, h * 0.32, w * 0.62);
        left.addColorStop(0, 'rgba(26,74,164,0.20)');
        left.addColorStop(0.5, 'rgba(18,52,120,0.08)');
        left.addColorStop(1, 'rgba(10,24,60,0)');
        ctx.fillStyle = left;
        ctx.fillRect(0, 0, w, h);

        const right = ctx.createRadialGradient(w * 0.82, h * 0.14, 0, w * 0.82, h * 0.14, w * 0.55);
        right.addColorStop(0, 'rgba(40,158,164,0.16)');
        right.addColorStop(0.5, 'rgba(24,96,110,0.06)');
        right.addColorStop(1, 'rgba(10,40,50,0)');
        ctx.fillStyle = right;
        ctx.fillRect(0, 0, w, h);

        const low = ctx.createRadialGradient(w * 0.46, h * 1.02, 0, w * 0.46, h * 1.02, w * 0.75);
        low.addColorStop(0, 'rgba(80,44,120,0.20)');
        low.addColorStop(0.45, 'rgba(46,26,86,0.09)');
        low.addColorStop(1, 'rgba(16,10,30,0)');
        ctx.fillStyle = low;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
    },

    /** Мягкие цветные сгустки в воде: дают цветовое разнообразие и объём. */
    drawBlobs(s) {
        const { ctx, w, h, t } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.blobs.length; i++) {
            const b = s.blobs[i];
            const pulse = 0.5 + 0.5 * Math.sin(t * b.speed + b.phase);
            const x = (b.x + Math.sin(t * b.speed * 0.5 + b.phase) * b.drift) * w;
            const y = (b.y + Math.cos(t * b.speed * 0.4 + b.phase) * b.drift * 1.5) * h;
            const r = b.r * Math.min(w, h) * (0.85 + pulse * 0.3);
            const a = 0.09 + pulse * 0.13;
            const g = ctx.createRadialGradient(x, y, 0, x, y, r);
            g.addColorStop(0, SS.hsl(b.hue, 86, 66, a));
            g.addColorStop(0.35, SS.hsl(b.hue + 24, 80, 56, a * 0.55));
            g.addColorStop(0.7, SS.hsl(b.hue + 52, 74, 46, a * 0.22));
            g.addColorStop(1, SS.hsl(b.hue + 70, 68, 40, 0));
            ctx.fillStyle = g;
            ctx.fillRect(x - r, y - r, r * 2, r * 2);
        }
        ctx.restore();
    },

    /** Столбы света: набор вертикальных клиньев, дрожащих по фазе. */
    buildLight(s) {
        const { lightCtx, gw, gh, w, h, t } = s;
        const kx = gw / w;
        const ky = gh / h;
        const breathe = 0.60 + 0.40 * (0.5 + 0.5 * Math.sin(t * 0.19));

        lightCtx.clearRect(0, 0, gw, gh);
        lightCtx.globalCompositeOperation = 'lighter';

        // Общее пятно света у поверхности
        const top = lightCtx.createRadialGradient(gw * 0.56, 0, 0, gw * 0.56, 0, gw * 0.85);
        top.addColorStop(0, 'rgba(120,240,235,' + (0.20 * breathe).toFixed(3) + ')');
        top.addColorStop(0.4, 'rgba(60,170,190,' + (0.08 * breathe).toFixed(3) + ')');
        top.addColorStop(1, 'rgba(20,70,90,0)');
        lightCtx.fillStyle = top;
        lightCtx.fillRect(0, 0, gw, gh);

        // Клинья света
        const rays = 15;
        for (let i = 0; i < rays; i++) {
            const u = (i + 0.5) / rays;
            const n = s.noise(u * 4.2, t * 0.09 + i * 1.7);
            const n2 = s.noise(u * 13.1, t * 0.16 + i * 3.3);
            const x = u * gw + (n - 0.5) * gw * 0.05;
            const topX = x + (n2 - 0.5) * gw * 0.03;
            const width = gw * (0.012 + n * 0.045);
            const len = gh * (0.55 + n2 * 0.45);
            const a = 0.05 + Math.pow(n, 1.6) * 0.16;

            const g = lightCtx.createLinearGradient(x, 0, x, len);
            g.addColorStop(0, 'rgba(160,250,245,' + (a * breathe).toFixed(3) + ')');
            g.addColorStop(0.35, 'rgba(110,220,225,' + (a * 0.55 * breathe).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(40,120,150,0)');
            lightCtx.fillStyle = g;
            lightCtx.beginPath();
            lightCtx.moveTo(topX - width * 0.35, 0);
            lightCtx.lineTo(topX + width * 0.35, 0);
            lightCtx.lineTo(x + width * 1.5, len);
            lightCtx.lineTo(x - width * 1.5, len);
            lightCtx.closePath();
            lightCtx.fill();
        }

        lightCtx.globalCompositeOperation = 'source-over';
    },

    blitLight(s) {
        const { ctx, w, h, gw, gh } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.filter = 'blur(' + Math.round(20 * s.quality) + 'px)';
        ctx.globalAlpha = 0.50;
        ctx.drawImage(s.lightCv, 0, 0, gw, gh, 0, 0, w, h);
        ctx.filter = 'blur(' + Math.round(5 * s.quality) + 'px)';
        ctx.globalAlpha = 0.40;
        ctx.drawImage(s.lightCv, 0, 0, gw, gh, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();
    },

    /** Пульсация купола: 0 — сжат, 1 — раскрыт. */
    pulse(j, t) {
        const c = Math.sin((t / j.period) * SS.TAU + j.phase);
        return 0.5 + 0.5 * c;
    },

    /** Рисует медуз выбранного слоя: far — далёкие размытые, near — средний план. */
    drawJellies(s, layer) {
        const { t } = s;
        const far = layer === 'far';
        for (let i = 0; i < s.jellies.length; i++) {
            const j = s.jellies[i];
            if (far ? j.depth >= 0.20 : j.depth < 0.20) continue;

            const p = this.pulse(j, t);
            const r = j.r0 * s.h * (0.88 + p * 0.24);
            const bob = Math.sin(t * 0.23 + j.phase) * s.h * j.drift * 0.10;
            const x = j.x0 * s.w + Math.sin(t * 0.11 + j.phase * 1.4) * s.w * j.drift * 0.4;
            let y = j.y0 * s.h - p * s.h * 0.022 + bob;
            // При сжатии купол выталкивает себя вверх — «толчок» медузы
            y -= Math.pow(1 - p, 3) * s.h * 0.012;

            this.drawJelly(s, x, y, r, j, p, far);
        }
    },

    drawJelly(s, x, y, r, j, p, far) {
        const { ctx, t } = s;
        const alpha = far ? 0.40 : 0.9;
        const blur = far ? 3.5 : 0;
        const hue = j.hue;

        ctx.save();
        if (blur > 0) ctx.filter = 'blur(' + (blur * s.quality).toFixed(1) + 'px)';

        /* --- Щупальца-ленты --- */
        const tentLen = r * (5.0 + j.depth * 3.5);
        const spread = r * (0.55 + p * 0.30);
        for (let k = 0; k < j.tentacles; k++) {
            const u = j.tentacles === 1 ? 0.5 : k / (j.tentacles - 1);
            const bx = x + (u - 0.5) * r * 1.55;
            const sway = Math.sin(t * 0.55 + j.seed + k * 0.9) * r * 0.5;
            const sway2 = Math.sin(t * 0.33 + j.seed * 1.7 + k * 1.4) * r * 0.7;
            const len = tentLen * (0.65 + 0.35 * Math.sin(k * 2.1 + j.seed));

            // Тонкая лента: голубовато-сиреневая у корня, почти невидимая в конце
            const g = ctx.createLinearGradient(bx, y, bx + sway2, y + len);
            g.addColorStop(0, SS.hsl(hue + 30, 82, 88, 0.34 * alpha));
            g.addColorStop(0.22, SS.hsl(hue + 70, 74, 78, 0.22 * alpha));
            g.addColorStop(0.60, SS.hsl(hue + 130, 68, 72, 0.10 * alpha));
            g.addColorStop(1, SS.hsl(hue + 170, 80, 78, 0));

            ctx.strokeStyle = g;
            ctx.lineWidth = Math.max(0.6, r * 0.030);
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(bx, y + r * 0.15);
            ctx.bezierCurveTo(
                bx + sway * 0.4, y + len * 0.35,
                bx + sway2 + (u - 0.5) * spread, y + len * 0.70,
                bx + sway2 * 1.5 + (u - 0.5) * spread * 1.6, y + len
            );
            ctx.stroke();
        }

        /* --- Ротовые лопасти: короткие полупрозрачные ленты по центру --- */
        for (let k = 0; k < 4; k++) {
            const u = k / 3;
            const bx = x + (u - 0.5) * r * 0.7;
            const len = r * (1.7 + k * 0.30);
            const sway = Math.sin(t * 0.7 + j.seed + k) * r * 0.34;
            const g = ctx.createLinearGradient(bx, y, bx + sway, y + len);
            g.addColorStop(0, SS.hsl(hue + 40, 70, 90, 0.30 * alpha));
            g.addColorStop(0.45, SS.hsl(hue + 70, 65, 80, 0.17 * alpha));
            g.addColorStop(1, SS.hsl(hue + 110, 70, 86, 0));
            ctx.strokeStyle = g;
            ctx.lineWidth = r * 0.075;
            ctx.beginPath();
            ctx.moveTo(bx, y + r * 0.10);
            ctx.bezierCurveTo(bx + sway, y + len * 0.4, bx - sway * 0.6, y + len * 0.75, bx + sway * 0.5, y + len);
            ctx.stroke();
        }

        /* --- Купол --- */
        const cw = r * (1.02 + p * 0.10);
        const ch = r * (0.82 - p * 0.16);

        // Тело: мягкая заливка от макушки к нижней кромке
        const body = ctx.createLinearGradient(x, y - ch, x, y + ch * 0.5);
        body.addColorStop(0, SS.hsl(hue + 10, 82, 82, 0.34 * alpha));
        body.addColorStop(0.30, SS.hsl(hue + 25, 78, 68, 0.24 * alpha));
        body.addColorStop(0.70, SS.hsl(hue + 60, 72, 56, 0.14 * alpha));
        body.addColorStop(1, SS.hsl(hue + 90, 70, 52, 0.05 * alpha));
        ctx.fillStyle = body;
        ctx.beginPath();
        ctx.ellipse(x, y, cw, ch, 0, Math.PI, SS.TAU);
        // Нижняя кромка — волной с фестонами
        const lobes = 5;
        for (let k = 0; k <= lobes; k++) {
            const u = k / lobes;
            const px = x + cw - u * cw * 2;
            const dip = Math.sin(u * Math.PI) * ch * 0.30;
            ctx.quadraticCurveTo(px + cw / lobes, y + dip * 0.4, px, y + dip);
        }
        ctx.closePath();
        ctx.fill();

        // Кромка: тонкая линия + мягкое свечение под ней
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = SS.hsl(hue + 5, 92, 90, 0.34 * alpha);
        ctx.lineWidth = Math.max(0.7, r * 0.016);
        ctx.stroke();
        ctx.filter = 'blur(' + Math.round(3 * s.quality) + 'px)';
        ctx.strokeStyle = SS.hsl(hue + 2, 95, 82, 0.30 * alpha);
        ctx.lineWidth = Math.max(1.2, r * 0.055);
        ctx.stroke();
        ctx.filter = 'none';
        ctx.restore();

        // Внутренние радиальные каналы
        ctx.save();
        ctx.clip();
        for (let k = 0; k < 11; k++) {
            const u = (k + 0.5) / 11;
            const gx = x - cw + u * cw * 2;
            const gg = ctx.createLinearGradient(x, y - ch, gx, y);
            gg.addColorStop(0, SS.hsl(hue + 15, 90, 90, 0.16 * alpha));
            gg.addColorStop(1, SS.hsl(hue + 40, 80, 70, 0));
            ctx.strokeStyle = gg;
            ctx.lineWidth = r * 0.032;
            ctx.beginPath();
            ctx.moveTo(x + (u - 0.5) * r * 0.30, y - ch * 0.88);
            ctx.quadraticCurveTo(x + (u - 0.5) * cw * 1.5, y - ch * 0.35, gx, y + ch * 0.16);
            ctx.stroke();
        }

        // Тёмный ореол у основания — объём под куполом
        const under = ctx.createRadialGradient(x, y + ch * 0.05, 0, x, y + ch * 0.05, cw * 0.9);
        under.addColorStop(0, SS.hsl(hue + 190, 60, 12, 0.30 * alpha));
        under.addColorStop(0.6, SS.hsl(hue + 190, 60, 14, 0.10 * alpha));
        under.addColorStop(1, SS.hsl(hue + 190, 60, 16, 0));
        ctx.fillStyle = under;
        ctx.fillRect(x - cw, y - ch, cw * 2, ch * 1.5);
        ctx.restore();

        // Блик на макушке — свет сверху
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const hl = ctx.createRadialGradient(x - cw * 0.22, y - ch * 0.62, 0, x - cw * 0.22, y - ch * 0.62, cw * 0.85);
        hl.addColorStop(0, 'rgba(200,255,255,' + (0.34 * alpha).toFixed(3) + ')');
        hl.addColorStop(0.4, 'rgba(120,225,240,' + (0.14 * alpha).toFixed(3) + ')');
        hl.addColorStop(1, 'rgba(60,140,180,0)');
        ctx.fillStyle = hl;
        ctx.beginPath();
        ctx.ellipse(x - cw * 0.22, y - ch * 0.50, cw * 0.72, ch * 0.62, 0, 0, SS.TAU);
        ctx.fill();
        ctx.restore();

        ctx.restore();
    },

    drawHero(s) {
        const { ctx, t } = s;
        const j = s.hero;
        const p = this.pulse(j, t);
        const r = j.r0 * s.h * (0.90 + p * 0.20);
        const bob = Math.sin(t * 0.17) * s.h * 0.028;
        const x = s.w * (0.5 + Math.sin(t * 0.067) * 0.045);
        const y = s.h * j.y0 - p * s.h * 0.03 + bob;

        // Свечение-ореол вокруг купола до отрисовки тела
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const breathe = 0.65 + 0.35 * p;
        SS.glow(ctx, x, y - r * 0.15, r * 2.6, 'rgba(70,200,225,0.55)', 0.16 * breathe);
        SS.glow(ctx, x, y - r * 0.30, r * 1.35, 'rgba(150,240,250,0.55)', 0.16 * breathe);
        ctx.restore();

        this.drawJelly(s, x, y, r, j, p, false);

        // Светящиеся точки-ропалии по кромке купола
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let k = 0; k < 8; k++) {
            const u = k / 7;
            const ang = Math.PI + u * Math.PI;
            const px = x + Math.cos(ang) * r * 1.02;
            const py = y + Math.sin(ang) * r * 0.84;
            const tw = 0.45 + 0.55 * Math.sin(t * 1.6 + k * 0.9);
            SS.glow(ctx, px, py, r * 0.20, 'rgba(220,180,255,0.8)', 0.30 * tw);
            ctx.fillStyle = 'rgba(255,240,255,' + (0.55 * tw).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(px, py, Math.max(0.9, r * 0.018), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    drawPlankton(s) {
        const { ctx, w, h, t } = s;
        const TINTS = [
            'rgba(120,235,230,',
            'rgba(196,148,255,',
            'rgba(255,168,220,',
            'rgba(150,255,190,'
        ];
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.plankton.length; i++) {
            const p = s.plankton[i];
            p.y += p.vy * s.dt;
            p.x += (p.vx + Math.sin(t * 0.4 + p.phase) * 4) * s.dt;
            if (p.y < -8) { p.y = h + 8; p.x = s.random() * w; }
            if (p.x < -8) p.x = w + 8;
            if (p.x > w + 8) p.x = -8;

            const tw = 0.25 + 0.75 * Math.pow(0.5 + 0.5 * Math.sin(t * p.rate + p.phase), 2);
            const a = tw * 0.62;
            if (a < 0.03) continue;
            const col = TINTS[p.tint];
            ctx.fillStyle = col + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, SS.TAU);
            ctx.fill();
            if (p.r > 1.7) {
                SS.glow(ctx, p.x, p.y, p.r * 5.5, col + '0.55)', a * 0.34);
            }
        }
        ctx.restore();
    },

    drawBubbles(s) {
        const { ctx, w, h, t } = s;
        ctx.save();
        for (let i = 0; i < s.bubbles.length; i++) {
            const b = s.bubbles[i];
            b.y += b.vy * s.dt;
            b.x += Math.sin(t * 1.1 + b.phase) * 8 * s.dt;
            if (b.y < -20) { b.y = h + 20; b.x = s.random() * w; }
            const a = 0.10 + 0.14 * (0.5 + 0.5 * Math.sin(t * 2 + b.phase));
            ctx.strokeStyle = 'rgba(170,235,245,' + a.toFixed(3) + ')';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(b.x, b.y, b.r, 0, SS.TAU);
            ctx.stroke();
            ctx.fillStyle = 'rgba(210,250,255,' + (a * 0.5).toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(b.x - b.r * 0.3, b.y - b.r * 0.3, Math.max(0.4, b.r * 0.32), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    },

    /** Поверхность воды вверху кадра: блики и рябь. */
    drawSurface(s) {
        const { ctx, w, h, t } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 26; i++) {
            const u = i / 25;
            const y = h * (0.01 + u * 0.10);
            const a = (0.10 - u * 0.09) * (0.5 + 0.5 * Math.sin(t * 0.8 + i * 1.3));
            if (a <= 0.004) continue;
            const ww = w * (0.2 + s.noise(i * 2.1, t * 0.2) * 0.7);
            const x = s.noise(i * 3.7, t * 0.15 + 2) * (w - ww);
            ctx.fillStyle = 'rgba(190,255,250,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.ellipse(x + ww * 0.5, y, ww * 0.5, h * 0.006, 0, 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();
    }
});
