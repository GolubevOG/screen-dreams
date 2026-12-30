/* Инструменты Screen Dreams.
 *
 *   node tools/shoot.mjs [id ...]     — скриншоты заставок + постеры 640×360
 *   node tools/posters.mjs [id ...]   — WebP-версии постеров для галереи (×15 легче)
 *   node tools/audit.mjs              — проверка непустых кадров и ошибок консоли
 *   node tools/lint.mjs               — структура заставок и согласованность манифеста
 *   node tools/gallery-check.mjs      — карточки, фильтры, клики в галерее
 *   node tools/jekyllify.mjs [id ...] — вшить рантайм и стили в заставки
 *   node tools/release.mjs [версия]   — дата сборки и версия в подвал галереи
 *   node tools/bench.mjs [id ...]     — время до первого кадра и FPS
 *   node tools/pages-check.mjs [ref]  — галерея и все сцены по HTTP, как на Pages
 *
 * Всё использует общий модуль tools/lib.mjs.
 *
 * Про GitHub Pages. Сайт собирает сам Pages из ветки main, но Jekyll
 * выбрасывает файлы и папки, имя которых начинается с подчёркивания. Поэтому
 * у заставки нет общих файлов: рантайм kit.js вшит в её script.js, стили
 * лежат в <style> внутри index.html. Это делает tools/jekyllify.mjs.
 */
