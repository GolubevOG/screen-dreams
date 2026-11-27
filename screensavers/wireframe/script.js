/* Wireframe — каркасный ландшафт в духе ретро-CGI.
 *
 * Сцена — регулярная сетка по (u, z) в мировых координатах. Высота в узле
 * складывается из двух гребёнок шума: медленной «горы» и быстрой ряби.
 * Сетка едет на камеру: z уменьшается, узлы пересчитываются в экран через
 * перспективу x = cx + (u * W) / z, y = horizon + (H0 - h * Am) / z.
 *
 * Слои (сзади вперёд):
 *   1. закатное небо: вертикальный градиент от индиго к малиновому у горизонта
 *   2. полосатое солнце: диск с прорезями, нижние полосы толще
 *   3. дальние горы-силуэты (две гряды, без сетки)
 *   4. каркас: продольные линии по z и поперечные по u, маджента/циан
 *   5. земля: заливка ниже сетки с угасанием к горизонту
 *   6. блик горизонта и виньетка
 */
SS.start({
    title: 'Wireframe',

    init(s) {
        s.noise = SS.makeNoise(2077);
        s.random = SS.rng(8080);

        // Геометрия сцены.
        // z — расстояние до камеры. Экранная точка: x = cx + u*W/z,
        // y = horizon + (A - hgt*Am)/z. Так ближние ряды широкие и низкие,
        // дальние сходятся к точке схода у горизонта.
        s.horizon = s.h * 0.56;
        s.cx = s.w * 0.5;
        s.zNear = 0.72;
        s.zFar = 14;
        s.W = 1.15 * s.w * s.zNear;    // полуширина мира на глубине z = 1
        s.A = (s.h - s.horizon) * s.zNear;  // «пол» у нижней кромки на zNear
        s.Am = s.A * 0.86;              // амплитуда гор в тех же единицах

        // Сетка: NU колонок, NZ рядов
        s.NU = 44;
        s.NZ = 26;
        s.speed = 0.55;
        s.zw = 0;

        // Глубина ряда: экспонента, иначе дальние ряды слипаются у горизонта
        s.zs = new Float64Array(s.NZ + 1);
        for (let i = 0; i <= s.NZ; i++) {
            s.zs[i] = s.zNear * Math.pow(s.zFar / s.zNear, i / s.NZ);
        }

        // Высоты по (u, z) — массив, шум не зовём каждый кадр на каждый узел
        s.hmap = new Float32Array((s.NU + 1) * (s.NZ + 1));
        this.rebuildHeights(s);

        // Солнце
        s.sunX = s.w * 0.5;
        s.sunY = s.horizon - s.h * 0.085;
        s.sunR = Math.min(s.w, s.h) * 0.155;

        // Дальние гряды
        const farStep = 3;
        s.far1 = [];
        s.far2 = [];
        for (let x = 0; x <= s.w + farStep; x += farStep) {
            const n1 = s.noise.fbm(x * 0.0011, 4.2, 4, 2.1, 0.55);
            s.far1.push({ x: x, y: s.horizon - Math.pow(n1, 1.5) * s.h * 0.13 });
            const n2 = s.noise.fbm(x * 0.0022, 17.5, 4, 2.2, 0.5);
            s.far2.push({ x: x, y: s.horizon - Math.pow(n2, 1.9) * s.h * 0.075 });
        }

        // Звёзды в верхней половине неба
        s.stars = [];
        for (let i = 0; i < 120; i++) {
            s.stars.push({
                x: s.random() * s.w,
                y: s.random() * s.horizon * 0.78,
                r: 0.4 + s.random() * 1.3,
                a: 0.12 + s.random() * 0.5,
                ph: s.random() * SS.TAU,
                sp: 0.6 + s.random() * 1.8
            });
        }

        // Зерно
        s.grain = document.createElement('canvas');
        s.grain.width = 200;
        s.grain.height = 200;
        const gr = s.grain.getContext('2d');
        const img = gr.createImageData(200, 200);
        for (let i = 0; i < img.data.length; i += 4) {
            const a = s.random();
            const b = s.random();
            const c = s.random();
            img.data[i] = 16 + a * 150;
            img.data[i + 1] = 12 + b * 120;
            img.data[i + 2] = 34 + c * 190;
            img.data[i + 3] = 255;
        }
        gr.putImageData(img, 0, 0);
        s.grainPattern = null;
    },

    /** Пересчёт высот: гребёнка шума по (u, глубина). */
    rebuildHeights(s) {
        const NU = s.NU;
        const NZ = s.NZ;
        const map = s.hmap;
        for (let iz = 0; iz <= NZ; iz++) {
            // Глубина в «мировых метрах»: ближние ряды едут быстро, только по ним видно движение
            const zw = s.zs[iz] + s.zw;
            for (let iu = 0; iu <= NU; iu++) {
                const u = iu / NU - 0.5;
                // Крупные горы + мелкая рябь. Вдоль z гребни режут поперёк полотна
                const ridge = s.noise.fbm(u * 2.1 + 9.1, zw * 0.16, 4, 2.05, 0.52);
                const ripple = s.noise.fbm(u * 6.2 - 3.3, zw * 0.42, 3, 2.2, 0.48);
                const hgt = Math.pow(ridge, 1.6) * 0.80 + ripple * 0.20;
                map[iz * (NU + 1) + iu] = hgt;
            }
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        // Смещение сетки на камеру; раз в несколько секунд пересчитываем профиль
        s.zw += s.speed * s.dt;
        this.rebuildHeights(s);

        /* ---- 1. Небо ---- */
        const sky = ctx.createLinearGradient(0, 0, 0, s.horizon);
        sky.addColorStop(0, '#0a0820');
        sky.addColorStop(0.35, '#1c0f3c');
        sky.addColorStop(0.62, '#48124f');
        sky.addColorStop(0.84, '#8d1a55');
        sky.addColorStop(1, '#c02a52');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, s.horizon);

        // Звёзды
        for (let i = 0; i < s.stars.length; i++) {
            const st = s.stars[i];
            const a = st.a * (0.5 + 0.5 * Math.sin(t * st.sp + st.ph));
            if (a < 0.03) continue;
            ctx.fillStyle = 'rgba(230,220,255,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(st.x, st.y, st.r, 0, SS.TAU);
            ctx.fill();
        }

        /* ---- 2. Солнце ---- */
        this.drawSun(s, t);

        /* ---- 3. Дальние гряды ---- */
        this.fillRidge(s, s.far1, '#2a0f42', 'rgba(255,110,190,0.35)');
        this.fillRidge(s, s.far2, '#1a0930', 'rgba(255,80,170,0.28)');

        /* ---- 5. Земля под сеткой ---- */
        const ground = ctx.createLinearGradient(0, s.horizon, 0, h);
        ground.addColorStop(0, '#241040');
        ground.addColorStop(0.32, '#150828');
        ground.addColorStop(1, '#08040f');
        ctx.fillStyle = ground;
        ctx.fillRect(0, s.horizon, w, h - s.horizon);

        /* ---- 4. Каркас ---- */
        this.drawMesh(s, t);

        /* ---- 6. Дымка у горизонта и свет ---- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const haze = ctx.createLinearGradient(0, s.horizon - h * 0.14, 0, s.horizon + h * 0.05);
        haze.addColorStop(0, 'rgba(190,40,120,0)');
        haze.addColorStop(0.62, 'rgba(230,60,140,0.16)');
        haze.addColorStop(1, 'rgba(255,90,160,0)');
        ctx.fillStyle = haze;
        ctx.fillRect(0, s.horizon - h * 0.14, w, h * 0.19);
        ctx.restore();

        // Горизонтальная черта горизонта
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const line = ctx.createLinearGradient(0, s.horizon, w, s.horizon);
        line.addColorStop(0, 'rgba(255,80,180,0)');
        line.addColorStop(0.25, 'rgba(255,120,200,0.35)');
        line.addColorStop(0.5, 'rgba(200,255,255,0.45)');
        line.addColorStop(0.75, 'rgba(255,120,200,0.35)');
        line.addColorStop(1, 'rgba(255,80,180,0)');
        ctx.fillStyle = line;
        ctx.fillRect(0, s.horizon - 1.5, w, 3);
        ctx.restore();

        // Зерно
        if (!s.grainPattern) s.grainPattern = ctx.createPattern(s.grain, 'repeat');
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.20;
        ctx.fillStyle = s.grainPattern;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();

        SS.vignette(ctx, w, h, 0.8);
    },

    drawSun(s, t) {
        const { ctx } = s;
        const cx = s.sunX;
        const cy = s.sunY;
        const r = s.sunR;

        // Дыхание свечения, период ~13 с
        const breath = 0.5 + 0.5 * Math.sin(t * 0.48);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, cx, cy, r * 3.6, 'rgba(255,90,60,0.55)', 0.24 + 0.10 * breath);
        SS.glow(ctx, cx, cy, r * 1.7, 'rgba(255,170,90,0.55)', 0.26 + 0.10 * breath);
        ctx.restore();

        // Диск: градиент от жёлтого верха к малиновому низу
        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, SS.TAU);
        ctx.clip();
        const g = ctx.createLinearGradient(0, cy - r, 0, cy + r);
        g.addColorStop(0, '#ffe86a');
        g.addColorStop(0.42, '#ffae3c');
        g.addColorStop(0.74, '#ff5c78');
        g.addColorStop(1, '#c8216c');
        ctx.fillStyle = g;
        ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

        // Полосы-прорези: снизу толще, сверху тоньше — классика ретро-солнца
        const bands = 8;
        for (let i = 0; i < bands; i++) {
            const p = i / bands;
            const y0 = cy + r * (0.06 + p * 0.94);
            const thick = r * (0.018 + p * 0.075);
            ctx.fillStyle = 'rgba(12,6,28,0.94)';
            ctx.fillRect(cx - r, y0, r * 2, thick);
        }
        ctx.restore();

        // Тонкий ободок солнца
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, SS.TAU);
        ctx.strokeStyle = 'rgba(255,220,150,0.55)';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();
    },

    fillRidge(s, pts, fill, edge) {
        const { ctx, w } = s;
        ctx.beginPath();
        ctx.moveTo(0, s.horizon + 2);
        for (let i = 0; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.lineTo(w, s.horizon + 2);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();

        ctx.beginPath();
        for (let i = 0; i < pts.length; i++) {
            if (i === 0) ctx.moveTo(pts[i].x, pts[i].y);
            else ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.strokeStyle = edge;
        ctx.lineWidth = 1.2;
        ctx.stroke();
    },

    /** Каркас: сначала поперечные линии (по u), потом продольные (по z). */
    drawMesh(s, t) {
        const { ctx, w, h } = s;
        const NU = s.NU;
        const NZ = s.NZ;
        const map = s.hmap;

        // Экранная точка узла (iu, iz). z — расстояние до камеры.
        const px = new Float32Array(NU + 1);
        const py = new Float32Array(NU + 1);
        const project = (iu, iz) => {
            const z = s.zs[iz];
            const u = iu / NU - 0.5;
            const hgt = map[iz * (NU + 1) + iu];
            const k = 1 / z;
            px[iu] = s.cx + u * 2 * s.W * k;
            py[iu] = s.horizon + (s.A - hgt * s.Am) * k;
        };

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineJoin = 'round';

        // Поперечные линии: каждая — ломаная из NU+1 узла
        for (let iz = 0; iz <= NZ; iz++) {
            const near = Math.pow(1 - iz / NZ, 1.4);
            if (near < 0.02) continue;

            project(0, iz);
            ctx.beginPath();
            ctx.moveTo(px[0], py[0]);
            for (let iu = 1; iu <= NU; iu++) {
                project(iu, iz);
                ctx.lineTo(px[iu], py[iu]);
            }

            // Градиент поперёк: маджента по краям, циан в центре
            const g = ctx.createLinearGradient(0, 0, w, 0);
            g.addColorStop(0, 'rgba(255,60,190,' + (0.62 * near + 0.06).toFixed(3) + ')');
            g.addColorStop(0.42, 'rgba(120,240,255,' + (0.70 * near + 0.06).toFixed(3) + ')');
            g.addColorStop(0.58, 'rgba(120,240,255,' + (0.70 * near + 0.06).toFixed(3) + ')');
            g.addColorStop(1, 'rgba(255,60,190,' + (0.62 * near + 0.06).toFixed(3) + ')');
            ctx.strokeStyle = g;
            ctx.lineWidth = 0.5 + near * 1.7;
            ctx.stroke();
        }

        // Продольные линии: от ближнего ряда вдаль
        for (let iu = 0; iu <= NU; iu++) {
            ctx.beginPath();
            for (let iz = 0; iz <= NZ; iz++) {
                project(iu, iz);
                if (iz === 0) ctx.moveTo(px[iu], py[iu]);
                else ctx.lineTo(px[iu], py[iu]);
            }
            const u = iu / NU;
            const edge = Math.abs(u - 0.5) * 2;
            const r = Math.round(SS.lerp(120, 255, edge));
            const gg = Math.round(SS.lerp(240, 70, edge));
            const b = Math.round(SS.lerp(255, 195, edge));
            ctx.strokeStyle = 'rgba(' + r + ',' + gg + ',' + b + ',' + (0.09 + edge * 0.26).toFixed(3) + ')';
            ctx.lineWidth = 0.7 + edge * 0.9;
            ctx.stroke();
        }

        // Ближний ряд: яркий кант нижней кромки
        project(0, 0);
        ctx.beginPath();
        ctx.moveTo(px[0], py[0]);
        for (let iu = 1; iu <= NU; iu++) {
            project(iu, 0);
            ctx.lineTo(px[iu], py[iu]);
        }
        ctx.strokeStyle = 'rgba(160,255,255,0.78)';
        ctx.lineWidth = 2.2;
        ctx.stroke();

        ctx.restore();
    }
});
