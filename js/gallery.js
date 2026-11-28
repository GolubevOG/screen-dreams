/* Screen Dreams — галерея.
 *
 * Превью карточек — это настоящие заставки в iframe с ?preview=1,
 * поэтому карточка всегда показывает ровно то, что откроется по клику.
 *
 * Экономия ресурсов:
 *  - пока карточка не попала в вьюпорт, виден только постер (PNG);
 *  - одновременно живых iframe не больше MAX_LIVE (8);
 *  - ушедшая из вьюпорта карточка заменяется постером, iframe уничтожается.
 */

/* SCREEN_DREAMS_BUILD_START */
const BUILD = { version: '2.2.0', date: '2026-11-29 00:50', sha: '2b0c6d3' };
/* SCREEN_DREAMS_BUILD_END */

const MAX_LIVE = 8;

let allScreensavers = [];
let activeFilters = new Set(JSON.parse(localStorage.getItem('screenDreamsFilters') || '[]'));
let currentSort = localStorage.getItem('screenDreamsSort') || 'name-asc';
// Старое значение «по технологии» больше не существует — переводим на категорию
if (currentSort === 'tech') currentSort = 'category';
let searchQuery = localStorage.getItem('screenDreamsSearch') || '';
let showFavoritesOnly = localStorage.getItem('screenDreamsFavoritesOnly') === 'true';
let favorites = JSON.parse(localStorage.getItem('screenDreamsFavorites') || '[]');

let tooltip = null;
let cardObserver = null;

/** Карточки с живым iframe: id → iframe. Порядок = очерёдность появления. */
const liveFrames = new Map();

/* Категории берём из поля category в манифесте.
 * Раньше фильтр угадывал раздел по тегам — новые заставки из-за этого
 * не попадали ни в один фильтр. */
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

document.addEventListener('DOMContentLoaded', async () => {
    const gallery = document.getElementById('gallery');

    try {
        const response = await fetch('data/screensavers.json');
        const data = await response.json();
        allScreensavers = data.screensavers;
        const subtitle = document.getElementById('subtitle');
        if (subtitle) {
            subtitle.textContent = `${allScreensavers.length} сцен: космос, природа, абстракция, часы, игры и ретро`;
        }
        renderFilters();
        renderGallery(allScreensavers);
        setupEventListeners();
        showBuild();
        restoreScrollPosition();
    } catch (error) {
        gallery.innerHTML = '<p style="text-align:center;padding:40px;color:#666;">Не удалось загрузить список скринсейверов</p>';
    }
});

/* ------------------------------------------------------------------ */
/* Состояние интерфейса                                                */
/* ------------------------------------------------------------------ */

/** Версия и дата сборки в подвале: видно, какая сборка на сайте. */
function showBuild() {
    const el = document.getElementById('build');
    if (!el) return;
    el.textContent = `v${BUILD.version} · обновлено ${BUILD.date} · ${BUILD.sha}`;
    document.title = `Screen Dreams — Галерея скринсейверов (v${BUILD.version})`;
}

function restoreScrollPosition() {
    const savedScroll = localStorage.getItem('screenDreamsScrollPosition');
    if (savedScroll) {
        setTimeout(() => window.scrollTo(0, parseInt(savedScroll, 10)), 100);
    }
    updateFilterUI();
}

function saveScrollPosition() {
    localStorage.setItem('screenDreamsScrollPosition', window.scrollY);
}

function renderFilters() {
    const filtersContainer = document.getElementById('filters');

    const categoryCounts = {};
    CATEGORIES.forEach((category) => {
        const count = allScreensavers.filter((s) => s.category === category).length;
        if (count > 0) categoryCounts[category] = count;
    });

    let html = '';
    Object.entries(categoryCounts).forEach(([category, count]) => {
        const icon = CATEGORY_ICONS[category] || '';
        html += `<button class="filter-btn" data-category="${category}">${icon} ${category} <span class="filter-count">${count}</span></button>`;
    });

    html += `<button class="filter-reset" id="filterReset">Сбросить</button>`;
    html += `<button class="filter-favorite ${showFavoritesOnly ? 'active' : ''}" id="filterFavorite">❤️ Избранное</button>`;

    filtersContainer.innerHTML = html;

    filtersContainer.querySelectorAll('.filter-btn').forEach((btn) => {
        btn.addEventListener('click', () => toggleFilter(btn.dataset.category));
    });

    document.getElementById('filterReset').addEventListener('click', resetFilters);
    document.getElementById('filterFavorite').addEventListener('click', toggleFavoritesFilter);
    updateFilterUI();
}

