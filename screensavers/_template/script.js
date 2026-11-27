/* Шаблон заставки.
 *
 * Скопируй папку _template в screensavers/<id>/, поменяй заголовок в
 * index.html и напиши свою сцену. Рантайм (DPR, цикл кадров, авто-пауза,
 * ?preview=1, контролы, Escape) уже вшит в начало этого файла: его
 * отбивает метка kit.js, ниже идёт только код сцены.
 */
SS.start({
    title: 'Скринсейвер',

    /** Вызывается при старте и при каждом изменении размера окна. */
    init(s) {
        s.random = SS.rng(1234);
        // Тяжёлые аллокации (буферы, offscreen-слои) — здесь, не в frame.
    },

    /** Каждый кадр. s.t — секунды, s.dt — шаг времени. */
    frame(s) {
        const { ctx, w, h, t } = s;

        // Фон: не плоский чёрный, а мягкий градиент.
        const bg = ctx.createRadialGradient(w * 0.5, h * 0.45, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.8);
        bg.addColorStop(0, '#101828');
        bg.addColorStop(1, '#03040a');
        ctx.fillStyle = bg;
        ctx.fillRect(0, 0, w, h);

        // Сцена.
        ctx.fillStyle = SS.hsl(200, 80, 60, 1);
        ctx.beginPath();
        ctx.arc(w * 0.5 + Math.sin(t) * w * 0.2, h * 0.5, h * 0.08, 0, SS.TAU);
        ctx.fill();

        SS.vignette(ctx, w, h, 0.8);
    }
});
