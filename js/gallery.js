/* Screen Dreams — галерея.
 *
 * Быстрая стартовая страница:
 *  - карточки рисуются сразу из манифеста, постер — WebP (~8 КБ вместо PNG 150 КБ),
 *    loading="lazy" + decoding="async" + явные размеры (нет сдвига вёрстки);
 *  - живая заставка в iframe монтируется только по наведению (или в режиме
 *    «Живые превью» для карточек во вьюпорте), не больше MAX_LIVE одновременно;
 *  - события делегированы на галерею, на 256 карточек нет обработчиков-замыканий;
 *  - никаких backdrop-filter: размытие под липкой панелью роняло прокрутку до 6 FPS;
 *  - панель поиска/фильтров липкая, счётчик «показано N из 256».
 */

/* SCREEN_DREAMS_BUILD_START */
const BUILD = { version: '2.5.0', date: '2026-12-31 00:16', sha: 'f620d54' };
/* SCREEN_DREAMS_BUILD_END */

const MAX_LIVE_HOVER = 2;
const MAX_LIVE_AUTO = 4;
const HOVER_DELAY = 180;

let allScreensavers = [];
let currentSort = localStorage.getItem('screenDreamsSort') || 'name-asc';
if (currentSort === 'tech') currentSort = 'category';
let searchQuery = localStorage.getItem('screenDreamsSearch') || '';
let showFavoritesOnly = localStorage.getItem('screenDreamsFavoritesOnly') === 'true';
let liveMode = localStorage.getItem('screenDreamsLive') === 'auto';
let favorites = JSON.parse(localStorage.getItem('screenDreamsFavorites') || '[]');
/* Раньше фильтр был множественным (массив категорий). Теперь одна категория. */
let activeCategory = null;
try {
    const saved = JSON.parse(localStorage.getItem('screenDreamsFilters') || '[]');
    if (Array.isArray(saved) && saved.length) activeCategory = saved[0];
} catch (e) { /* старый мусор в хранилище не мешает */ }

const CATEGORIES = ['Космос', 'Природа', 'Абстракция', 'Часы', 'Интерактив', 'Ретро', 'Код', 'Атмосфера'];

const CATEGORY_ICONS = {
    'Космос': '🌌',
    'Природа': '🌊',
    'Абстракция': '🎨',
    'Часы': '⏰',
    'Интерактив': '🔬',
    'Ретро': '🕹️',
    'Код': '💻',
    'Атмосфера': '🚶'
};

const gallery = () => document.getElementById('gallery');

/** Карточки с живым iframe: id → { frame, timer } */
const liveFrames = new Map();
let cardObserver = null;
let hoverTimer = null;
let hoveredId = null;
let filteredList = [];
/* Индекс id → сцена: раньше каждая наводка искала по массиву из 256 записей */
const sceneById = new Map();

document.addEventListener('DOMContentLoaded', async () => {
    try {
        const response = await fetch('data/screensavers.json');
        const data = await response.json();
        allScreensavers = data.screensavers;
        sceneById.clear();
        for (const s of allScreensavers) sceneById.set(s.id, s);
        const subtitle = document.getElementById('subtitle');
        if (subtitle) {
            subtitle.textContent = `${allScreensavers.length} сцен: космос, природа, абстракция, часы, игры и ретро`;
        }
        renderFilters();
        setupEventListeners();
        applyFilters();
        showBuild();
        restoreScrollPosition();
    } catch (error) {
        gallery().innerHTML = '<p style="text-align:center;padding:40px;color:#666;">Не удалось загрузить список скринсейверов</p>';
    }
});

/* ------------------------------------------------------------------ */
/* Состояние интерфейса                                                */
/* ------------------------------------------------------------------ */

function showBuild() {
    const el = document.getElementById('build');
    if (!el) return;
    el.textContent = `v${BUILD.version} · обновлено ${BUILD.date} · ${BUILD.sha}`;
    document.title = `Screen Dreams — Галерея скринсейверов (v${BUILD.version})`;
}

function restoreScrollPosition() {
    const savedScroll = localStorage.getItem('screenDreamsScrollPosition');
    if (savedScroll) {
        requestAnimationFrame(() => window.scrollTo(0, parseInt(savedScroll, 10) || 0));
    }
    updateFilterUI();
}