function toggleFavorite(id) {
    const index = favorites.indexOf(id);
    if (index > -1) favorites.splice(index, 1);
    else favorites.push(id);
    localStorage.setItem('screenDreamsFavorites', JSON.stringify(favorites));
    updateFavoriteButtons();
}

function updateFavoriteButtons() {
    document.querySelectorAll('.favorite-btn').forEach((btn) => {
        const id = btn.dataset.id;
        const isFavorite = favorites.includes(id);
        btn.classList.toggle('active', isFavorite);
        btn.textContent = isFavorite ? '❤️' : '🤍';
    });
    const favFilter = document.getElementById('filterFavorite');
    if (favFilter) favFilter.classList.toggle('active', showFavoritesOnly);
}

function toggleFavoritesFilter() {
    showFavoritesOnly = !showFavoritesOnly;
    localStorage.setItem('screenDreamsFavoritesOnly', showFavoritesOnly);
    updateFilterUI();
    applyFilters();
}

function showTooltip(e, text) {
    hideTooltip();
    tooltip = document.createElement('div');
    tooltip.className = 'tooltip';
    tooltip.textContent = text;
    document.body.appendChild(tooltip);

    const rect = e.target.getBoundingClientRect();
    let x = rect.left;
    let y = rect.bottom + 8;

    if (x + 250 > window.innerWidth) x = window.innerWidth - 260;
    if (y + 60 > window.innerHeight) y = rect.top - 60;

    tooltip.style.left = x + 'px';
    tooltip.style.top = y + 'px';
    requestAnimationFrame(() => tooltip.classList.add('visible'));
}

function hideTooltip() {
    if (tooltip) {
        tooltip.remove();
        tooltip = null;
    }
}

function toggleFilter(tag) {
    if (activeFilters.has(tag)) activeFilters.delete(tag);
    else activeFilters.add(tag);
    localStorage.setItem('screenDreamsFilters', JSON.stringify([...activeFilters]));
    updateFilterUI();
    applyFilters();
}

function resetFilters() {
    activeFilters.clear();
    updateFilterUI();
    applyFilters();
}

function updateFilterUI() {
    document.querySelectorAll('.filter-btn').forEach((btn) => {
        btn.classList.toggle('active', activeFilters.has(btn.dataset.category));
    });
    const filterFavorite = document.getElementById('filterFavorite');
    if (filterFavorite) filterFavorite.classList.toggle('active', showFavoritesOnly);
    const filterReset = document.getElementById('filterReset');
    if (filterReset) filterReset.classList.toggle('visible', activeFilters.size > 0);
}

function applyFilters() {
    let filtered = allScreensavers;

    if (showFavoritesOnly) {
        filtered = filtered.filter((s) => favorites.includes(s.id));
    }

    if (activeFilters.size > 0) {
        filtered = filtered.filter((s) => activeFilters.has(s.category));
    }

    if (searchQuery) {
        const query = searchQuery.toLowerCase();
        filtered = filtered.filter(
            (s) =>
                s.name.toLowerCase().includes(query) ||
                s.description.toLowerCase().includes(query) ||
                s.tags.some((tag) => tag.toLowerCase().includes(query))
        );
    }

    filtered = sortScreensavers(filtered);
    renderGallery(filtered);
}

function sortScreensavers(screensavers) {
    const sorted = [...screensavers];
    switch (currentSort) {
        case 'name-asc':
            return sorted.sort((a, b) => a.name.localeCompare(b.name));
        case 'name-desc':
            return sorted.sort((a, b) => b.name.localeCompare(a.name));
        case 'category':
            return sorted.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
        default:
            return sorted;
    }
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
            applyFilters();
        }, 300);
    });

    const sortSelect = document.getElementById('sort');
    sortSelect.value = currentSort;
    sortSelect.addEventListener('change', (e) => {
        currentSort = e.target.value;
        localStorage.setItem('screenDreamsSort', currentSort);
        applyFilters();
    });

    document.getElementById('randomBtn').addEventListener('click', openRandom);
}

function openRandom() {
    const pool = allScreensavers.length ? allScreensavers : [{ path: 'screensavers/matrix/' }];
    const randomIndex = Math.floor(Math.random() * pool.length);
    window.location.href = pool[randomIndex].path;
}

/* ------------------------------------------------------------------ */
/* Рендер галереи                                                      */
/* ------------------------------------------------------------------ */

function renderGallery(screensavers) {
    const gallery = document.getElementById('gallery');

    destroyAllFrames();
    gallery.innerHTML = '';

    if (screensavers.length === 0) {
        gallery.innerHTML = '<p style="text-align:center;padding:40px;color:#666;">Ничего не найдено</p>';
        return;
    }

    const fragment = document.createDocumentFragment();
    screensavers.forEach((s) => fragment.appendChild(createCard(s)));
    gallery.appendChild(fragment);

    if ('IntersectionObserver' in window) setupLazyLoading();
    else screensavers.forEach((s) => mountPreview(s.id));
}

