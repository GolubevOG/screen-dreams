/* Pong — матч двух ИИ на старом люминофорном мониторе.
 *
 * Игра настоящая: мяч, две ракетки, отскоки с учётом точки удара.
 * Ракетки не «телепортируются» к мячу — у каждой есть предельная
 * скорость и намеренная ошибка прицела, поэтому матч не бесконечный,
 * а с драмой: промахи, отыгрыши, смена подачи.
 *
 * Поле оформлено как экран 70-х: фосфорно-зелёный люминофор, толстые
 * пиксельные линии, лёгкое послесвечение от движения (след мяча),
 * скан-линии и мерцание.
 *
 * Слои: чёрный фон → скан-линии → сетка → счёт → ракетки и мяч → след
 * мяча → свечение люминофора → виньетка.
 */
SS.start({
    title: 'Pong',

    init(s) {
        s.random = SS.rng(1972);

        s.padW = 0;
        s.padH = 0;
        s.margin = 0;

        s.leftY = 0;
        s.rightY = 0;
        /* Скорости ракеток: не мгновенное следование за мячом */
        s.leftV = 0;
        s.rightV = 0;

        /* Смещение прицела ИИ: у каждой ракетки своя ошибка, которая
         * медленно меняется. Без этого обе ракетки играют идеально. */
        s.aiErrL = 0;
        s.aiErrR = 0;

        s.scoreL = 0;
        s.scoreR = 0;
        s.winner = 0;
        s.pause = 0.6;

        s.trail = [];

        s._w = 0;
        s._h = 0;
        this.layout(s);
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h) return;
        s._w = w;
        s._h = h;

        const m = Math.min(w, h);
        s.padW = Math.max(6, Math.round(m * 0.014));
        s.padH = Math.max(50, Math.round(h * 0.20));
        s.margin = Math.max(24, Math.round(w * 0.055));
        s.ballR = Math.max(5, Math.round(m * 0.012));

        s.leftY = h * 0.5;
        s.rightY = h * 0.5;

        /* Мяч и скорость задаём в долях экрана — сохраняется при resize */
        this.serve(s, s.random() < 0.5 ? 1 : -1);
    },

    serve(s, dir) {
        const { w, h } = s;
        const speed = Math.min(w, h) * 0.80;
        const ang = (s.random() - 0.5) * 0.55;

        s.ball = {
            x: w * 0.5,
            y: h * (0.35 + s.random() * 0.3),
            vx: Math.cos(ang) * speed * dir,
            vy: Math.sin(ang) * speed,
            speed: speed
        };
        s.trail = [];
        s.pause = 0.55;
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        /* --- Фон --- */
        ctx.fillStyle = '#010603';
        ctx.fillRect(0, 0, w, h);

        /* Внутреннее свечение экрана — не чёрный, а тёмно-зелёный */
        const scr = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.75);
        scr.addColorStop(0, 'rgba(18,48,26,0.55)');
        scr.addColorStop(0.6, 'rgba(10,28,15,0.35)');
        scr.addColorStop(1, 'rgba(2,6,3,0)');
        ctx.fillStyle = scr;
        ctx.fillRect(0, 0, w, h);

        /* --- Игровая логика --- */
        if (s.pause > 0) {
            s.pause -= dt;
        } else if (s.winner) {
            /* Матч закончен: небольшая пауза, потом новый */
            s.pause = 0.1;
            if (s.pause <= 0) {
                s.scoreL = 0;
                s.scoreR = 0;
                s.winner = 0;
                this.serve(s, 1);
            }
        } else {
            this.updateGame(s, dt);
        }

        /* --- Сетка --- */
        this.drawNet(s, t);

        /* --- Счёт --- */
        this.drawScore(s);

        /* --- След мяча --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < s.trail.length; i++) {
            const tr = s.trail[i];
            const f = (i + 1) / s.trail.length;
            const a = f * f * 0.28;
            ctx.fillStyle = 'rgba(120,255,140,' + a.toFixed(3) + ')';
            ctx.beginPath();
            ctx.arc(tr.x, tr.y, s.ballR * (0.35 + f * 0.8), 0, SS.TAU);
            ctx.fill();
        }
        ctx.restore();

        /* --- Ракетки --- */
        if (!s.winner) {
            this.drawPaddle(s, s.margin, s.leftY);
            this.drawPaddle(s, w - s.margin - s.padW, s.rightY);
        }

        /* --- Мяч --- */
        if (!s.winner) {
            this.drawBall(s, t);
        }

        /* --- Подпись победителя --- */
        if (s.winner) {
            this.drawWinner(s, t);
        }

        /* --- Скан-линии --- */
        ctx.save();
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = 'rgba(0,0,0,0.34)';
        for (let y = 0; y < h; y += 3) ctx.fillRect(0, y, w, 1);
        ctx.restore();

        /* --- Мерцание люминофора --- */
        const flick = 0.97 + 0.03 * Math.sin(t * 17.0) * Math.sin(t * 5.3);
        if (flick < 0.995) {
            ctx.fillStyle = 'rgba(0,8,3,' + ((1 - flick) * 0.6).toFixed(3) + ')';
            ctx.fillRect(0, 0, w, h);
        }

        SS.vignette(ctx, w, h, 0.80);
    },

    updateGame(s, dt) {
        const { w, h } = s;
        const ball = s.ball;

        /* --- ИИ ракеток ---
         * Прицел — это прогноз точки встречи, плюс медленно меняющаяся
         * ошибка. Ракетка движется к прицелу с ограниченной скоростью,
         * поэтому иногда не успевает. */
        s.aiErrL += (s.random() - 0.5) * dt * 34;
        s.aiErrR += (s.random() - 0.5) * dt * 34;
        /* Ошибка не должна улетать: пружина к нулю */
        s.aiErrL *= 0.995;
        s.aiErrR *= 0.995;

        const maxV = h * 1.10;

        /* Левая ракетка: целится к мячу, когда тот летит налево */
        let targetL = h * 0.5;
        if (ball.vx < 0) {
            targetL = this.predictY(s, s.margin + s.padW, true);
        }
        targetL += s.aiErrL;
        targetL = SS.clamp(targetL, s.padH * 0.5, h - s.padH * 0.5);

        const dL = targetL - s.leftY;
        const desiredL = SS.clamp(dL * 7.0, -maxV, maxV);
        s.leftV += (desiredL - s.leftV) * Math.min(1, dt * 14);
        s.leftY += s.leftV * dt;

        /* Правая ракетка: аналогично */
        let targetR = h * 0.5;
        if (ball.vx > 0) {
            targetR = this.predictY(s, w - s.margin - s.padW, false);
        }
        targetR += s.aiErrR;
        targetR = SS.clamp(targetR, s.padH * 0.5, h - s.padH * 0.5);

        const dR = targetR - s.rightY;
        const desiredR = SS.clamp(dR * 7.0, -maxV, maxV);
        s.rightV += (desiredR - s.rightV) * Math.min(1, dt * 14);
        s.rightY += s.rightV * dt;

        /* --- Мяч --- */
        ball.x += ball.vx * dt;
        ball.y += ball.vy * dt;

        /* След */
        s.trail.push({ x: ball.x, y: ball.y });
        if (s.trail.length > 14) s.trail.shift();

        /* Отскок от верхней и нижней стенки */
        if (ball.y - s.ballR < 0) {
            ball.y = s.ballR;
            ball.vy = Math.abs(ball.vy);
        } else if (ball.y + s.ballR > h) {
            ball.y = h - s.ballR;
            ball.vy = -Math.abs(ball.vy);
        }

        /* Левая ракетка */
        if (ball.vx < 0 &&
            ball.x - s.ballR <= s.margin + s.padW &&
            ball.x - s.ballR >= s.margin - s.ballR &&
            Math.abs(ball.y - s.leftY) < s.padH * 0.5 + s.ballR) {
            this.bounce(s, s.margin + s.padW + s.ballR, ball.y - s.leftY, 1);
        }

        /* Правая ракетка */
        if (ball.vx > 0 &&
            ball.x + s.ballR >= w - s.margin - s.padW &&
            ball.x + s.ballR <= w - s.margin + s.ballR &&
            Math.abs(ball.y - s.rightY) < s.padH * 0.5 + s.ballR) {
            this.bounce(s, w - s.margin - s.padW - s.ballR, ball.y - s.rightY, -1);
        }

        /* Гол */
        if (ball.x < -s.ballR * 4) {
            s.scoreR++;
            this.checkWin(s);
            if (!s.winner) this.serve(s, 1);
        } else if (ball.x > w + s.ballR * 4) {
            s.scoreL++;
            this.checkWin(s);
            if (!s.winner) this.serve(s, -1);
        }
    },

    /** Прогноз Y мяча при подлёте к заданному X (с учётом отскоков). */
    predictY(s, targetX, goingLeft) {
        const ball = s.ball;
        const { h } = s;

        /* Если мяч летит не туда — целимся в центр */
        if (goingLeft && ball.vx >= 0) return h * 0.5;
        if (!goingLeft && ball.vx <= 0) return h * 0.5;

        const dx = targetX - ball.x;
        const tHit = dx / ball.vx;
        if (tHit < 0 || !isFinite(tHit)) return h * 0.5;

        let y = ball.y + ball.vy * tHit;

        /* Разворот от стенок: отражаем как в бильярде */
        const span = h - s.ballR * 2;
        let rel = y - s.ballR;
        rel = rel % (span * 2);
        if (rel < 0) rel += span * 2;
        if (rel > span) rel = span * 2 - rel;
        return rel + s.ballR;
    },

    /** Отскок от ракетки: угол зависит от точки удара. */
    bounce(s, newX, offset, dir) {
        const ball = s.ball;
        ball.x = newX;

        /* Нормированное смещение от центра ракетки: −1..1 */
        const rel = SS.clamp(offset / (s.padH * 0.5), -1, 1);
        /* Угол: до 55° от горизонтали */
        const ang = rel * 0.96;

        /* Скорость чуть растёт с каждым ударом, но с потолком */
        ball.speed = Math.min(ball.speed * 1.045, Math.min(s.w, s.h) * 2.1);

        ball.vx = Math.abs(ball.speed) * Math.cos(ang) * dir;
        ball.vy = Math.abs(ball.speed) * Math.sin(ang);

        /* Удар отбрасывает ракетку назад — реакция */
        if (dir > 0) s.leftV -= rel * s.padH * 1.2;
        else s.rightV -= rel * s.padH * 1.2;
    },

    checkWin(s) {
        if (s.scoreL >= 11 || s.scoreR >= 11) {
            s.winner = s.scoreL > s.scoreR ? 1 : 2;
            s.pause = 2.6;
        }
    },

    drawNet(s, t) {
        const { ctx, w, h } = s;
        const x = w * 0.5;
        const seg = Math.max(8, Math.round(h * 0.018));
        const gap = seg * 0.9;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let y = gap * 0.5; y < h; y += seg + gap) {
            ctx.fillStyle = 'rgba(70,190,95,0.22)';
            ctx.fillRect(x - Math.max(1, w * 0.0012), y, Math.max(2, w * 0.0024), seg);
        }
        /* Лёгкое дыхание сетки */
        ctx.restore();
    },

    drawPaddle(s, x, cy) {
        const { ctx } = s;
        const y = cy - s.padH * 0.5;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Ореол люминофора */
        const gr = ctx.createLinearGradient(x - s.padW, 0, x + s.padW * 2, 0);
        gr.addColorStop(0, 'rgba(60,200,90,0)');
        gr.addColorStop(0.4, 'rgba(80,230,110,0.20)');
        gr.addColorStop(1, 'rgba(60,200,90,0)');
        ctx.fillStyle = gr;
        ctx.fillRect(x - s.padW, y - 4, s.padW * 3, s.padH + 8);

        /* Тело */
        ctx.fillStyle = 'rgba(120,255,150,0.92)';
        ctx.fillRect(x, y, s.padW, s.padH);

        /* Яркая сердцевина */
        ctx.fillStyle = 'rgba(210,255,220,0.85)';
        ctx.fillRect(x + s.padW * 0.30, y + 2, Math.max(1, s.padW * 0.4), s.padH - 4);

        ctx.restore();
    },

    drawBall(s, t) {
        const { ctx } = s;
        const b = s.ball;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';

        /* Ореол */
        SS.glow(ctx, b.x, b.y, s.ballR * 5.5, 'rgba(110,255,140,0.95)', 0.42);

        /* Тело: квадратное, как в оригинале */
        const r = s.ballR;
        ctx.fillStyle = 'rgba(170,255,190,0.95)';
        ctx.fillRect(b.x - r, b.y - r, r * 2, r * 2);

        /* Ядро */
        ctx.fillStyle = 'rgba(240,255,245,0.95)';
        ctx.fillRect(b.x - r * 0.45, b.y - r * 0.45, r * 0.9, r * 0.9);

        ctx.restore();
    },

    drawScore(s) {
        const { ctx, w, h } = s;
        const m = Math.min(w, h);
        const size = Math.max(28, m * 0.115);
        const y = h * 0.13;

        ctx.save();
        ctx.font = '700 ' + size + 'px "Cascadia Mono", "Consolas", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const draw = (val, x) => {
            /* Двухслойный текст: слабое свечение + плотное тело */
            ctx.fillStyle = 'rgba(60,180,90,0.30)';
            ctx.fillText(String(val), x + 2, y + 2);
            ctx.fillStyle = 'rgba(150,255,175,0.90)';
            ctx.fillText(String(val), x, y);
        };

        draw(s.scoreL, w * 0.5 - m * 0.13);
        draw(s.scoreR, w * 0.5 + m * 0.13);
        ctx.restore();
    },

    drawWinner(s, t) {
        const { ctx, w, h } = s;
        const m = Math.min(w, h);

        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        /* Победитель — крупно по центру, с пульсацией */
        const pulse = 0.85 + 0.15 * Math.sin(t * 3.2);
        const size = Math.max(22, m * 0.055);

        ctx.font = '700 ' + size + 'px "Cascadia Mono", "Consolas", monospace';
        ctx.fillStyle = 'rgba(60,180,90,0.35)';
        const label = 'ИГРОК ' + (s.winner === 1 ? 'СЛЕВА' : 'СПРАВА') + ' ПОБЕДИЛ';
        ctx.fillText(label, w * 0.5 + 2, h * 0.5 + 2);
        ctx.fillStyle = 'rgba(160,255,185,' + (0.75 * pulse).toFixed(3) + ')';
        ctx.fillText(label, w * 0.5, h * 0.5);

        ctx.font = '400 ' + size * 0.45 + 'px "Cascadia Mono", "Consolas", monospace';
        ctx.fillStyle = 'rgba(110,220,140,0.55)';
        ctx.fillText('новый матч...', w * 0.5, h * 0.5 + size * 0.95);

        ctx.restore();
    }
});
