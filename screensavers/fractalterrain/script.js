/* Fractal Terrain — горы, уходящие в туман.
 *
 * Ландшафт собран из нескольких слоёв-хребтов. Каждый слой — одномерный
 * фрактальный шум (сумма октав со спадом амплитуды): именно так получается
 * профиль настоящих гор — крупные массивы, на них средние отроги, на них
 * мелкие скалы.
 *
 * Слои рисуются от дальних к ближним. Дальние — светлее и синее от дымки,
 * ближние — темнее и контрастнее. Разная скорость сноса даёт параллакс:
 * дальние хребты плывут медленно, ближние быстрее.
 *
 * Свет: низкое солнце справа, поэтому склоны с правой стороны светятся,
 * левые уходят в тень. Снег лежит только выше снеговой линии.
 *
 * Слои: небо → солнце → дымка → хребты (4 слоя) → позёмка → виньетка.
 */
SS.start({
    title: 'Fractal Terrain',

    init(s) {
        s.random = SS.rng(20250926);
        s.noise = SS.makeNoise(8181);

        s.layers = [];
        s._w = 0;
        s._h = 0;
        s.drift = 0;
        this.layout(s);
    },

    /**
     * Ridged-фрактал: 1−|2n−1| превращает плавный шум в острые пики.
     * Именно так выглядят настоящие хребты — с резкими вершинами и
     * глубокими седловинами, а не с пологими волнами.
     */
    ridged(s, x, seed, octaves) {
        let sum = 0;
        let amp = 1;
        let freq = 1;
        let norm = 0;
        for (let o = 0; o < octaves; o++) {
            const n = s.noise(x * freq + seed * 37.7, seed * 11.3 + o * 5.1);
            /* 1 - |2n-1| в диапазоне 0..1, пик в середине шума */
            const r = 1 - Math.abs(n * 2 - 1);
            /* Возводим в степень: чем выше октава, тем острее зубцы */
            sum += amp * r * r;
            norm += amp;
            amp *= 0.52;
            freq *= 2.07;
        }
        return sum / norm;
    },

    layout(s) {
        const { w, h } = s;
        if (s._w === w && s._h === h && s.layers.length) return;
        s._w = w;
        s._h = h;

        /* Четыре хребта: от далёкого (тонкого, бледного) к близкому */
        const specs = [
            { base: 0.64, amp: 0.14, seed: 3, oct: 6, drift: 3.0, haze: 0.92, light: 52, snow: 0.68 },
            { base: 0.72, amp: 0.13, seed: 11, oct: 6, drift: 6.0, haze: 0.70, light: 34, snow: 0.73 },
            { base: 0.80, amp: 0.11, seed: 23, oct: 6, drift: 11.0, haze: 0.40, light: 19, snow: 0.79 },
            { base: 0.90, amp: 0.09, seed: 37, oct: 6, drift: 20.0, haze: 0.12, light: 9, snow: 0.87 }
        ];

        /* Шаг выборки по x: 5 px достаточно, кривая всё равно мягкая,
         * а вершин получается 256 вместо 1280 — рисуем быстро. */
        const cols = Math.max(48, Math.ceil(w / 5) + 2);

        s.layers = specs.map((sp) => {
            const heights = new Float32Array(cols);
            for (let i = 0; i < cols; i++) {
                /* Три масштаба: хребты, отроги, скалы. Ridged-шум даёт
                 * острые вершины, поэтому горы читаются как горы. */
                const u = i / cols * 5.2;
                const macro = this.ridged(s, u, sp.seed, sp.oct);
                const mid = this.ridged(s, u * 3.1, sp.seed + 311, 3);
                const micro = this.ridged(s, u * 9.0, sp.seed + 700, 2);
                /* Высокие частоты слабые: иначе гребень превращается в
                 * пилу из игл. Настоящие горы гладкие вблизи вершины. */
                heights[i] = sp.base
                    - (macro - 0.42) * sp.amp * 1.75
                    - (mid - 0.45) * sp.amp * 0.42
                    - (micro - 0.45) * sp.amp * 0.12;
            }
            return {
                heights: heights,
                cols: cols,
                base: sp.base,
                amp: sp.amp,
                drift: sp.drift,
                haze: sp.haze,
                light: sp.light,
                snow: sp.snow,
                offset: s.random() * 1000
            };
        });
    },

    frame(s) {
        const { ctx, w, h, t, dt } = s;
        this.layout(s);

        s.drift += dt;

        /* --- Небо: от тёмно-синего вверху к тёплому у горизонта --- */
        const sky = ctx.createLinearGradient(0, 0, 0, h * 0.78);
        sky.addColorStop(0, '#0a1024');
        sky.addColorStop(0.45, '#16213d');
        sky.addColorStop(0.72, '#3b3a52');
        sky.addColorStop(0.88, '#7d5f61');
        sky.addColorStop(1, '#c48a68');
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, w, h);

        /* --- Солнце у горизонта справа --- */
        const sunX = w * 0.76;
        const sunY = h * 0.66;
        const sunR = Math.min(w, h) * 0.055;

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        SS.glow(ctx, sunX, sunY, sunR * 9, 'rgba(255,190,120,0.95)', 0.30);
        SS.glow(ctx, sunX, sunY, sunR * 3.4, 'rgba(255,215,160,0.95)', 0.55);

        const disc = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, sunR);
        disc.addColorStop(0, 'rgba(255,246,225,0.98)');
        disc.addColorStop(0.55, 'rgba(255,205,140,0.85)');
        disc.addColorStop(1, 'rgba(255,160,90,0)');
        ctx.fillStyle = disc;
        ctx.beginPath();
        ctx.arc(sunX, sunY, sunR, 0, SS.TAU);
        ctx.fill();
        ctx.restore();

        /* --- Тонкие облачные полосы: подчёркивают глубину неба --- */
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < 7; i++) {
            const cy = h * (0.18 + i * 0.055) + Math.sin(t * 0.06 + i) * 4;
            const bandH = h * (0.006 + (i % 3) * 0.004);
            const off = (t * (1.4 + i * 0.4) + i * 210) % (w * 1.6) - w * 0.3;
            const grad = ctx.createLinearGradient(off, 0, off + w * 0.9, 0);
            grad.addColorStop(0, 'rgba(210,190,215,0)');
            grad.addColorStop(0.4, 'rgba(215,195,220,' + (0.030 + i * 0.004).toFixed(3) + ')');
            grad.addColorStop(0.62, 'rgba(250,215,200,' + (0.045 + i * 0.005).toFixed(3) + ')');
            grad.addColorStop(1, 'rgba(210,190,215,0)');
            ctx.fillStyle = grad;
            ctx.fillRect(off, cy, w * 0.9, bandH);
        }
        ctx.restore();

        /* --- Хребты: от дальнего к ближнему --- */
        for (let li = 0; li < s.layers.length; li++) {
            this.drawRidge(s, s.layers[li], li, t, sunX, sunY);
        }

        /* --- Позёмка в долине: стелющийся туман --- */
        const mist = ctx.createLinearGradient(0, h * 0.80, 0, h * 1.02);
        mist.addColorStop(0, 'rgba(190,170,190,0)');
        mist.addColorStop(0.55, 'rgba(175,160,180,0.16)');
        mist.addColorStop(1, 'rgba(150,140,165,0.30)');
        ctx.fillStyle = mist;
        ctx.fillRect(0, h * 0.80, w, h * 0.22);

        SS.vignette(ctx, w, h, 0.86);
    },

    /**
     * Один хребет. Профиль рисуется единым полигоном: сглаженная кривая
     * по заранее посчитанным высотам, залитая вертикальным градиентом.
     * Разбивка на колонки давала вертикальные полосы — склоны выглядели
     * как жалюзи, а не как камень.
     *
     * Снос считается смещением выборки с линейной интерполяцией, поэтому
     * движение плавное и без рывков.
     */
    drawRidge(s, layer, index, t, sunX, sunY) {
        const { ctx, w, h } = s;
        const H = layer.heights;
        const N = layer.cols;
        const step = w / (N - 2);

        /* Снос: смещение в узлах, медленное у дальних слоёв */
        const shift = (s.drift * layer.drift) % (N * 40);
        const shiftN = shift / 40;

        const yAt = (i) => {
            let idx = i + shiftN;
            const i0 = Math.floor(idx);
            const frac = idx - i0;
            const a = H[((i0 % N) + N) % N];
            const b = H[(((i0 + 1) % N) + N) % N];
            return (a + (b - a) * frac) * h;
        };

        const haze = layer.haze;
        const baseL = layer.light;
        const rockHue = 218 + haze * 12;

        /* Полигон: гребень слева направо, затем вниз по правому краю и
         * обратно по низу. Точки соединяем напрямую: шаг выборки мал
         * (5 px), ступенек не видно, а гребень остаётся острым — мягкие
         * кривые превращали горы в одеяло. */
        const path = new Path2D();
        path.moveTo(-step, yAt(0));

        for (let i = 0; i < N - 2; i++) {
            path.lineTo((i - 1) * step, yAt(i));
        }
        path.lineTo((N - 3) * step, yAt(N - 2));
        path.lineTo(w + step, yAt(N - 2));
        path.lineTo(w + step, h + 2);
        path.lineTo(-step, h + 2);
        path.closePath();

        /* Заливка: вертикальный градиент. Верхняя кромка светлее (её
         * достаёт солнце), низ уходит в тень долины. Яркость задана
         * по ярусам вручную: далёкие хребты бледные от дымки, ближние
         * почти чёрные — иначе слои сливаются в одно серое пятно. */
        const topY = h * layer.base - h * layer.amp;
        const grad = ctx.createLinearGradient(0, topY, 0, h);
        grad.addColorStop(0, SS.hsl(rockHue, 18 + haze * 6, Math.min(88, baseL + 24), 1));
        grad.addColorStop(0.30, SS.hsl(rockHue, 18 + haze * 6, baseL + 8, 1));
        grad.addColorStop(0.72, SS.hsl(rockHue + 4, 16, baseL * 0.68, 1));
        grad.addColorStop(1, SS.hsl(rockHue + 8, 14, Math.max(3, baseL * 0.34), 1));
        ctx.fillStyle = grad;
        ctx.fill(path);

        /* Боковой свет: правый склон ближе к солнцу. Мягкий градиент
         * слева направо, обрезанный по силуэту. */
        ctx.save();
        ctx.clip(path);
        const sideL = ctx.createLinearGradient(w * 0.16, 0, w, 0);
        sideL.addColorStop(0, SS.hsl(230, 30, 10, 0.30 * (1 - haze * 0.5)));
        sideL.addColorStop(0.55, SS.hsl(230, 25, 20, 0));
        sideL.addColorStop(1, SS.hsl(32, 60, 62, 0.30 * (1 - haze * 0.6)));
        ctx.fillStyle = sideL;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();

        /* Снег: полоса вдоль гребня, обрезанная силуэтом.
         * Альфа зависит от высоты над снеговой линией. */
        const snowLine = h * layer.snow;
        ctx.save();
        ctx.clip(path);
        const snowGrad = ctx.createLinearGradient(0, topY, 0, snowLine);
        snowGrad.addColorStop(0, SS.hsl(205, 20, 94, 0.90 * (1 - haze * 0.3)));
        snowGrad.addColorStop(0.55, SS.hsl(208, 20, 86, 0.42 * (1 - haze * 0.5)));
        snowGrad.addColorStop(1, SS.hsl(210, 18, 78, 0));
        ctx.fillStyle = snowGrad;
        ctx.fillRect(0, 0, w, snowLine);
        ctx.restore();

        /* Гребень: тонкая подсветка верхней кромки */
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < N - 2; i++) {
            const x = (i - 1) * step;
            const y = yAt(i);
            if (!started) { ctx.moveTo(x, y); started = true; }
            else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = SS.hsl(35, 55, 70, 0.05 + (1 - haze) * 0.16);
        ctx.lineWidth = 1;
        ctx.stroke();
    }
});
