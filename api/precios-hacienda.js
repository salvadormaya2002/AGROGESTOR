// =============================================================================
// AGROGESTOR · Proxy de precios de hacienda  (Vercel Serverless Function)
// -----------------------------------------------------------------------------
// El navegador NO puede leer el Mercado Agroganadero directo (lo bloquea CORS).
// Esta función corre en el SERVIDOR (sin restricción de CORS), lee la fuente,
// la parsea y le devuelve a AGROGESTOR un JSON limpio con cabeceras CORS
// habilitadas para que la app del cliente sí pueda consumirlo.
//
// Deploy: dejá este archivo en /api/precios-hacienda.js de tu proyecto Vercel.
// Quedará disponible en  https://TU-DOMINIO/api/precios-hacienda
//
// IMPORTANTE: revisá vercel.json para que /api/* NO sea capturado por el
// catch-all de la SPA (ver PROXY-README.md).
// =============================================================================

// Fuente: Ruralnet publica cada rueda del Mercado Agroganadero de Cañuelas
// en una página por día: /canuelas-precios-hacienda-<dia>-<mes>-<año>/ .
// Se prueba hoy y hasta 7 días atrás (fines de semana y feriados no hay rueda).
const SOURCE_BASE = 'https://ruralnet.com.ar/canuelas-precios-hacienda-';
const MESES = ['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
function urlDelDia(d) {
  return SOURCE_BASE + d.getUTCDate() + '-' + MESES[d.getUTCMonth()] + '-' + d.getUTCFullYear() + '/';
}

// Valores de referencia: promedios del MAG Cañuelas del 14/12/2026 (Ganadería y
// Negocios) para MEJ, novillito, vaquillona, vaca buena y toro; el resto sigue con
// la rueda del 10/12 (en el 14/12 cambió el lote de referencia) y ternero/ternera
// del Índice Ternero Rosgan de noviembre 2026.
// Se usan solo si la fuente no responde. Actualizalos junto con DATOS-REALES.
const REFERENCIA_FECHA = '2026-12-14';
const REFERENCIA = [
  { id: 'ternero',     label: 'Ternero',        precio: 5797, peso: 170 },
  { id: 'ternera',     label: 'Ternera',        precio: 5500, peso: 160 },
  { id: 'mej',         label: 'MEJ',            precio: 4187, peso: 340 },
  { id: 'novillito',   label: 'Novillito',      precio: 4722, peso: 300 },
  { id: 'novillo_liv', label: 'Novillo liviano', precio: 3422, peso: 410 },
  { id: 'novillo_pes', label: 'Novillo pesado',  precio: 3552, peso: 490 },
  { id: 'vaquillona',  label: 'Vaquillona',     precio: 4643, peso: 330 },
  { id: 'vaca_buena',  label: 'Vaca buena',     precio: 3168, peso: 420 },
  { id: 'vaca',        label: 'Vaca (refugo)',  precio: 3003, peso: 430 },
  { id: 'conserva',    label: 'Conserva',       precio: 2608, peso: 400 },
  { id: 'toro',        label: 'Toro',           precio: 3504, peso: 650 },
];

// Categoría -> cómo reconocer la fila de la tabla (orden importa: lo más
// específico primero, para que "Novillitos" no caiga en "Novillos").
const CATS = [
  { id: 'ternero',     label: 'Ternero',        kw: /\bterneros?\b/i,               peso: 170 },
  { id: 'ternera',     label: 'Ternera',        kw: /\bterneras?\b/i,               peso: 160 },
  { id: 'mej',         label: 'MEJ',            kw: /\bm\.?\s?e\.?\s?j\.?\b/i,      peso: 340 },
  { id: 'novillito',   label: 'Novillito',      kw: /\bnovillitos?\b/i,             peso: 300 },
  { id: 'vaquillona',  label: 'Vaquillona',     kw: /\bvaquillonas?\b/i,            peso: 330 },
  { id: 'conserva',    label: 'Conserva',       kw: /\bconservas?\b/i,              peso: 400 },
  { id: 'vaca_buena',  label: 'Vaca buena',     kw: /\bvacas?\b.*\b(?:buenas?|especial(?:es)?)\b/i, peso: 420 },
  { id: 'vaca',        label: 'Vaca (refugo)',  kw: /\bvacas?\b/i,                  peso: 430 },
  { id: 'toro',        label: 'Toro',           kw: /\btoros?\b/i,                  peso: 650 },
  { id: 'novillo',     label: 'Novillo',        kw: /\bnovillos?\b/i,               peso: 450 },
];

// "1.234,56" (es-AR) -> 1234.56
function parseNum(s) {
  if (!s) return 0;
  return parseFloat(String(s).replace(/\$/g, '').replace(/\./g, '').replace(',', '.')) || 0;
}
function limpiar(t) {
  return String(t).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
}

// Saca las filas de la tabla de precios: <table> HTML o grilla "a | b | c".
function filasDeTabla(html) {
  const filas = [];
  const tablas = html.match(/<table[\s\S]*?<\/table>/gi) || [];
  for (const t of tablas) {
    for (const tr of t.match(/<tr[\s\S]*?<\/tr>/gi) || []) {
      filas.push((tr.match(/<t[hd][\s\S]*?<\/t[hd]>/gi) || []).map(limpiar));
    }
  }
  if (!filas.length) {
    for (const linea of html.replace(/<br\s*\/?>|<\/p>|<\/li>/gi, '\n').split('\n').map(limpiar)) {
      if (linea.includes('|')) filas.push(linea.split('|').map((c) => c.trim()).filter(Boolean));
    }
  }
  return filas;
}

// Lee la tabla Categoría | Mínimo | Máximo | Promedio y toma el PROMEDIO
// (la versión vieja tomaba el primer número, que es el mínimo).
// Si la página no trae columna Promedio, NO se usa ese día (antes tomaba la
// última celda, que es el Máximo, y lo mostraba como 'live'): devuelve [] y
// el handler prueba el día anterior o cae a la referencia.
function parsearHacienda(html) {
  const filas = filasDeTabla(html);
  let col = -1;
  for (const f of filas) {
    const i = f.findIndex((c) => /promedio/i.test(c));
    if (i > 0) { col = i; break; }
  }
  if (col < 0) return [];
  const acum = {};
  for (const f of filas) {
    if (f.length < 2) continue;
    const nombre = f[0];
    if (/categor/i.test(nombre)) continue;
    if (f[col] == null) continue;
    const celda = f[col];
    const precio = parseNum(celda);
    if (!(precio > 500 && precio < 100000)) continue;
    const cat = CATS.find((c) => c.kw.test(nombre));
    if (!cat) continue;
    // Refugo: nunca promediar vacas especiales o buenas (van a vaca_buena).
    if (cat.id === 'vaca' && /especial|buen/i.test(nombre)) continue;
    let id = cat.id;
    if (id === 'novillo') {
      const kg = (nombre.match(/(\d{3})\s*(?:kg|a|-)/i) || [])[1];
      id = kg && Number(kg) >= 461 ? 'novillo_pes' : 'novillo_liv';
    }
    const buena = /especial|buen/i.test(nombre) && !/regular|inferior/i.test(nombre);
    (acum[id] = acum[id] || []).push({ precio, buena });
  }
  const out = [];
  for (const c of REFERENCIA) {
    const xs = acum[c.id];
    if (!xs || !xs.length) continue;
    const usar = xs.some((x) => x.buena) && c.id !== 'vaca' && c.id !== 'conserva' ? xs.filter((x) => x.buena) : xs;
    const prom = usar.reduce((s, x) => s + x.precio, 0) / usar.length;
    out.push({ id: c.id, label: c.label, precio: Math.round(prom), peso: c.peso });
  }
  return out;
}

async function traer(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 6000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (AGROGESTOR price proxy)' } });
    return r.ok ? await r.text() : '';
  } finally { clearTimeout(t); }
}