function saveScrollPosition() {
    try {
        localStorage.setItem('screenDreamsScrollPosition', window.scrollY);
    } catch (e) { /* приватный режим — переживём */ }
}

function renderFilters() {
    const filtersContainer = document.getElementById('filters');
    const counts = {};
    for (const s of allScreensavers) counts[s.category] = (counts[s.category] || 0) + 1;

    let html = '';
    for (const category of CATEGORIES) {
        const count = counts[category] || 0;
        if (!count) continue;
        const icon = CATEGORY_ICONS[category] || '';
        html += `<button class="filter-btn" type="button" data-category="${category}">${icon} ${category} <span class="filter-count">${count}</span></button>`;
    }
    html += `<button class="filter-favorite" type="button" id="filterFavorite">❤️ Избранное</button>`;
    html += `<button class="filter-reset" type="button" id="filterReset">Сбросить</button>`;
    filtersContainer.innerHTML = html;
}

function toggleCategory(category) {
    activeCategory = activeCategory === category ? null : category;
    updateFilterUI();
    applyFilters();
}

function toggleFavoritesFilter() {
    showFavoritesOnly = !showFavoritesOnly;
    localStorage.setItem('screenDreamsFavoritesOnly', showFavoritesOnly);
    updateFilterUI();
    applyFilters();
}

function resetFilters() {
    activeCategory = null;
    showFavoritesOnly = false;
    searchQuery = '';
    const search = document.getElementById('search');
    if (search) search.value = '';
    localStorage.setItem('screenDreamsFavoritesOnly', 'false');
    localStorage.setItem('screenDreamsSearch', '');
    updateFilterUI();
    applyFilters();
}

function updateFilterUI() {
    const filters = document.getElementById('filters');
    if (!filters) return;
    filters.querySelectorAll('.filter-btn').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.category === activeCategory);
    });
    const fav = document.getElementById('filterFavorite');
    if (fav) fav.classList.toggle('active', showFavoritesOnly);
    const reset = document.getElementById('filterReset');
    if (reset) reset.classList.toggle('visible', !!(activeCategory || showFavoritesOnly || searchQuery));
    try {
        localStorage.setItem('screenDreamsFilters', JSON.stringify(activeCategory ? [activeCategory] : []));
    } catch (e) { /* тихо */ }
}

function toggleFavorite(id) {
    const index = favorites.indexOf(id);
    if (index > -1) favorites.splice(index, 1);
    else favorites.push(id);
    localStorage.setItem('screenDreamsFavorites', JSON.stringify(favorites));
    updateFavoriteButtons();
}

function updateFavoriteButtons() {
    const favSet = new Set(favorites);
    document.querySelectorAll('.favorite-btn').forEach((btn) => {
        const isFavorite = favSet.has(btn.dataset.id);
        btn.classList.toggle('active', isFavorite);
        btn.textContent = isFavorite ? '❤️' : '🤍';
        btn.title = isFavorite ? 'Убрать из избранного' : 'В избранное';
    });
}

