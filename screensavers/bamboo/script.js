/* Bamboo — бамбуковая роща в тумане.
 *
 * Стволы бамбука стоят вертикально, разделённые узлами, и слегка
 * покачиваются на ветру. Между ними плывёт туман, а сверху пробиваются
 * солнечные пятна. Листья собраны пучками у верхушки, колышутся сильнее.
 *
 * Слои: небо с солнцем → дальний туман → стволы в 3 плана → узлы →
 * листья → ближний туман → солнечные пятна → виньетка.
 */
SS.start({
    title: 'Bamboo',

    init(s) {
        s.random = SS.rng(880);
        s.noise = SS.makeNoise(4411);

        /* Три плана стволов: дальше — тоньше и светлее */
        s.plans = [];
        const specs = [
            { count: 26, width: 0.0055, z: 0.3, alpha: 0.22, hue: 100, light: 40 },
            { count: 15, width: 0.013, z: 0.62, alpha: 0.55, hue: 92, light: 24 },
            { count: 8, width: 0.026, z: 1.0, alpha: 1.0, hue: 78, light: 11 }
        ];

        for (let p = 0; p < specs.length; p++) {
            const spec = specs[p];
            const stalks = [];
            for (let i = 0; i < spec.count; i++) {
                const nodeSpacing = 0.08 + s.random() * 0.09;
                const leaves = [];
                // Листья: пучки, привязанные к высоте на стволе
                const clusters = 3 + Math.floor(s.random() * 4);
                for (let c = 0; c < clusters; c++) {
                    const side = s.random() > 0.5 ? 1 : -1;
                    leaves.push({
                        y: s.random() * 0.85,
                        side: side,
                        len: 0.022 + s.random() * 0.032,
                        angle: side * (0.35 + s.random() * 0.55),
                        phase: s.random() * SS.TAU,
                        speed: 0.6 + s.random() * 1.1
                    });
                }
                stalks.push({
                    x: (i + 0.5) / spec.count + (s.random() - 0.5) * 0.07,
                    // Наклон ствола: бамбук стоит почти прямо, но не идеально
                    lean: (s.random() - 0.5) * 0.018,
                    nodeSpacing: nodeSpacing,
                    nodeOffset: s.random() * nodeSpacing,
                    swayPhase: s.random() * SS.TAU,
                    swaySpeed: 0.3 + s.random() * 0.35,
                    leaves: leaves,
                    hueShift: (s.random() - 0.5) * 12
                });
            }
            s.plans.push({ spec: spec, stalks: stalks });
        }

        /* Туман: медленно ползущие полосы */
        s.fogBands = [];
        for (let i = 0; i < 7; i++) {
            s.fogBands.push({
                y: 0.25 + s.random() * 0.65,
                h: 0.06 + s.random() * 0.12,
                speed: (s.random() - 0.5) * 0.03,
                offset: s.random() * 2,
                alpha: 0.04 + s.random() * 0.07
            });
        }

        /* Солнечные пятна — свет пробивается сквозь листву */
        s.spots = [];
        for (let i = 0; i < 9; i++) {
            s.spots.push({
                x: s.random(),
                y: s.random() * 0.6,
                r: 0.03 + s.random() * 0.09,
                a: 0.05 + s.random() * 0.10,
                ph: s.random() * SS.TAU,
                sp: 0.1 + s.random() * 0.25
            });
        }
    },

    frame(s) {
        const { ctx, w, h, t } = s;

        /* Небо: зеленовато-золотая дымка, свет сверху справа */
        const sunX = w * 0.7;
        const sunY = h * 0.18;
        const sky = ctx.createRadialGradient(sunX, sunY, 0, w * 0.5, h * 0.5, Math.max(w, h));
        sky.addColorStop(0, '#a8b85c');
        sky.addColorStop(0.22, '#5c6e2c');
        sky.addColorStop(0.55, '#222d12');
        sky.addColorStop(1, '#05080a');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        const breath = 0.9 + 0.1 * Math.sin(t * 0.12);

        /* Солнечный ореол сверху */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, sunX, sunY, Math.min(w, h) * 0.7 * breath, 'rgba(210,225,130,0.95)', 0.26);
        SS.glow(ctx, sunX, sunY, Math.min(w, h) * 0.20, 'rgba(250,252,200,1)', 0.42);
        ctx.restore();

        /* Лучи света сквозь листву — конусы от солнца вниз-влево */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 6; i++) {
            const spread = (i - 2.5) * 0.14;
            const len = Math.max(w, h) * 1.15;
            const ex = sunX + Math.cos(Math.PI * 0.5 + 0.55 + spread) * len;
            const ey = sunY + Math.sin(Math.PI * 0.5 + 0.55 + spread) * len;
            const rayGrad = ctx.createLinearGradient(sunX, sunY, ex, ey);
            const ra = (0.045 + 0.02 * Math.sin(t * 0.19 + i)) * breath;
            rayGrad.addColorStop(0, 'rgba(235,245,175,' + ra.toFixed(3) + ')');
            rayGrad.addColorStop(0.5, 'rgba(210,230,150,' + (ra * 0.4).toFixed(3) + ')');
            rayGrad.addColorStop(1, 'rgba(200,220,140,0)');
            ctx.fillStyle = rayGrad;
            ctx.beginPath();
            ctx.moveTo(sunX - w * 0.02, sunY);
            ctx.lineTo(ex - w * 0.09, ey);
            ctx.lineTo(ex + w * 0.09, ey);
            ctx.lineTo(sunX + w * 0.02, sunY);
            ctx.closePath();
            ctx.fill();
        }
        ctx.restore();

        /* Дальний туман — до стволов */
        this.drawFog(s, t, 0.5);

        /* Стволы по планам */
        for (let p = 0; p < s.plans.length; p++) {
            this.drawPlan(s, s.plans[p], t);
        }

        /* Ближний туман поверх — сгущает атмосферу у земли */
        this.drawFog(s, t, 1);

        /* Солнечные пятна поверх тумана */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.spots.length; i++) {
            const sp = s.spots[i];
            const a = sp.a * (0.55 + 0.45 * Math.sin(t * sp.sp + sp.ph));
            SS.glow(ctx, sp.x * w, sp.y * h, sp.r * Math.min(w, h), 'rgba(225,240,160,1)', a);
        }
        ctx.restore();

        SS.vignette(ctx, w, h, 0.88);
    },

    /** Туман: полосы, плывущие вбок; phase 0.5 — за стволами, 1 — перед. */
    drawFog(s, t, layer) {
        const { ctx, w, h } = s;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        for (let i = 0; i < s.fogBands.length; i++) {
            const b = s.fogBands[i];
            // Ближний туман ниже по экрану, дальний — выше
            const y = (layer > 0.7 ? b.y + 0.15 : b.y * 0.7) * h;
            const bh = b.h * h;
            const drift = ((t * b.speed + b.offset) % 2 - 1) * w * 0.5;

            const grad = ctx.createLinearGradient(0, y - bh, 0, y + bh);
            grad.addColorStop(0, 'rgba(180,200,150,0)');
            grad.addColorStop(0.5, 'rgba(190,210,160,' + (b.alpha * layer).toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(180,200,150,0)');
            ctx.fillStyle = grad;
            ctx.fillRect(drift, y - bh, w * 1.6, bh * 2);
        }
        ctx.restore();
    },

    /** Один план: стволы с узлами и листьями. */
    drawPlan(s, plan, t) {
        const { ctx, w, h } = s;
        const spec = plan.spec;

        for (let i = 0; i < plan.stalks.length; i++) {
            const st = plan.stalks[i];

            // Покачивание: верхушка отклоняется сильнее основания
            const sway = Math.sin(t * st.swaySpeed + st.swayPhase) * (spec.z > 0.6 ? 0.010 : 0.004);

            ctx.save();
            ctx.globalAlpha = spec.alpha;

            const baseX = st.x * w;
            const width = spec.width * w;
            const topX = baseX + (st.lean + sway) * w;
            const swayAmount = (st.lean + sway) * w;

            /* Ствол: градиент по горизонтали даёт объём */
            const grad = ctx.createLinearGradient(baseX - width, 0, baseX + width, 0);
            grad.addColorStop(0, SS.hsl(spec.hue + st.hueShift, 34, spec.light - 8, 1));
            grad.addColorStop(0.3, SS.hsl(spec.hue + st.hueShift, 40, spec.light + 12, 1));
            grad.addColorStop(0.62, SS.hsl(spec.hue + st.hueShift, 36, spec.light, 1));
            grad.addColorStop(1, SS.hsl(spec.hue + st.hueShift, 30, spec.light - 12, 1));
            ctx.fillStyle = grad;

            ctx.beginPath();
            ctx.moveTo(baseX - width, h + 8);
            ctx.quadraticCurveTo(baseX - width * 0.6 + swayAmount * 0.4, h * 0.5, topX - width * 0.85, -8);
            ctx.lineTo(topX + width * 0.85, -8);
            ctx.quadraticCurveTo(baseX + width * 0.6 + swayAmount * 0.4, h * 0.5, baseX + width, h + 8);
            ctx.closePath();
            ctx.fill();

            /* Узлы: поперечные валики с тёмной каймой */
            ctx.fillStyle = SS.hsl(spec.hue + st.hueShift, 30, spec.light + 22, 0.9);
            let ny = st.nodeOffset;
            while (ny < 1) {
                const p = ny;
                const segX = baseX + swayAmount * (1 - p);
                const nw = width * (0.95 + Math.sin(ny * 12) * 0.1);
                ctx.fillRect(segX - nw, p * h, nw * 2, Math.max(1.5, width * 0.28));
                // Тёмная тень под узлом
                ctx.fillStyle = SS.hsl(spec.hue + st.hueShift, 34, spec.light - 14, 0.85);
                ctx.fillRect(segX - nw, p * h + width * 0.28, nw * 2, Math.max(1, width * 0.12));
                ctx.fillStyle = SS.hsl(spec.hue + st.hueShift, 30, spec.light + 22, 0.9);
                ny += st.nodeSpacing;
            }

            /* Листья: узкие ланцетные, качаются на ветру */
            for (let k = 0; k < st.leaves.length; k++) {
                const leaf = st.leaves[k];
                const ly = leaf.y * h;
                const lx = baseX + swayAmount * (1 - leaf.y);
                const wind = Math.sin(t * leaf.speed + leaf.phase) * 0.35;
                const ang = leaf.angle + wind;
                const len = leaf.len * Math.min(w, h);

                ctx.save();
                ctx.translate(lx, ly);
                ctx.rotate(ang);
                const lg = ctx.createLinearGradient(0, 0, len, 0);
                lg.addColorStop(0, SS.hsl(spec.hue + 6, 40, spec.light + 22, 0.85));
                lg.addColorStop(1, SS.hsl(spec.hue - 6, 46, spec.light + 6, 0.6));
                ctx.fillStyle = lg;
                ctx.beginPath();
                ctx.moveTo(0, 0);
                ctx.quadraticCurveTo(len * 0.5, -len * 0.22, len, 0);
                ctx.quadraticCurveTo(len * 0.5, len * 0.22, 0, 0);
                ctx.fill();
                ctx.restore();
            }

            ctx.restore();
        }
    }
});
