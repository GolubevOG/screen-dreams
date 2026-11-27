/* Autumn — осенний лес с падающими листьями.
 *
 * Камера стоит на опушке: стволы идут несколькими планами, между ними
 * низкое солнце и туман. Листья падают с разной глубиной — дальние
 * меньше, медленнее и бледнее, ближние крупные и резкие.
 *
 * Слои: небо с солнцем → дальний туман → стволы в 3 плана → листья →
 * ближние размытые ветви (боке) → виньетка.
 */
SS.start({
    title: 'Autumn',

    init(s) {
        s.random = SS.rng(2009);
        s.noise = SS.makeNoise(5225);

        /* Три плана деревьев: чем ближе, тем темнее и толще */
        s.plans = [];
        const planSpec = [
            { count: 22, width: 0.006, z: 0.28, alpha: 0.22, hue: 28 },
            { count: 13, width: 0.014, z: 0.6, alpha: 0.46, hue: 20 },
            { count: 8, width: 0.028, z: 1.0, alpha: 0.85, hue: 14 }
        ];

        for (let p = 0; p < planSpec.length; p++) {
            const spec = planSpec[p];
            const trees = [];
            for (let i = 0; i < spec.count; i++) {
                trees.push({
                    // Распределяем по ширине с случайным сдвигом, но не в центре
                    // (там просвет между деревьями — туда падает свет)
                    x: (i + 0.5) / spec.count + (s.random() - 0.5) * 0.09,
                    lean: (s.random() - 0.5) * 0.05,
                    topY: -0.05 - s.random() * 0.25,
                    curveSeed: s.random() * 10
                });
            }
            s.plans.push({ spec: spec, trees: trees });
        }

        /* Листья */
        s.leaves = [];
        const leafHues = [22, 32, 42, 8];

        for (let i = 0; i < 260; i++) {
            const z = 0.25 + s.random() * 0.85;   // глубина: 0.25 далеко, 1.1 близко
            s.leaves.push({
                x: s.random(),
                y: s.random(),
                z: z,
                size: 0.006 + z * 0.022,
                vy: (0.018 + s.random() * 0.045) * (0.35 + z * 0.9),
                vx: (s.random() - 0.5) * 0.02,
                swayAmp: 0.012 + s.random() * 0.03,
                swaySpeed: 0.5 + s.random() * 1.5,
                swayPhase: s.random() * SS.TAU,
                spin: (s.random() - 0.5) * 2.4,
                rot: s.random() * SS.TAU,
                hue: leafHues[Math.floor(s.random() * leafHues.length)],
                flipPhase: s.random() * SS.TAU,
                // Лист поворачивается ребром — меняется видимая ширина
                flipSpeed: 0.8 + s.random() * 2.2
            });
        }

        /* Боке на переднем плане: размытые пятна света между ветвями */
        s.bokeh = [];
        for (let i = 0; i < 16; i++) {
            s.bokeh.push({
                x: s.random(),
                y: s.random() * 0.9,
                r: 0.02 + s.random() * 0.06,
                a: 0.03 + s.random() * 0.07,
                hue: 32 + s.random() * 14,
                ph: s.random() * SS.TAU,
                sp: 0.1 + s.random() * 0.3
            });
        }

        /* Слой боке — рисуем один раз, он статичный, но дышит прозрачностью */
        s.bokehLayer = document.createElement('canvas');
        s.bokehLayer.width = Math.max(2, Math.round(s.w / 2));
        s.bokehLayer.height = Math.max(2, Math.round(s.h / 2));
        this.buildBokeh(s);
    },

    buildBokeh(s) {
        const g = s.bokehLayer.getContext('2d');
        const bw = s.bokehLayer.width;
        const bh = s.bokehLayer.height;
        g.clearRect(0, 0, bw, bh);
        g.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.bokeh.length; i++) {
            const b = s.bokeh[i];
            const x = b.x * bw;
            const y = b.y * bh;
            const r = b.r * Math.min(bw, bh);
            const grad = g.createRadialGradient(x, y, 0, x, y, r);
            grad.addColorStop(0, SS.hsl(b.hue, 90, 68, b.a));
            grad.addColorStop(0.6, SS.hsl(b.hue, 85, 55, b.a * 0.5));
            grad.addColorStop(1, SS.hsl(b.hue, 80, 45, 0));
            g.fillStyle = grad;
            g.beginPath();
            g.arc(x, y, r, 0, SS.TAU);
            g.fill();
        }
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;

        /* Небо: золотой час. Солнце низко, справа от центра */
        const sunX = w * 0.58;
        const sunY = h * 0.52;
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, '#1a1410');
        sky.addColorStop(0.28, '#4a2f1a');
        sky.addColorStop(0.55, '#8a5220');
        sky.addColorStop(0.78, '#c07a2e');
        sky.addColorStop(1, '#3a2410');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* Солнце: мягкий диск и широкий ореол */
        const breath = 0.9 + 0.1 * Math.sin(t * 0.15);
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, sunX, sunY, Math.min(w, h) * 0.62 * breath, 'rgba(255,170,70,1)', 0.30);
        SS.glow(ctx, sunX, sunY, Math.min(w, h) * 0.22, 'rgba(255,215,140,1)', 0.55);
        SS.glow(ctx, sunX, sunY, Math.min(w, h) * 0.055, 'rgba(255,250,225,1)', 0.95);
        ctx.restore();

        /* Туман: горизонтальные полосы, дрожат от шума */
        this.drawFog(s, t, sunX, sunY);

        /* Деревья: дальние планы сначала */
        for (let p = 0; p < s.plans.length; p++) {
            this.drawPlan(s, s.plans[p], t);
        }

        /* Листья */
        this.drawLeaves(s, dt, t);

        /* Боке поверх — размытые блики на переднем плане */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.55 + 0.25 * Math.sin(t * 0.21);
        ctx.filter = 'blur(' + Math.round(6 * s.quality) + 'px)';
        ctx.drawImage(s.bokehLayer, 0, 0, w, h);
        ctx.filter = 'none';
        ctx.globalAlpha = 1;
        ctx.restore();

        SS.vignette(ctx, w, h, 0.85);
    },

    drawFog(s, t, sunX, sunY) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 5; i++) {
            const p = i / 5;
            const y = h * (0.5 + p * 0.18);
            const drift = Math.sin(t * 0.09 + i) * w * 0.04;
            const grad = ctx.createLinearGradient(0, y - h * 0.08, 0, y + h * 0.08);
            grad.addColorStop(0, 'rgba(220,160,90,0)');
            grad.addColorStop(0.5, 'rgba(230,175,105,' + (0.055 + p * 0.03).toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(220,160,90,0)');
            ctx.fillStyle = grad;
            ctx.fillRect(drift - w * 0.1, y - h * 0.08, w * 1.2, h * 0.16);
        }
        // Световая дымка вокруг солнца
        SS.glow(ctx, sunX, sunY + h * 0.1, Math.min(w, h) * 0.5, 'rgba(255,190,110,0.9)', 0.09);
        ctx.restore();
    },

    /** Стволы одного плана: изогнутые, с корой и ветвями. */
    drawPlan(s, plan, t) {
        const { ctx, w, h } = s;
        const spec = plan.spec;

        for (let i = 0; i < plan.trees.length; i++) {
            const tree = plan.trees[i];
            const x = tree.x * w;
            const width = spec.width * w;
            const topY = tree.topY * h;
            // Ствол чуть покачивается на ветру
            const sway = Math.sin(t * 0.4 + tree.curveSeed) * w * 0.004;

            ctx.save();
            ctx.globalAlpha = spec.alpha;

            // Ствол: слегка изогнутая колонна
            const trunkGrad = ctx.createLinearGradient(x - width, 0, x + width, 0);
            trunkGrad.addColorStop(0, SS.hsl(spec.hue, 22, 8, 1));
            trunkGrad.addColorStop(0.35, SS.hsl(spec.hue, 26, 17, 1));
            trunkGrad.addColorStop(0.7, SS.hsl(spec.hue, 24, 12, 1));
            trunkGrad.addColorStop(1, SS.hsl(spec.hue, 20, 6, 1));
            ctx.fillStyle = trunkGrad;

            ctx.beginPath();
            ctx.moveTo(x - width, h + 10);
            ctx.quadraticCurveTo(x - width * 0.8 + sway, h * 0.5, x - width * 0.55 + sway * 1.6, topY);
            ctx.lineTo(x + width * 0.55 + sway * 1.6, topY);
            ctx.quadraticCurveTo(x + width * 0.8 + sway, h * 0.5, x + width, h + 10);
            ctx.closePath();
            ctx.fill();

            // Кора: короткие штрихи вдоль ствола
            if (spec.z > 0.5) {
                ctx.strokeStyle = SS.hsl(spec.hue, 30, 4, 0.4);
                ctx.lineWidth = Math.max(1, width * 0.12);
                for (let k = 0; k < 7; k++) {
                    const ky = topY + (h - topY) * ((k + 0.5) / 7);
                    const kx = x + Math.sin(k * 2.1 + tree.curveSeed) * width * 0.5 + sway * ((ky / h));
                    ctx.beginPath();
                    ctx.moveTo(kx - width * 0.2, ky);
                    ctx.lineTo(kx + width * 0.18, ky + h * 0.03);
                    ctx.stroke();
                }
            }

            // Ветви: только у переднего плана, силуэтом
            if (spec.z > 0.55) {
                ctx.strokeStyle = SS.hsl(spec.hue, 22, 6, 0.9);
                ctx.lineCap = 'round';
                for (let b = 0; b < 5; b++) {
                    const by = topY + (h * 0.55) * ((b + 0.6) / 5);
                    const dir = b % 2 === 0 ? 1 : -1;
                    const bl = width * (5 + (b % 3) * 3);
                    ctx.lineWidth = Math.max(1, width * 0.34);
                    ctx.beginPath();
                    ctx.moveTo(x + sway * 0.8, by);
                    ctx.quadraticCurveTo(
                        x + dir * bl * 0.6,
                        by - h * 0.04,
                        x + dir * bl,
                        by - h * 0.09
                    );
                    ctx.stroke();
                }
            }

            ctx.restore();
        }
    },

    /** Листья: падают, качаются, поворачиваются ребром. */
    drawLeaves(s, dt, t) {
        const { ctx, w, h } = s;

        for (let i = 0; i < s.leaves.length; i++) {
            const L = s.leaves[i];

            L.y += L.vy * dt;
            L.x += (L.vx + Math.sin(t * L.swaySpeed + L.swayPhase) * L.swayAmp) * dt;
            L.rot += L.spin * dt;

            // Упал — поднимаем наверх со сдвигом по x
            if (L.y > 1.08) {
                L.y = -0.08;
                L.x = s.random();
            }
            if (L.x < -0.08) L.x = 1.04;
            if (L.x > 1.08) L.x = -0.04;

            const px = L.x * w;
            const py = L.y * h;
            const size = L.size * Math.min(w, h);

            // Поворот ребром: ширина колеблется от полной до почти нуля
            const flip = Math.abs(Math.cos(t * L.flipSpeed + L.flipPhase));
            const widthScale = 0.15 + flip * 0.85;

            ctx.save();
            ctx.translate(px, py);
            ctx.rotate(L.rot);
            ctx.scale(widthScale, 1);

            // Дальние листья бледнее и холоднее — воздушная перспектива
            const depthFade = 0.35 + L.z * 0.65;
            const light = 48 + L.z * 14;
            ctx.fillStyle = SS.hsl(L.hue, 78 - L.z * 14, light, 0.25 + depthFade * 0.6);

            // Форма листа: два изгиба с остриём
            ctx.beginPath();
            ctx.moveTo(0, -size);
            ctx.quadraticCurveTo(size * 0.85, -size * 0.25, 0, size);
            ctx.quadraticCurveTo(-size * 0.85, -size * 0.25, 0, -size);
            ctx.fill();

            // Прожилка — только у ближних листьев
            if (L.z > 0.7) {
                ctx.strokeStyle = SS.hsl(L.hue, 60, light + 16, 0.35);
                ctx.lineWidth = Math.max(0.6, size * 0.09);
                ctx.beginPath();
                ctx.moveTo(0, -size * 0.75);
                ctx.lineTo(0, size * 0.75);
                ctx.stroke();
            }

            ctx.restore();
        }
    }
});