function setupEventListeners() {
    const searchInput = document.getElementById('search');
    searchInput.value = searchQuery;
    let searchTimeout;
    searchInput.addEventListener('input', (e) => {
        clearTimeout(searchTimeout);
        searchTimeout = setTimeout(() => {
            searchQuery = e.target.value;
            localStorage.setItem('screenDreamsSearch', searchQuery);
            updateFilterUI();
            applyFilters();
        }, 150);
    });

    const sortSelect = document.getElementById('sort');
    sortSelect.value = currentSort;
    sortSelect.addEventListener('change', (e) => {
        currentSort = e.target.value;
        localStorage.setItem('screenDreamsSort', currentSort);
        applyFilters();
    });

    document.getElementById('randomBtn').addEventListener('click', openRandom);

    const liveBtn = document.getElementById('liveBtn');
    if (liveBtn) {
        liveBtn.classList.toggle('active', liveMode);
        liveBtn.addEventListener('click', toggleLiveMode);
    }

    const filters = document.getElementById('filters');
    filters.addEventListener('click', (e) => {
        const cat = e.target.closest('.filter-btn');
        if (cat) return toggleCategory(cat.dataset.category);
        if (e.target.closest('#filterFavorite')) return toggleFavoritesFilter();
        if (e.target.closest('#filterReset')) return resetFilters();
    });

    const grid = gallery();
    grid.addEventListener('click', (e) => {
        const fav = e.target.closest('.favorite-btn');
        if (fav) {
            e.stopPropagation();
            return toggleFavorite(fav.dataset.id);
        }
        const card = e.target.closest('.card');
        if (card) openCard(card.dataset.screensaver);
    });

    grid.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        const card = e.target.closest('.card');
        if (!card) return;
        e.preventDefault();
        openCard(card.dataset.screensaver);
    });

    /* Живое превью по наведению: наводим — через 180 мс монтируем iframe,
     * уводим — снимаем. На сенсорных экранах hover не работает и не нужен. */
    const hoverCapable = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    if (hoverCapable) {
        grid.addEventListener('mouseover', (e) => {
            const card = e.target.closest('.card');
            const id = card ? card.dataset.screensaver : null;
            if (id === hoveredId) return;
            hoveredId = id;
            clearHoverTimers();
            if (!id) return;
            if (liveFrames.has(id)) return;
            hoverTimer = setTimeout(() => mountPreview(id, 'hover'), HOVER_DELAY);
        });
        grid.addEventListener('mouseleave', () => {
            hoveredId = null;
            clearHoverTimers();
        });
        grid.addEventListener('focusin', (e) => {
            const card = e.target.closest('.card');
            if (card) mountPreview(card.dataset.screensaver, 'hover');
        });
        grid.addEventListener('focusout', (e) => {
            const card = e.target.closest('.card');
            if (card) unmountPreview(card.dataset.screensaver);
        });
    }

    /* Ошибка загрузки постера не всплывает — ловим на фазе перехвата */
    grid.addEventListener(
        'error',
        (e) => {
            const img = e.target;
            if (img && img.classList && img.classList.contains('card__poster')) {
                img.classList.add('is-missing');
            }
        },
        true
    );

    /* Клавиши: «/» — в поиск, Escape — очистить */
    document.addEventListener('keydown', (e) => {
        const tag = (e.target.tagName || '').toLowerCase();
        const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
        if (e.key === '/' && !typing) {
            e.preventDefault();
            searchInput.focus();
            searchInput.select();
        } else if (e.key === 'Escape' && e.target === searchInput && searchInput.value) {
            searchInput.value = '';
            searchQuery = '';
            localStorage.setItem('screenDreamsSearch', '');
            updateFilterUI();
            applyFilters();
        }
    });
}

function clearHoverTimers() {
    clearTimeout(hoverTimer);
    hoverTimer = null;
    if (!liveMode) {
        /* Снимаем чужие hover-превью сразу: раньше один общий leaveTimer
         * перезаписывался и старые iframe оставались работать в фоне. */
        for (const [id, entry] of [...liveFrames]) {
            if (entry.kind === 'hover' && id !== hoveredId) unmountPreview(id);
        }
        while (liveFrames.size > MAX_LIVE_HOVER) {
            const [oldestId] = liveFrames.keys();
            if (oldestId === hoveredId) break;
            unmountPreview(oldestId);
        }
    }
}

function openCard(id) {
    const s = sceneById.get(id);
    if (!s) return;
    saveScrollPosition();
    /* GPU-сцена без WebGPU в браузере: не блокируем, но предупреждаем
     * один раз, что откроется упрощённый Canvas 2D-режим. */
    if (s.technology === 'webgpu' && !hasWebGPU() && !sessionStorage.getItem('sdGpuWarned')) {
        try { sessionStorage.setItem('sdGpuWarned', '1'); } catch (e) { /* приватный режим */ }
        const go = window.confirm(
            '«' + s.name + '» — тяжёлая сцена на WebGPU.\n' +
            'В вашем браузере WebGPU недоступен (нет видеокарты, адаптер отключён или браузер старый).\n' +
            'Сцена откроется в упрощённом режиме Canvas 2D.\n\n' +
            'Открыть всё равно?'
        );
        if (!go) return;
    }
    window.location.href = s.path;
}

/** Есть ли в браузере WebGPU как минимум с одним адаптером. */
function hasWebGPU() {
    return !!(navigator.gpu && !gpuAdapterMissing);
}

let gpuAdapterMissing = false;
if (navigator.gpu && navigator.gpu.requestAdapter) {
    navigator.gpu.requestAdapter().then(
        (adapter) => { if (!adapter) gpuAdapterMissing = true; },
        () => { gpuAdapterMissing = true; }
    );
}