function createCard(screensaver) {
    const card = document.createElement('div');
    card.className = 'card';
    card.setAttribute('data-screensaver', screensaver.id);

    const isFavorite = favorites.includes(screensaver.id);
    const tagsHTML = screensaver.tags.map((tag) => `<span class="card__tag">${tag}</span>`).join('');
    // Постера может не быть — тогда сразу рисуем градиентную заглушку
    const posterTag = screensaver.preview
        ? `<img class="card__poster" src="${screensaver.preview}" alt="${screensaver.name}" loading="lazy" decoding="async">`
        : `<img class="card__poster is-missing" alt="${screensaver.name}">`;

    card.innerHTML = `
        <div class="card__preview" id="preview-${screensaver.id}">
            ${posterTag}
            <span class="card__category">${screensaver.category}</span>
            <button class="favorite-btn ${isFavorite ? 'active' : ''}" data-id="${screensaver.id}" title="В избранное">${isFavorite ? '❤️' : '🤍'}</button>
        </div>
        <div class="card__info">
            <h2 class="card__name" data-tooltip="${screensaver.description}">${screensaver.name}</h2>
            <p class="card__description">${screensaver.description}</p>
            <div class="card__tags">${tagsHTML}</div>
        </div>
    `;

    card.querySelector('.favorite-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        toggleFavorite(screensaver.id);
    });

    // Постер — картинка-заглушка, пока сцена не загрузилась.
    // Если файла нет, карточка не должна показывать битую картинку.
    const poster = card.querySelector('.card__poster');
    poster.addEventListener('error', () => {
        poster.removeAttribute('src');
        poster.classList.add('is-missing');
    });
    card.addEventListener('click', (e) => {
        if (e.target.closest('.favorite-btn')) return;
        saveScrollPosition();
        window.location.href = screensaver.path;
    });

    const nameEl = card.querySelector('.card__name');
    nameEl.addEventListener('mouseenter', (e) => showTooltip(e, screensaver.description));
    nameEl.addEventListener('mouseleave', hideTooltip);

    // Клик по постеру — сразу в полный экран заставки
    return card;
}

function setupLazyLoading() {
    if (cardObserver) cardObserver.disconnect();

    cardObserver = new IntersectionObserver(
        (entries) => {
            entries.forEach((entry) => {
                const id = entry.target.getAttribute('data-screensaver');
                if (entry.isIntersecting) mountPreview(id);
                else unmountPreview(id);
            });
        },
        { root: null, rootMargin: '240px', threshold: 0.01 }
    );

    document.querySelectorAll('.card').forEach((card) => cardObserver.observe(card));
}

/* ------------------------------------------------------------------ */
/* Управление живыми iframe                                            */
/* ------------------------------------------------------------------ */

function mountPreview(id) {
    if (liveFrames.has(id)) {
        // Обновляем очерёдность — эта карточка снова на экране
        const frame = liveFrames.get(id);
        liveFrames.delete(id);
        liveFrames.set(id, frame);
        return;
    }

    const screensaver = allScreensavers.find((s) => s.id === id);
    const container = document.getElementById(`preview-${id}`);
    if (!screensaver || !container) return;

    // Лимит живых сцен: выгружаем самую давнюю
    while (liveFrames.size >= MAX_LIVE) {
        const oldestId = liveFrames.keys().next().value;
        unmountPreview(oldestId);
    }

    const iframe = document.createElement('iframe');
    iframe.src = `${screensaver.path}index.html?preview=1`;
    iframe.className = 'card__frame';
    iframe.setAttribute('loading', 'lazy');
    iframe.setAttribute('tabindex', '-1');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('scrolling', 'no');

    // Показываем iframe только после загрузки, чтобы не было белой вспышки
    iframe.addEventListener(
        'load',
        () => {
            iframe.classList.add('is-ready');
            const poster = container.querySelector('.card__poster');
            if (poster) poster.classList.add('is-hidden');
        },
        { once: true }
    );

    container.appendChild(iframe);
    liveFrames.set(id, iframe);
}

function unmountPreview(id) {
    const frame = liveFrames.get(id);
    if (!frame) return;
    frame.remove();
    liveFrames.delete(id);

    const container = document.getElementById(`preview-${id}`);
    const poster = container && container.querySelector('.card__poster');
    if (poster) poster.classList.remove('is-hidden');
}

function destroyAllFrames() {
    liveFrames.forEach((frame) => frame.remove());
    liveFrames.clear();
}

/* При уходе со страницы — гасим все сцены */
window.addEventListener('pagehide', destroyAllFrames);