module.exports = async function handler(req, res) {
  // CORS: permití que la app (en cualquier origen) consuma este endpoint.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  // Cache en el edge: 1 h fresco, hasta 24 h sirviendo viejo mientras revalida.
  res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate=86400');
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }

  try {
    const hoy = new Date(Date.now() - 3 * 3600 * 1000); // hora de Buenos Aires
    // Se piden los 8 días a la vez (Vercel corta a los 10 s) y gana el más reciente legible.
    const dias = Array.from({ length: 8 }, (_, i) => new Date(hoy.getTime() - i * 86400000));
    const htmls = await Promise.all(dias.map((d) => traer(urlDelDia(d)).catch(() => '')));
    for (let i = 0; i < dias.length; i++) {
      if (!htmls[i]) continue;
      const categorias = parsearHacienda(htmls[i]);
      if (categorias.length >= 3) {
        res.status(200).json({
          source: 'live',
          origen: 'Mercado Agroganadero de Cañuelas (vía Ruralnet)',
          fecha: dias[i].toISOString().slice(0, 10),
          url: urlDelDia(dias[i]),
          actualizado: new Date().toISOString(),
          categorias,
        });
        return;
      }
    }
    throw new Error('No se encontró una rueda de Cañuelas legible en los últimos 7 días.');
  } catch (err) {
    // Fallback honesto: devolvemos referencia con source:"ref" para que la app
    // muestre el estado correcto en vez de datos inventados.
    res.status(200).json({
      source: 'ref',
      origen: 'valores de referencia (Cañuelas ' + REFERENCIA_FECHA + ')',
      fecha: REFERENCIA_FECHA,
      actualizado: new Date().toISOString(),
      error: String((err && err.message) || err),
      categorias: REFERENCIA,
    });
  }
};
