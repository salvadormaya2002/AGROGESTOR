// =============================================================================
// AGROGESTOR · Capa de datos + cuentas (db.js)
// -----------------------------------------------------------------------------
// Backend único y compartido (un solo proyecto de Supabase para toda la app).
// Cada usuario se registra con su email/contraseña (Supabase Auth) y sus datos
// quedan aislados: las políticas de la base (RLS) solo dejan ver/editar las
// filas cuyo user_id sea el del usuario logueado. Sin login, la app cae a
// localStorage (modo local, un solo equipo, sin cuenta).
// =============================================================================

const SUPABASE_URL = 'https://atcwajfxemcylfjfvzos.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_w9ZeEI5nXWHxjriFZgaI2g_yoT4yXmK';

const SESSION_KEY = 'agrogestor_session';

function getSession() {
  try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { return null; }
}
function setSession(s) {
  try { s ? localStorage.setItem(SESSION_KEY, JSON.stringify(s)) : localStorage.removeItem(SESSION_KEY); } catch (e) {}
}
function saveTokens(data) {
  setSession({ access_token: data.access_token, refresh_token: data.refresh_token, expires_at: data.expires_at || (Math.floor(Date.now() / 1000) + (data.expires_in || 3600)), user: data.user });
}
let _refreshing = null;
async function refreshSession() {
  const s = getSession();
  if (!s) return null;
  if (s.expires_at && s.expires_at - 60 > Date.now() / 1000) return s;
  if (!s.refresh_token) { setSession(null); return null; }
  if (_refreshing) return _refreshing;
  _refreshing = (async () => {
    try {
      const r = await fetch(SUPABASE_URL + '/auth/v1/token?grant_type=refresh_token', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ refresh_token: s.refresh_token }) });
      if (!r.ok) { if (r.status >= 400 && r.status < 500) setSession(null); return r.status >= 500 ? s : null; }
      saveTokens(await r.json());
      return getSession();
    } catch (e) { return s; } finally { _refreshing = null; }
  })();
  return _refreshing;
}
function authHeaders(token) {
  return { 'apikey': SUPABASE_ANON_KEY, 'Authorization': 'Bearer ' + (token || SUPABASE_ANON_KEY), 'Content-Type': 'application/json' };
}

// ---- localStorage fallback (sin cuenta) ----
function lsKey(tabla) { return 'agrogestor_tbl_' + tabla; }
function lsList(tabla) { try { return JSON.parse(localStorage.getItem(lsKey(tabla)) || '[]'); } catch (e) { return []; } }
function lsSave(tabla, arr) { try { localStorage.setItem(lsKey(tabla), JSON.stringify(arr)); } catch (e) {} }

function restHeaders() {
  const s = getSession();
  return { 'apikey': SUPABASE_ANON_KEY, 'Authorization': 'Bearer ' + (s ? s.access_token : SUPABASE_ANON_KEY), 'Content-Type': 'application/json', 'Prefer': 'return=representation' };
}
function restUrl(tabla, query) {
  const base = SUPABASE_URL + '/rest/v1/' + tabla;
  return query ? base + '?' + query : base;
}

