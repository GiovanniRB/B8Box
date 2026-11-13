// album.js
const AUTH_TOKEN_KEY = 'b8box_token'; // CORRIGIDO: era 'token', mas seu auth.js/dashboard.js usam 'b8box_token'
const USERNAME_KEY = 'b8box_username';
const API_BASE = '/api';

const token = localStorage.getItem(AUTH_TOKEN_KEY);
if (!token) {
    window.location.href = '/';
}

function authHeaders() {
    return { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' };
}

function getParam(name) {
    return new URLSearchParams(window.location.search).get(name);
}

function formatDuration(seconds) {
    if (seconds === null || seconds === undefined) return '';
    const min = Math.floor(seconds / 60);
    const sec = String(seconds % 60).padStart(2, '0');
    return `${min}:${sec}`;
}

// Estado da página. Um dos dois fluxos abaixo preenche currentAlbumId:
// - Modo "id" (já importado): veio direto na URL, OU
// - Modo "spotifyId" (preview): só é preenchido depois que o usuário avalia
//   (import acontece nesse momento, não antes).
let currentAlbumId = getParam('id') ? Number(getParam('id')) : null;
let currentSpotifyId = getParam('spotifyId');
let isPreviewMode = !currentAlbumId && !!currentSpotifyId;
let currentUserId = null;
let currentUserReady = Promise.resolve(); // resolvida quando currentUserId estiver preenchido
let currentUserRating = null; // preenchido em loadRatings() quando o usuário já avaliou este álbum
let currentTrackIds = []; // ids internos das faixas, preenchido em loadTracks() — usado pelo "Adicionar à playlist"

document.addEventListener('DOMContentLoaded', () => {
    if (!currentAlbumId && !currentSpotifyId) {
        document.getElementById('album-title').innerText = 'Álbum não encontrado';
        return;
    }

    // As avaliações esperam por isto antes de separar "a sua" das outras
    // (antes, se a lista chegasse primeiro, a sua aparecia como da comunidade).
    currentUserReady = loadCurrentUser();

    // Curtidas nas avaliações da comunidade (um ouvinte só para a lista toda)
    B8.bindLikeButtons(document.getElementById('reviews-list'), authHeaders);
    // Comentários: nas da comunidade e na sua (para ler o que responderam)
    B8.bindCommentButtons(document.getElementById('reviews-list'), authHeaders);
    B8.bindCommentButtons(document.getElementById('your-review-section'), authHeaders);

    if (isPreviewMode) {
        loadPreview();
    } else {
        loadImportedAlbum();
    }

    document.getElementById('btn-rate-album').addEventListener('click', onRateClick);
    document.getElementById('btn-add-to-playlist').addEventListener('click', openPlaylistPicker);
    document.getElementById('btn-obsession').addEventListener('click', toggleObsession);
    document.getElementById('save-rating-btn').addEventListener('click', saveRating);
    document.getElementById('delete-rating-btn').addEventListener('click', deleteRating);

    document.querySelectorAll('#star-input span').forEach(star => {
        // clique na metade esquerda da estrela = meia estrela
        star.addEventListener('click', (e) => {
            const rect = star.getBoundingClientRect();
            const half = (e.clientX - rect.left) < rect.width / 2;
            const value = Number(star.dataset.value) - (half ? 0.5 : 0);
            document.getElementById('rating-score').value = value;
            paintStars(value);
        });
    });
    document.getElementById('rating-score').addEventListener('input', (e) => {
        paintStars(e.target.value || 0);
    });
    // (o botão "Sair" da navbar é tratado no ui.js)
});

// "1 avaliação" / "3 avaliações"
function ratingsCountLabel(count) {
    return count === 1 ? '1 avaliação' : `${count} avaliações`;
}

function paintStars(value) {
    const v = Number(value) || 0;
    document.querySelectorAll('#star-input span').forEach(s => {
        const n = Number(s.dataset.value);
        s.classList.toggle('filled', n <= v);
        s.classList.toggle('half', n - 0.5 === v);
    });
}

async function loadCurrentUser() {
    try {
        const res = await fetch(`${API_BASE}/users/me`, { headers: authHeaders() });
        if (!res.ok) return;
        const user = await res.json();
        currentUserId = user.id;
        myObsessionAlbumId = user.obsession ? user.obsession.albumId : null;
        document.getElementById('user-name').innerText = user.username || 'Usuário';
    } catch (err) {
        console.error('Erro ao carregar usuário logado:', err);
    }
}

// ============================================================
// MODO PREVIEW: álbum encontrado no Spotify, ainda sem import.
// Usa o endpoint GET /api/spotify/album/{spotifyId}.
// ============================================================
async function loadPreview() {
    document.getElementById('btn-add-to-playlist').classList.add('d-none'); // não dá pra adicionar à playlist sem existir localmente ainda

    try {
        const res = await fetch(`${API_BASE}/spotify/album/${currentSpotifyId}`, { headers: authHeaders() });
        if (!res.ok) throw new Error('Falha ao carregar álbum do Spotify');
        const album = await res.json();

        // Se já tinha sido importado antes (por qualquer usuário), o backend
        // já devolve o id local — nesse caso, tratamos como álbum normal.
        if (album.alreadyImported && album.localAlbumId) {
            currentAlbumId = album.localAlbumId;
            isPreviewMode = false;
            history.replaceState(null, '', `album-detail.html?id=${currentAlbumId}`);
            document.getElementById('btn-add-to-playlist').classList.remove('d-none');
            loadImportedAlbum();
            return;
        }

        renderAlbumHeader(album);
        renderTracks(album.tracks || []);

        document.getElementById('album-ratings-count').innerText = ratingsCountLabel(0);
        document.getElementById('album-avg-rating').innerText = '—';
        document.getElementById('reviews-list').innerHTML =
            '<div class="text-center text-muted py-4">Ainda não há avaliações — seja o primeiro a avaliar este álbum!</div>';
        document.getElementById('your-review-section').innerHTML = '';
    } catch (err) {
        console.error(err);
        document.getElementById('album-title').innerText = 'Erro ao carregar álbum';
    }
}

// ============================================================
// MODO NORMAL: álbum já importado, com id interno.
// ============================================================
async function loadImportedAlbum() {
    document.getElementById('rating-album-id').value = currentAlbumId;
    currentUserReady.then(syncObsessionButton);
    await Promise.all([loadAlbum(), loadTracks(), loadRatings()]);
}

// ============================================================
// OBSESSÃO DO MOMENTO: destaca este álbum no seu perfil por 7 dias.
// Só aparece com o álbum já importado (precisa do id local).
// ============================================================
let myObsessionAlbumId = null;

function syncObsessionButton() {
    const btn = document.getElementById('btn-obsession');
    if (!btn || isPreviewMode || !currentAlbumId) return;
    const active = Number(myObsessionAlbumId) === Number(currentAlbumId);
    btn.classList.remove('d-none');
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
    btn.innerHTML = active
        ? '<i class="bi bi-fire"></i> Sua obsessão do momento'
        : '<i class="bi bi-fire"></i> Marcar como obsessão';
    btn.title = active ? 'Clique para tirar do seu perfil' : 'Fica em destaque no seu perfil por 7 dias';
}

async function toggleObsession() {
    const btn = document.getElementById('btn-obsession');
    const active = Number(myObsessionAlbumId) === Number(currentAlbumId);
    btn.disabled = true;
    try {
        const res = active
            ? await fetch(`${API_BASE}/users/me/obsession`, { method: 'DELETE', headers: authHeaders() })
            : await fetch(`${API_BASE}/users/me/obsession`, {
                method: 'PUT',
                headers: authHeaders(),
                body: JSON.stringify({ albumId: currentAlbumId })
            });
        if (!res.ok) throw new Error('Falha ao atualizar a obsessão');
        myObsessionAlbumId = active ? null : currentAlbumId;
        syncObsessionButton();
    } catch (err) {
        console.error(err);
        alert('Não foi possível atualizar a obsessão agora. Tente de novo.');
    } finally {
        btn.disabled = false;
    }
}

async function loadAlbum() {
    try {
        const res = await fetch(`${API_BASE}/albums/${currentAlbumId}`, { headers: authHeaders() });
        if (!res.ok) throw new Error('Falha ao carregar álbum');
        const album = await res.json();
        renderAlbumHeader(album);
    } catch (err) {
        console.error(err);
        document.getElementById('album-title').innerText = 'Erro ao carregar álbum';
    }
}

function renderAlbumHeader(album) {
    document.getElementById('album-title').innerText = album.title || 'Sem título';

    // Artista + ano de lançamento (ex.: "Nirvana · 1991"). O ano vem tanto do
    // álbum já importado quanto da pré-visualização do Spotify.
    const parts = [album.artist, album.releaseYear].filter(v => v !== null && v !== undefined && v !== '');
    document.getElementById('album-artist').innerText = parts.join(' · ');

    // Álbum importado traz spotifyId; na pré-visualização ele vem da URL.
    // Álbum cadastrado sem Spotify fica sem o botão.
    const spotifyId = album.spotifyId || currentSpotifyId;
    const spotifyBtn = document.getElementById('btn-open-spotify');
    if (spotifyId) {
        spotifyBtn.href = `https://open.spotify.com/album/${encodeURIComponent(spotifyId)}`;
        spotifyBtn.classList.remove('d-none');
    } else {
        spotifyBtn.classList.add('d-none');
    }

    const coverEl = document.getElementById('album-cover');
    if (album.coverUrl) {
        const img = document.createElement('img');
        img.src = album.coverUrl;
        img.alt = album.title || '';
        coverEl.replaceChildren(img);
    }
}

async function loadTracks() {
    // CORRIGIDO: era /api/musics?albumId=, o endpoint real é /api/musics/album/{id}
    const container = document.getElementById('track-list');
    try {
        const res = await fetch(`${API_BASE}/musics/album/${currentAlbumId}`, { headers: authHeaders() });
        if (!res.ok) throw new Error('Falha ao carregar faixas');
        const musics = await res.json();
        currentTrackIds = musics.map(m => m.id); // usado pelo "Adicionar à playlist"
        renderTracks(musics.map(m => ({ title: m.title, duration: m.duration })));
    } catch (err) {
        console.error(err);
        container.innerHTML = '<div class="text-center text-muted py-4">Não foi possível carregar as faixas.</div>';
    }
}

function renderTracks(tracks) {
    const container = document.getElementById('track-list');
    if (!tracks.length) {
        container.innerHTML = '<div class="text-center text-muted py-4">Nenhuma faixa cadastrada.</div>';
        return;
    }
    container.innerHTML = tracks.map((m, i) => `
        <div class="track-row">
            <span class="track-num">${i + 1}</span>
            <span class="track-name">${escapeHtml(m.title)}</span>
            <span class="track-duration">${formatDuration(m.duration)}</span>
        </div>
    `).join('');
}

// ============================================================
// ADICIONAR À PLAYLIST
// Lista as playlists do usuário num modal; ao escolher uma, adiciona
// TODAS as faixas do álbum a ela (POST /api/playlists/{id}/musics/{musicId}
// pra cada faixa). Só fica disponível quando o álbum já está importado
// (currentTrackIds vem de loadTracks(), que só roda no modo "id").
// ============================================================
async function openPlaylistPicker() {
    const listEl = document.getElementById('playlist-picker-list');
    listEl.innerHTML = '<div class="text-center text-muted py-3">Carregando suas playlists...</div>';
    new bootstrap.Modal(document.getElementById('addToPlaylistModal')).show();

    try {
        const res = await fetch(`${API_BASE}/playlists/me`, { headers: authHeaders() });
        if (!res.ok) throw new Error('Falha ao carregar playlists');
        const playlists = await res.json();

        if (!playlists.length) {
            listEl.innerHTML = '<div class="text-center text-muted py-3">Você ainda não tem playlists. Crie uma no dashboard primeiro.</div>';
            return;
        }

        listEl.innerHTML = playlists.map(p => `
            <button type="button" class="list-group-item list-group-item-action" onclick="addAlbumToPlaylist(${p.id}, this)">
                <i class="bi bi-list-ul me-2"></i>${p.title}
            </button>
        `).join('');
    } catch (err) {
        console.error(err);
        listEl.innerHTML = '<div class="text-center text-muted py-3">Não foi possível carregar suas playlists.</div>';
    }
}

async function addAlbumToPlaylist(playlistId, btnEl) {
    if (!currentTrackIds.length) {
        alert('Este álbum não tem faixas cadastradas pra adicionar.');
        return;
    }

    btnEl.disabled = true;
    const originalText = btnEl.innerHTML;
    btnEl.innerHTML = 'Adicionando...';

    try {
        // Uma faixa por vez (em sequência): o backend calcula a posição de cada
        // faixa pelo tamanho atual da playlist, então chamadas simultâneas
        // acabavam gravando posições repetidas.
        for (const musicId of currentTrackIds) {
            const res = await fetch(`${API_BASE}/playlists/${playlistId}/musics/${musicId}`, {
                method: 'POST',
                headers: authHeaders()
            });
            // 400 = a faixa já estava na playlist, não é erro de verdade
            if (!res.ok && res.status !== 400) {
                throw new Error('Falha ao adicionar a faixa ' + musicId);
            }
        }
        bootstrap.Modal.getInstance(document.getElementById('addToPlaylistModal')).hide();
    } catch (err) {
        console.error(err);
        alert('Não foi possível adicionar todas as faixas à playlist.');
        btnEl.disabled = false;
        btnEl.innerHTML = originalText;
    }
}

// Textos escritos por usuários (resenha, nome) nunca devem ser inseridos
// como HTML cru — senão alguém consegue injetar script na tela dos outros.
function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Botão direto "Remover do perfil": só aparece quando você já avaliou o
// álbum. Remover do perfil = apagar a sua avaliação (é ela que faz o álbum
// aparecer em "Meus Álbuns").
function syncRemoveFromProfileButton(rateBtn, hasRating) {
    let btn = document.getElementById('btn-remove-profile');
    if (!hasRating) {
        if (btn) btn.remove();
        return;
    }
    if (!btn) {
        btn = document.createElement('button');
        btn.id = 'btn-remove-profile';
        btn.type = 'button';
        btn.className = 'btn-pill-outline';
        btn.style.cssText = 'color: #f09595; border-color: rgba(240, 149, 149, 0.4);';
        btn.innerHTML = '<i class="bi bi-bookmark-x"></i> Remover do perfil';
        btn.addEventListener('click', removeFromProfile);
        rateBtn.insertAdjacentElement('afterend', btn);
    }
}

async function removeFromProfile() {
    if (!currentUserRating) return;
    if (!confirm('Remover este álbum do seu perfil? Sua nota e sua resenha serão apagadas.')) return;

    const btn = document.getElementById('btn-remove-profile');
    if (btn) btn.disabled = true;
    try {
        const res = await fetch(`${API_BASE}/ratings/${currentUserRating.id}`, {
            method: 'DELETE',
            headers: authHeaders()
        });
        if (!res.ok) throw new Error('Falha ao remover do perfil');
        await loadRatings();
    } catch (err) {
        console.error(err);
        alert('Não foi possível remover o álbum do seu perfil.');
        if (btn) btn.disabled = false;
    }
}

async function loadRatings() {
    const listEl = document.getElementById('reviews-list');
    const yourSection = document.getElementById('your-review-section');
    try {
        const res = await fetch(`${API_BASE}/ratings/album/${currentAlbumId}`, { headers: authHeaders() });
        if (!res.ok) throw new Error('Falha ao carregar avaliações');
        const ratings = await res.json();
        await currentUserReady;

        document.getElementById('album-ratings-count').innerText = ratingsCountLabel(ratings.length);
        if (ratings.length) {
            const avg = ratings.reduce((sum, r) => sum + (r.score || 0), 0) / ratings.length;
            document.getElementById('album-avg-rating').innerText = avg.toFixed(1);
        } else {
            document.getElementById('album-avg-rating').innerText = '—';
        }

        const yourRating = ratings.find(r => r.userId === currentUserId);
        currentUserRating = yourRating || null;

        const rateBtn = document.getElementById('btn-rate-album');
        if (yourRating) {
            rateBtn.innerHTML = '<i class="bi bi-pencil-fill"></i> Editar Avaliação';
            yourSection.innerHTML = `
                <div class="your-review-banner">
                    <div class="text-muted mb-1">Sua avaliação</div>
                    <span class="star-rating">★ ${escapeHtml(yourRating.score)}</span>
                    <p class="mb-0 mt-1">${escapeHtml(yourRating.review)}</p>
                    <div class="review-actions mt-2">
                        ${yourRating.likesCount > 0 ? B8.likeCountHtml(yourRating.likesCount) : ''}
                        ${B8.commentButtonHtml(yourRating.id, yourRating.commentsCount)}
                    </div>
                </div>
            `;
        } else {
            rateBtn.innerHTML = '<i class="bi bi-star-fill"></i> Avaliar';
            yourSection.innerHTML = '';
        }
        syncRemoveFromProfileButton(rateBtn, !!yourRating);

        const others = yourRating ? ratings.filter(r => r.id !== yourRating.id) : ratings;
        if (!others.length) {
            listEl.innerHTML = '<div class="text-center text-muted py-4">Ainda não há avaliações da comunidade.</div>';
            return;
        }

        listEl.innerHTML = others.map(r => {
            const uname = r.username || 'Usuário';
            const avatar = B8.avatarHtml(r.avatarUrl, uname, 'b8-avatar-sm');
            // O nome (e o avatar) levam pro perfil público de quem avaliou.
            // Sem userId (não deveria acontecer) cai num texto simples.
            const profileHref = r.userId != null ? `user-profile.html?id=${r.userId}` : null;
            const nameHtml = profileHref
                ? `<a href="${profileHref}" class="fw-semibold text-white text-decoration-none">@${escapeHtml(uname)}</a>`
                : `<span class="fw-semibold">@${escapeHtml(uname)}</span>`;
            const avatarHtml = profileHref
                ? `<a href="${profileHref}" class="text-white text-decoration-none flex-shrink-0">${avatar}</a>`
                : avatar;
            return `
                <div class="card review-card">
                    <div class="d-flex align-items-center gap-2 mb-2">
                        ${avatarHtml}
                        <div>
                            <div>${nameHtml}</div>
                            <span class="star-rating">★ ${escapeHtml(r.score)}</span>
                        </div>
                    </div>
                    <p class="mb-0 text-muted">${escapeHtml(r.review)}</p>
                    <div class="review-actions mt-2">
                        ${B8.likeButtonHtml(r.id, r.likesCount, r.likedByMe)}
                        ${B8.commentButtonHtml(r.id, r.commentsCount)}
                    </div>
                </div>
            `;
        }).join('');
    } catch (err) {
        console.error(err);
        listEl.innerHTML = '<div class="text-center text-muted py-4">Não foi possível carregar as avaliações.</div>';
    }
}

// ============================================================
// AVALIAR
// Se ainda estamos no modo preview (álbum não importado), o clique em
// "Avaliar" primeiro importa o álbum (find-or-create no backend, então é
// seguro chamar mesmo se outra pessoa já importou) e só então abre o modal.
// ============================================================
async function onRateClick() {
    if (isPreviewMode) {
        const btn = document.getElementById('btn-rate-album');
        const originalText = btn.innerHTML;
        btn.disabled = true;
        btn.innerHTML = 'Importando...';
        try {
            const res = await fetch(`${API_BASE}/spotify/import/${currentSpotifyId}`, {
                method: 'POST',
                headers: authHeaders()
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.message || 'Erro ao importar álbum');

            currentAlbumId = data.album.id;
            isPreviewMode = false;
            history.replaceState(null, '', `album-detail.html?id=${currentAlbumId}`);
            document.getElementById('btn-add-to-playlist').classList.remove('d-none');
            document.getElementById('rating-album-id').value = currentAlbumId;
            syncObsessionButton();
            // as faixas acabaram de ser gravadas no banco: carrega os ids delas
            // (sem isso o "Adicionar à playlist" só funcionava recarregando a página)
            await loadTracks();
        } catch (err) {
            console.error(err);
            alert('Não foi possível importar o álbum: ' + err.message);
            btn.disabled = false;
            btn.innerHTML = originalText;
            return;
        }
        btn.disabled = false;
        btn.innerHTML = originalText;
    }

    openRatingModal(currentUserRating || undefined);
}

function openRatingModal(existingRating) {
    const modalTitle = document.getElementById('rating-modal-title');
    const deleteBtn = document.getElementById('delete-rating-btn');

    if (existingRating) {
        modalTitle.innerText = 'Editar Avaliação';
        document.getElementById('rating-id').value = existingRating.id;
        document.getElementById('rating-score').value = existingRating.score;
        document.getElementById('rating-review').value = existingRating.review || '';
        paintStars(existingRating.score);
        deleteBtn.classList.remove('d-none');
    } else {
        modalTitle.innerText = 'Avaliar Álbum';
        document.getElementById('rating-id').value = '';
        document.getElementById('rating-score').value = '';
        document.getElementById('rating-review').value = '';
        paintStars(0);
        deleteBtn.classList.add('d-none');
    }

    document.getElementById('rating-album-id').value = currentAlbumId;
    new bootstrap.Modal(document.getElementById('ratingModal')).show();
}

async function saveRating() {
    const ratingId = document.getElementById('rating-id').value;
    const score = document.getElementById('rating-score').value;
    const review = document.getElementById('rating-review').value;

    const n = Number(score);
    if (score === '' || !(n >= 0 && n <= 5) || n * 2 !== Math.round(n * 2)) {
        alert('Informe uma nota de 0 a 5 estrelas (pode usar meia estrela, ex.: 3.5).');
        return;
    }

    try {
        const isEdit = !!ratingId;
        const url = isEdit ? `${API_BASE}/ratings/${ratingId}` : `${API_BASE}/ratings/album/${currentAlbumId}`;
        const method = isEdit ? 'PUT' : 'POST';

        const res = await fetch(url, {
            method,
            headers: authHeaders(),
            body: JSON.stringify({ score: Number(score), review })
        });
        if (!res.ok) throw new Error('Falha ao salvar avaliação');

        bootstrap.Modal.getInstance(document.getElementById('ratingModal')).hide();
        loadRatings();
    } catch (err) {
        console.error(err);
        alert('Não foi possível salvar sua avaliação.');
    }
}

// ============================================================
// REMOVER DO PERFIL = apagar sua avaliação (é isso que faz o álbum
// "sair" de Meus Álbuns, já que /api/albums/me filtra por quem tem
// avaliação).
// ============================================================
async function deleteRating() {
    const ratingId = document.getElementById('rating-id').value;
    if (!ratingId) return;
    if (!confirm('Remover sua avaliação? O álbum vai sair de "Meus Álbuns".')) return;

    try {
        const res = await fetch(`${API_BASE}/ratings/${ratingId}`, { method: 'DELETE', headers: authHeaders() });
        if (!res.ok) throw new Error('Falha ao excluir avaliação');

        bootstrap.Modal.getInstance(document.getElementById('ratingModal')).hide();
        loadRatings();
    } catch (err) {
        console.error(err);
        alert('Não foi possível excluir sua avaliação.');
    }
}