function openRandom() {
    const pool = filteredList.length ? filteredList : allScreensavers;
    if (!pool.length) return;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    window.location.href = pick.path;
}

function toggleLiveMode() {
    liveMode = !liveMode;
    localStorage.setItem('screenDreamsLive', liveMode ? 'auto' : 'hover');
    const btn = document.getElementById('liveBtn');
    if (btn) btn.classList.toggle('active', liveMode);
    setupLiveObserver();
}

/* ------------------------------------------------------------------ */
/* Фильтр и сортировка                                                 */
/* ------------------------------------------------------------------ */

function applyFilters() {
    let filtered = allScreensavers;

    if (showFavoritesOnly) {
        const favSet = new Set(favorites);
        filtered = filtered.filter((s) => favSet.has(s.id));
    }
    if (activeCategory) {
        filtered = filtered.filter((s) => s.category === activeCategory);
    }
    if (searchQuery) {
        const query = searchQuery.trim().toLowerCase();
        if (query) {
            filtered = filtered.filter(
                (s) =>
                    s.name.toLowerCase().includes(query) ||
                    s.description.toLowerCase().includes(query) ||
                    s.tags.some((tag) => tag.toLowerCase().includes(query))
            );
        }
    }

    filtered = sortScreensavers(filtered);
    filteredList = filtered;
    renderGallery(filtered);
    const counter = document.getElementById('count');
    if (counter) {
        counter.textContent =
            filtered.length === allScreensavers.length
                ? `${allScreensavers.length} сцен`
                : `${filtered.length} из ${allScreensavers.length}`;
    }
    updateFilterUI();
}

function sortScreensavers(screensavers) {
    const sorted = [...screensavers];
    const byName = (a, b) => a.name.localeCompare(b.name, 'ru');
    switch (currentSort) {
        case 'name-desc':
            return sorted.sort((a, b) => byName(b, a));
        case 'category':
            return sorted.sort((a, b) => a.category.localeCompare(b.category, 'ru') || byName(a, b));
        case 'name-asc':
        default:
            return sorted.sort(byName);
    }
}

/* ------------------------------------------------------------------ */
/* Рендер галереи                                                      */
/* ------------------------------------------------------------------ */

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ESC[c]);

function createCardHTML(screensaver, favSet) {
    const id = escapeHtml(screensaver.id);
    const name = escapeHtml(screensaver.name);
    const isFavorite = favSet.has(screensaver.id);
    const isGPU = screensaver.technology === 'webgpu';
    /* Пометка «нужна видеокарта»: без WebGPU сцена всё равно откроется,
     * но в упрощённом Canvas 2D-режиме — честно предупреждаем. */
    const gpuBadge = isGPU
        ? `<span class="card__gpu" title="Тяжёлая сцена на WebGPU: для полной версии нужна видеокарта и браузер с WebGPU. Без неё откроется упрощённый режим.">⚡ GPU</span>`
        : '';
    const tags = screensaver.tags
        .slice(0, 4)
        .map((tag) => `<span class="card__tag">${escapeHtml(tag)}</span>`)
        .join('');
    const poster = screensaver.preview
        ? `<img class="card__poster" src="${escapeHtml(screensaver.preview)}" alt="" width="640" height="360" loading="lazy" decoding="async">`
        : `<img class="card__poster is-missing" alt="" width="640" height="360">`;

    return `
        <article class="card" data-screensaver="${id}" tabindex="0" role="link" aria-label="${name}">
            <div class="card__preview" id="preview-${id}">
                ${poster}
                <span class="card__category">${escapeHtml(screensaver.category)}</span>
                <button class="favorite-btn ${isFavorite ? 'active' : ''}" type="button" data-id="${id}" title="${isFavorite ? 'Убрать из избранного' : 'В избранное'}" aria-label="В избранное">${isFavorite ? '❤️' : '🤍'}</button>
            </div>
            <div class="card__info">
                <h2 class="card__name">${name}${gpuBadge}</h2>
                <p class="card__description">${escapeHtml(screensaver.description)}</p>
                <div class="card__tags">${tags}</div>
            </div>
        </article>`;
}

