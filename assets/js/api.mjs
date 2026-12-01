export const REST = 'https://excavadora-iot-backend-bridge.vercel.app';
export const WSS = 'wss://excavadora-iot-backend-bridge.vercel.app/api/ws';
export const VEHICLE = 1;
const GITHUB_PAGES_ORIGIN = 'https://julioces-m.github.io';
const API = '/api/v1';
const MOVEMENT_CODES = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
export const STOP_CODE = 11;
export const commandName = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_');
export const isStopName = value => ['DETENER', 'STOP', 'ALTO', 'PARAR'].includes(commandName(value));
export const findStop = commands => commands.find(command =>
  command.code === STOP_CODE && isStopName(command.name)) ?? null;

export class HttpError extends Error {
  constructor(status, detail) {
    super(typeof detail === 'string' ? detail : `HTTP ${status}`);
    this.status = status;
  }
}

async function request(path, { token, body, timeout = 6000 } = {}) {
  const usePagesOrigin = globalThis.location?.origin === GITHUB_PAGES_ORIGIN;
  const headers = new Headers();
  if (token) {
    if (usePagesOrigin) headers.set('Authorization', `Bearer ${token}`);
    else headers.set('X-Practica-Token', token);
  }
  if (body) headers.set('Content-Type', 'application/json');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch((usePagesOrigin ? REST : '/rest') + path, {
      method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal, credentials: usePagesOrigin ? 'omit' : 'same-origin',
      redirect: 'error', cache: 'no-store',
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new HttpError(response.status, data?.detail);
    return { status: response.status, data };
  } finally {
    clearTimeout(timer);
  }
}

export const health = () => request('/health');
export async function login(correo, password) {
  const { data } = await request(API + '/auth/login', { body: { correo, password } });
  if (!data?.access_token || typeof data.access_token !== 'string') throw new Error('Respuesta de sesión sin token.');
  return data;
}
export function loginFailureMessage(error) {
  if (error.status === 401) {
    return 'El backend rechazó el inicio de sesión (401). Revisa el correo y la contraseña de tu cuenta IoT.';
  }
  return `No se pudo iniciar sesión${error.status ? ' · HTTP ' + error.status : ''}.`;
}
export const logout = refresh_token => request(API + '/auth/logout', { body: { refresh_token } });
export async function catalog(token) {
  const { data } = await request(API + `/comandos/vehiculo/${VEHICLE}`, { token });
  const records = Array.isArray(data) ? data : data?.comandos ?? data?.data?.comandos ?? data?.data;
  if (!Array.isArray(records)) throw new Error('Formato de catálogo desconocido.');
  const commands = new Map();
  const ambiguous = new Set();
  for (const row of records) {
    const code = Number(row?.codigo);
    if (!row || (row.activo != null && Number(row.activo) !== 1) || !MOVEMENT_CODES.has(code) ||
        typeof row.nombre !== 'string' || !row.nombre.trim()) continue;
    if (commands.has(code)) ambiguous.add(code);
    commands.set(code, { code, name: row.nombre.trim() });
  }
  for (const code of ambiguous) commands.delete(code);
  return [...commands.values()].sort((a, b) => a.code - b.code);
}

export function sendMovement(token, comando) {
  if (!token || !MOVEMENT_CODES.has(comando)) throw new Error('Sesión o comando inválido.');
  return request(API + `/estado/vehiculos/${VEHICLE}/movimiento`, {
    token, body: { comando, origen: 'practica-5-2-sensores-iot' }, timeout: 4500,
  });
}

export const panelAuth = token => ({ tipo_evento: 'autenticacion_panel', token });

export function listenPanel(token, observer) {
  const socket = new WebSocket(WSS);
  let failure = null;
  function reject(message) {
    failure = message;
    observer.state(message);
    socket.close();
  }
  const timeout = setTimeout(() => reject('Sin confirmación de autenticación WSS'), 8000);
  socket.addEventListener('open', () => {
    socket.send(JSON.stringify(panelAuth(token)));
    observer.state('WSS abierto · autenticando');
  });
  socket.addEventListener('message', ({ data }) => {
    if (typeof data !== 'string') return;
    let value;
    try { value = JSON.parse(data); } catch { value = data; }
    if (value?.tipo_evento === 'autenticacion_exitosa') {
      clearTimeout(timeout);
      if (value.rol_conexion !== 'panel' || value.vehiculo_id !== VEHICLE) {
        reject('Confirmación WSS para otro rol o vehículo');
      } else {
        observer.state('Panel autenticado');
      }
    }
    observer.message(value);
  });
  socket.addEventListener('error', () => observer.state('Error de conexión'));
  socket.addEventListener('close', ({ code }) => {
    clearTimeout(timeout);
    const reason = failure || (code === 1008 ? 'Autenticación WSS rechazada' : '');
    observer.state(`Cerrado · ${reason || code}`);
  });
  return socket;
}

export function redactEvent(value) {
  if (typeof value !== 'object' || value === null) {
    return String(value).replace(/\b[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[oculto]');
  }
  return JSON.stringify(value, (key, item) => {
    if (/token|password|secret|authorization|contrase/i.test(key)) return '[oculto]';
    return typeof item === 'string' ? redactEvent(item) : item;
  }, 2);
}
