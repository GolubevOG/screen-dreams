/* Инструменты Screen Dreams.
 *
 *   node tools/shoot.mjs [id ...]     — скриншоты заставок + постеры 640×360
 *   node tools/audit.mjs              — проверка непустых кадров и ошибок консоли
 *   node tools/lint.mjs               — структура заставок и согласованность манифеста
 *   node tools/gallery-check.mjs      — карточки, фильтры, клики в галерее
 *   node tools/pages-check.mjs [ref]  — галерея и все сцены по HTTP из git-архива коммита
 *   node tools/deploy.mjs [--dry]     — сборка сайта (общий рантайм внутрь сцен) и выкладка
 *   node tools/site-check.mjs <папка> — проверка собранного сайта по HTTP
 *
 * Всё использует общий модуль tools/lib.mjs.
 *
 * Почему есть сборка. GitHub Pages в режиме «Deploy from a branch» прогоняет
 * ветку через Jekyll, а он выкидывает файлы и папки, начинающиеся с «_».
 * На этом держатся screensavers/_shared/kit.js и base.css — с ними пропадала
 * любая заставка. Поэтому сайт собирается (npm run deploy) и уезжает в ветку
 * gh-pages, которую Pages раздаёт без Jekyll.
 */
