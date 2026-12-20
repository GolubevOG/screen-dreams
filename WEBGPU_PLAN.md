# План работ: WebGPU для Screen Dreams

Дата: 2026-12-21. Цель: заменить тяжёлые сцены на WebGPU и добавить 30 новых GPU-сцен.
Принцип: ноль зависимостей (только нативный API браузера), обратная совместимость
через fallback на Canvas 2D, коммит после каждой сцены.

## Базовый замер (2026-12-21, 1280×720, headless Chromium)

| Сцена | FPS | Кадр, мс | Топ операций |
|---|---|---|---|
| galaxy | 36 | 13.6 | fill 277мс, createRadialGradient 39мс, putImageData 31мс |
| boids | 60 | 2.2 | fill 100мс |
| flowfield | 61 | 4.7 | stroke 263мс |
| fireflies | 61 | 2.7 | fill 127мс |
| emberfield | 61 | 0.9 | fill 40мс |

Вывод: реально тяжёлая — `galaxy` (36 fps). Полный прогон каталога идёт в фоне
для подтверждения списка.

## Этап 1. Инфраструктура (коммит 1)

- [ ] `_shared/webgpu.js` — GPU-модуль: adapter/device/context, палитра WGSL-чанков,
      буфер частиц, fullscreen-треугольник, pipeline helper. Чистый JS, без зависимостей.
- [ ] `tools/jekyllify.mjs` — вшивать webgpu.js после kit.js, если сцена его引用ит.
- [ ] Контракт: сцена объявляет `gpu: true`, получает `s.gpu` — объект с device,
      плейсхолдер-рендером и утилитами. Fallback: если WebGPU нет — сцена работает
      на старом коде (проверка `SS.hasGPU()`).

## Этап 2. Миграция тяжёлых сцен (коммит на каждую)

Итог полного прогона fps.mjs (226 сцен, ниже 40 fps — 4):

| Сцена | FPS | Кадр, мс | Топ операций |
|---|---|---|---|
| ocean | 20 | 26.3 | putImageData — попиксельная генерация волн на CPU |
| voronoi | 22 | 21.1 | putImageData — вычисление клеток на CPU |
| pixelgarden | 25 | 19.5 | fillRect 736мс — рост растений полосами |
| galaxy | 38 | 12.6 | fill 289мс, createRadialGradient 39мс, putImageData 30мс |
| lava | 41 | 12.2 | putImageData — метаболы на CPU |
| blackhole | 42 | 11.4 | fill 430мс |
| forest | 42 | 11.6 | fill 168мс |
| deepfield | 46 | 8.3 | drawImage 752мс |
| pulsar | 50 | 8.9 | fill 662мс |
| eclipse | 50 | 6.8 | fill 437мс |

План миграции (по возрастанию FPS, все — putImageData/fill-проблемы, то есть
кандидаты на compute shader):

- [ ] `ocean` — 20 fps: генерация волн через compute shader, отрисовка инстансами
- [ ] `voronoi` — 22 fps: клеточный шум в compute shader
- [ ] `pixelgarden` — 25 fps: рост растений в compute + instancing
- [ ] `galaxy` — 38 fps: звёздная пыль и ядро на GPU (см. этапы 1-3)
- [ ] `lava` — 41 fps: метаболы на compute shader
- [ ] `blackhole` — 42 fps: диск и линзирование в fragment shader

## Этап 3. Тридцать новых GPU-сцен (коммит на каждую)

Категории и описание — в `tools/manifest.mjs` (словарь META), каждое описание
проверяется lint.mjs на уникальность. Сцены подобраны так, чтобы показывать
сильные стороны WebGPU: compute-симуляции, инстансинг, полноэкранные шейдеры,
аддитивный блендинг.

Список (30):

### Космос (6)
1. `nebulacore` — ядро туманности: объёмный raymarching облаков на GPU
2. `starsim` — N-body симуляция 50 000 звёзд, compute shader
3. `accretion` — аккреционный диск: частицы по кеплеровским орбитам
4. `cosmicweb` —Large-scale структура вселенной: нити галактик
5. `pulsarwind` — импульсы нейтронной звезды, расходящиеся волны
6. `eventhorizon` — гравитационное линзирование в шейдере

### Природа (6)
7. `murmuration` — 5 000 птиц, полный boids на compute shader
8. `schooloffish` — рыба: boids + подводный свет, 3 000 особей
9. `swarm` — рой светляков с фазовой синхронизацией (curve of Kuramoto)
10. `rainstorm` — 100 000 капель дождя, instancing
11. `auroraborealis` — аврора: шейдерная занавеска с fbm-шумом
12. `undercurrent` — подводные течения: частицы в векторном поле

### Абстракция (8)
13. `reaction` — реакция-диффузия (серый-скоринг) на compute shader
14. `clustering` — кластеризация частиц, фазовые переходы
15. `strangeattr` — странный аттрактор (Лоренц, Россслер) в 3D
16. `phasediff` — фазовые поля и домены
17. `diffusion` — аналоговая диффузия текста (diffusion-limited aggregation)
18. `wavesim` — волновой симулятор: интерференция на сетке
19. `particleswarm` — оптимизация роем (particle swarm) как визуализация
20. `hypnospace` — туннель из инстансированных колец

### Ретро/Код (4)
21. `vectorspace` — векторная графика в духе Tempest (линзованный туннель)
22. `plasmacloud` — классическая плазма на fragment-шейдере, 4K-ready
23. `demoscreen` — demoscene-스타ль: raster bars + sine scrollers
24. `matrixrain` — цифровой дождь на GPU: 50 000 символов

### Атмосфера (6)
25. `citylights` — ночной город из 20 000 окон-инстансов
26. `snowglobe` — снежинки в колбе: физика на compute + блики
27. `fireworks` — фейерверк: 10 000 искр с гравитацией и затуханием
28. `dustmotes` — пылинки в луче света: объёмный свет
29. `lanternfestival` — фестивальные фонарики, восходящие инстансы
30. `starlitsea` — звёздное небо над морем: отражения в шейдере

## Этап 4. Приёмка (коммит финальный)

- [ ] `node tools/lint.mjs` — чисто
- [ ] `node tools/fps.mjs <все новые>` — не ниже 56
- [ ] `node tools/manifest.mjs` — манифест пересобран
- [ ] `node tools/shoot.mjs --posters` — постеры для галереи
- [ ] Обновить README: раздел про WebGPU

## Риски

| Риск | Митигация |
|---|---|
| Headless Chromium без GPU в CI | Fallback на Canvas 2D, замер на реальной GPU локально |
| Сложность отладки WGSL | Пилот на galaxy до раскатки на остальные |
| Разные GPU у пользователей | Тон комплиации один, адаптер выбирается сам |