function renderGallery(screensavers) {
    destroyAllFrames();
    hoveredId = null;
    const grid = gallery();

    if (screensavers.length === 0) {
        grid.innerHTML = '<p class="empty">Ничего не найдено — попробуй другой запрос или сбрось фильтры.</p>';
        setupLiveObserver();
        return;
    }

    const favSet = new Set(favorites);
    let html = '';
    for (const s of screensavers) html += createCardHTML(s, favSet);
    grid.innerHTML = html;
    setupLiveObserver();
}

/* ------------------------------------------------------------------ */
/* Управление живыми iframe                                            */
/* ------------------------------------------------------------------ */

function setupLiveObserver() {
    if (cardObserver) {
        cardObserver.disconnect();
        cardObserver = null;
    }
    if (!liveMode) {
        /* Вышли из режима «живые»: снимаем автоматические превью, оставляем hover */
        for (const [id, entry] of [...liveFrames]) {
            if (entry.kind === 'auto') unmountPreview(id);
        }
        return;
    }
    if (!('IntersectionObserver' in window)) return;
    const grid = gallery();
    cardObserver = new IntersectionObserver(
        (entries) => {
            for (const entry of entries) {
                const id = entry.target.getAttribute('data-screensaver');
                if (entry.isIntersecting) mountPreview(id, 'auto');
                else if ((liveFrames.get(id) || {}).kind === 'auto') unmountPreview(id);
            }
        },
        { root: null, rootMargin: '120px', threshold: 0.01 }
    );
    grid.querySelectorAll('.card').forEach((card) => cardObserver.observe(card));
}

function mountPreview(id, kind) {
    if (liveFrames.has(id)) {
        const entry = liveFrames.get(id);
        /* hover поверх auto повышаем в приоритете, чтобы не снять при уходе */
        if (kind === 'hover') entry.kind = 'hover';
        return;
    }

    const screensaver = sceneById.get(id);
    const container = document.getElementById(`preview-${id}`);
    if (!screensaver || !container) return;

    const limit = liveMode ? MAX_LIVE_AUTO : MAX_LIVE_HOVER;
    while (liveFrames.size >= limit) {
        /* Жертву ищем по приоритету: hover поверх auto, auto — самый старый */
        let victimId = null;
        if (kind === 'auto') {
            for (const [fid, entry] of liveFrames) {
                if (entry.kind === 'auto') { victimId = fid; break; }
            }
            if (victimId === null) return; /* все слоты заняты hover — новое auto не ставим */
        } else {
            for (const [fid, entry] of liveFrames) {
                if (entry.kind === 'hover' && fid !== hoveredId) { victimId = fid; break; }
            }
            if (victimId === null) return; /* свободных слотов под hover нет */
        }
        unmountPreview(victimId);
    }

    const iframe = document.createElement('iframe');
    iframe.src = `${screensaver.path}index.html?preview=1`;
    iframe.className = 'card__frame';
    /* Никакого loading="lazy" у iframe: он монтируется только когда нужен,
     * а ленивая загрузка откладывала старт сцены (пустой кадр при наведении).
     * pointer-events: none — клики уходят карточке. */
    iframe.setAttribute('tabindex', '-1');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('scrolling', 'no');
    iframe.title = '';

    iframe.addEventListener(
        'load',
        () => {
            if (!liveFrames.has(id)) return;
            iframe.classList.add('is-ready');
            container.classList.add('is-playing');
            const poster = container.querySelector('.card__poster');
            if (poster) poster.classList.add('is-hidden');
        },
        { once: true }
    );

    container.appendChild(iframe);
    container.classList.add('is-live');
    liveFrames.set(id, { frame: iframe, kind });
}

function unmountPreview(id) {
    const entry = liveFrames.get(id);
    if (!entry) return;
    entry.frame.remove();
    liveFrames.delete(id);

    const container = document.getElementById(`preview-${id}`);
    if (container) {
        container.classList.remove('is-live', 'is-playing');
        const poster = container.querySelector('.card__poster');
        if (poster) poster.classList.remove('is-hidden');
    }
}

function destroyAllFrames() {
    for (const [id, entry] of [...liveFrames]) {
        entry.frame.remove();
        liveFrames.delete(id);
    }
}

/* При уходе со страницы — гасим все сцены */
window.addEventListener('pagehide', destroyAllFrames);