async function rpc(fn, args, anon) {
  const s = anon ? null : await refreshSession();
  try {
    const r = await fetch(SUPABASE_URL + '/rest/v1/rpc/' + fn, { method: 'POST', headers: authHeaders(s ? s.access_token : null), body: JSON.stringify(args || {}) });
    let data = null; try { data = await r.json(); } catch (e) {}
    return { ok: r.ok, data, msg: data && (data.message || data.msg) };
  } catch (e) { return { ok: false, msg: 'No se pudo conectar.' }; }
}
async function getJson(tabla, query) {
  await refreshSession();
  try {
    const r = await fetch(restUrl(tabla, query), { headers: restHeaders() });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) { return null; }
}
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const DB = {
  // ===== Cuenta =====
  getSession,
  refreshSession,
  isLogged() { return !!getSession(); },
  isRemote() { return !!getSession(); },

  async signUp(email, password) {
    try {
      const r = await fetch(SUPABASE_URL + '/auth/v1/signup', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ email, password }) });
      const data = await r.json();
      if (!r.ok) return { ok: false, msg: data.msg || data.error_description || data.error || 'No se pudo crear la cuenta.' };
      if (data.access_token) { saveTokens(data); return { ok: true, msg: 'Cuenta creada.', needsConfirm: false }; }
      return { ok: true, msg: 'Cuenta creada. Revisá tu email para confirmar antes de entrar.', needsConfirm: true };
    } catch (e) { return { ok: false, msg: 'No se pudo conectar.' }; }
  },

  async signIn(email, password) {
    try {
      const r = await fetch(SUPABASE_URL + '/auth/v1/token?grant_type=password', { method: 'POST', headers: authHeaders(), body: JSON.stringify({ email, password }) });
      const data = await r.json();
      if (!r.ok) return { ok: false, msg: data.error_description || data.msg || 'Email o contraseña incorrectos.' };
      saveTokens(data);
      return { ok: true, user: data.user };
    } catch (e) { return { ok: false, msg: 'No se pudo conectar.' }; }
  },

  signOut() { setSession(null); },

  // ===== Equipo (dueño + empleados) =====
  async codigoValido(codigo) { const r = await rpc('codigo_valido', { p_codigo: codigo }, true); return r.ok && r.data === true; },
  async unirseCampo(codigo, nombre) { return rpc('unirse_campo', { p_codigo: codigo, p_nombre: nombre }); },
  async getMembership() {
    const s = await refreshSession();
    if (!s) return null;
    const rows = await getJson('ag_miembros', 'select=*&user_id=eq.' + s.user.id);
    return rows && rows[0] ? rows[0] : null;
  },
  async getCodigo() {
    const s = await refreshSession();
    if (!s) return null;
    const rows = await getJson('ag_codigos', 'select=codigo&owner_id=eq.' + s.user.id);
    if (!rows) return null;
    if (rows[0]) return rows[0].codigo;
    for (let i = 0; i < 5; i++) {
      let c = ''; for (let j = 0; j < 6; j++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
      try {
        const r = await fetch(restUrl('ag_codigos'), { method: 'POST', headers: { ...restHeaders(), 'Prefer': 'return=minimal' }, body: JSON.stringify({ owner_id: s.user.id, codigo: c }) });
        if (r.ok) return c;
      } catch (e) { return null; }
    }
    return null;
  },
  async listEquipo() {
    const s = await refreshSession();
    if (!s) return null;
    return getJson('ag_miembros', 'select=*&owner_id=eq.' + s.user.id + '&order=creado.asc');
  },
  async recorrido(userId, desdeISO) {
    return getJson('ag_ubicaciones', 'select=lat,lng,ts&user_id=eq.' + userId + '&ts=gte.' + encodeURIComponent(desdeISO) + '&order=ts.asc&limit=3000');
  },
  async quitarMiembro(userId) {
    await refreshSession();
    try { const r = await fetch(restUrl('ag_miembros', 'user_id=eq.' + userId), { method: 'DELETE', headers: restHeaders() }); return r.ok; } catch (e) { return false; }
  },
  async reportarUbicacion(lat, lng, precision) { const r = await rpc('reportar_ubicacion', { p_lat: lat, p_lng: lng, p_precision: precision }); return r.ok; },
  async setJornada(on) { const r = await rpc('set_jornada', { p_on: on }); return r.ok; },
  async loadUserDataOf(ownerId) {
    const rows = await getJson('user_data', 'select=data&user_id=eq.' + ownerId);
    return rows && rows[0] ? rows[0].data : null;
  },
  async insertMinimal(tabla, row) {
    const s = await refreshSession();
    if (!s) return false;
    try {
      const r = await fetch(restUrl(tabla), { method: 'POST', headers: { ...restHeaders(), 'Prefer': 'return=minimal' }, body: JSON.stringify(row) });
      return r.ok;
    } catch (e) { return false; }
  },

  // ===== Datos completos de la app (un JSON por cuenta) =====
  async loadUserData() {
    const s = await refreshSession();
    if (!s) return null;
    try {
      const r = await fetch(restUrl('user_data', 'select=data&user_id=eq.' + s.user.id), { headers: restHeaders() });
      if (!r.ok) return null;
      const rows = await r.json();
      return rows[0] ? rows[0].data : null;
    } catch (e) { return null; }
  },
  async saveUserData(data) {
    const s = await refreshSession();
    if (!s) return false;
    try {
      await fetch(restUrl('user_data', 'on_conflict=user_id'), {
        method: 'POST',
        headers: { ...restHeaders(), 'Prefer': 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({ user_id: s.user.id, data, updated_at: new Date().toISOString() }),
      });
      return true;
    } catch (e) { return false; }
  },

  // ===== Datos (por cuenta) =====
  async list(tabla, filtro) {
    const s = await refreshSession();
    if (!s) return lsList(tabla);
    try {
      const q = 'select=*&user_id=eq.' + s.user.id + (filtro ? '&' + filtro : '') + '&order=creado.desc';
      const r = await fetch(restUrl(tabla, q), { headers: restHeaders() });
      if (!r.ok) throw new Error(r.status);
      return await r.json();
    } catch (e) { return lsList(tabla); }
  },

  async insert(tabla, row) {
    const s = await refreshSession();
    if (!s) {
      const arr = lsList(tabla);
      const nuevo = { ...row, id: row.id || ('l' + Date.now()) };
      arr.unshift(nuevo); lsSave(tabla, arr);
      return nuevo;
    }
    const r = await fetch(restUrl(tabla), { method: 'POST', headers: restHeaders(), body: JSON.stringify({ user_id: s.user.id, ...row }) });
    const data = await r.json();
    return Array.isArray(data) ? data[0] : data;
  },

  async update(tabla, id, patch) {
    const s = await refreshSession();
    if (!s) {
      const arr = lsList(tabla).map(x => x.id === id ? { ...x, ...patch } : x);
      lsSave(tabla, arr);
      return arr.find(x => x.id === id);
    }
    const r = await fetch(restUrl(tabla, 'id=eq.' + encodeURIComponent(id)), { method: 'PATCH', headers: restHeaders(), body: JSON.stringify(patch) });
    const data = await r.json();
    return Array.isArray(data) ? data[0] : data;
  },

  async remove(tabla, id) {
    const s = await refreshSession();
    if (!s) { lsSave(tabla, lsList(tabla).filter(x => x.id !== id)); return true; }
    await fetch(restUrl(tabla, 'id=eq.' + encodeURIComponent(id)), { method: 'DELETE', headers: restHeaders() });
    return true;
  },
};

export default DB;
