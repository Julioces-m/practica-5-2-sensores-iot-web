import { catalog, commandName, findStop, health, isStopName, listenPanel, login, logout, sendMovement, STOP_CODE } from './api.mjs';
import { calibrate, classify, defaults, GESTURES, GestureFilter, relative } from './sensors.mjs';

const el = id => document.getElementById(id);
const filter = new GestureFilter();
const selected = new Map();
const state = {
  credentials: null, socket: null, socketReady: false, catalog: [], catalogState: 'idle', stop: null, remote: false,
  orientation: null, motion: null, gravity: null, history: [], neutral: null,
  gesture: null, neutralSince: null, held: false, pending: null, active: null, stopping: null,
};
const fresh = (sample, now) => !!sample && now - sample.time < 480;

function entry(message) {
  const item = document.createElement('li');
  const time = document.createElement('time');
  time.textContent = new Date().toLocaleTimeString('es-MX');
  item.append(time, ' · ' + message);
  el('activity').prepend(item);
  el('activity-empty').hidden = true;
  while (el('activity').children.length > 35) el('activity').lastElementChild.remove();
}

async function updateHealth() {
  const button = el('health');
  button.disabled = true;
  try {
    const { data, status } = await health();
    el('api').textContent = `API · HTTP ${status}`;
    el('api').dataset.ok = String(data?.status === 'ok');
    el('db').textContent = `RDS · ${data?.database ?? 'sin dato'}`;
    el('db').dataset.ok = String(data?.database === 'conectado');
  } catch (error) {
    el('api').textContent = `API · ${error.status ? 'HTTP ' + error.status : 'sin respuesta'}`;
    el('api').dataset.ok = 'false';
    el('db').textContent = 'RDS · sin verificar';
    el('db').dataset.ok = 'false';
  } finally {
    button.disabled = false;
  }
}
el('health').addEventListener('click', updateHealth);
updateHealth();

function renderCatalog() {
  const root = el('mapping');
  root.replaceChildren();
  selected.clear();
  state.stop = findStop(state.catalog);
  el('catalog-state').textContent = state.catalog.length
    ? `${state.catalog.length} comandos disponibles. STOP: ${state.stop ? state.stop.name + ' (' + state.stop.code + ')' : 'sin validar'}.`
    : state.credentials ? 'Sin comandos disponibles.' : 'Inicia sesión para consultar el catálogo real.';
  if (!state.catalog.length) return;
  for (const [gesture, label] of Object.entries(GESTURES)) {
    const field = document.createElement('label');
    const select = document.createElement('select');
    field.append(label, select);
    select.add(new Option('Sin asignar', ''));
    for (const command of state.catalog) {
      if (command.code === STOP_CODE || isStopName(command.name)) continue;
      select.add(new Option(`${command.code} · ${command.name}`, String(command.code)));
    }
    const [code, name] = defaults[gesture] ?? [];
    const exact = state.catalog.find(command => command.code === code && commandName(command.name) === name);
    if (exact) {
      selected.set(gesture, exact);
      select.value = String(code);
    }
    select.addEventListener('change', () => {
      if (state.remote) return;
      const command = state.catalog.find(item => item.code === Number(select.value));
      if (command) selected.set(gesture, command);
      else selected.delete(gesture);
    });
    root.append(field);
  }
}

function remoteBlocker(now) {
  if (!state.credentials) return 'Inicia sesión aquí en la práctica. El visor WSS tiene su propia sesión.';
  if (state.catalogState === 'loading') return 'Cargando catálogo del vehículo…';
  if (state.catalogState === 'error') return 'Vuelve a cargar el catálogo del vehículo.';
  if (!state.stop) return 'El catálogo no confirmó el comando DETENER (11).';
  if (!state.socketReady) return 'Esperando un panel WSS autenticado. Revisa el indicador WSS o pulsa Reconectar WSS.';
  if (state.stopping) return 'Esperando la respuesta de STOP.';
  if (state.held) return 'Suelta el botón de habilitación.';
  if (!fresh(state.orientation, now) || !fresh(state.motion, now)) {
    return 'Activa los sensores y comprueba que Inclinación y Sacudida muestren valores.';
  }
  return state.neutral ? '' : 'Calibra la posición neutra del teléfono.';
}

function syncRemote(now = performance.now()) {
  const blocker = state.remote ? '' : remoteBlocker(now);
  const button = el('remote');
  const action = state.remote ? 'Desactivar modo remoto' : 'Activar modo remoto';
  if (button.textContent !== action) button.textContent = action;
  button.dataset.active = String(state.remote);
  const message = state.remote ? 'Modo remoto activo.' : blocker || 'Listo para activar el modo remoto.';
  if (el('remote-state').textContent !== message) el('remote-state').textContent = message;
}

function syncControls() {
  syncRemote();
  el('hold').disabled = !state.neutral || !fresh(state.orientation, performance.now());
  el('hold').setAttribute('aria-pressed', String(state.held));
  el('mode-badge').textContent = state.remote ? 'Modo remoto' : 'Simulación local';
  for (const select of el('mapping').querySelectorAll('select')) select.disabled = state.remote;
}

function failure(error, stopping = false) {
  const description = error.status === 503 ? 'HTTP 503 · vehículo sin dispositivo disponible'
    : error.status ? `HTTP ${error.status} · ${error.message}`
      : 'Error de red o tiempo agotado';
  entry(`${stopping ? 'STOP sin confirmar' : 'Orden sin confirmar'} · ${description}`);
  el('control-state').textContent = stopping ? `STOP sin confirmar. ${description}.` : description + '.';
  state.remote = false;
  state.held = false;
  syncControls();
}

function stopRemote() {
  if (state.stopping) return state.stopping;
  const target = state.active;
  if (!target) return null;
  state.active = null;
  const pending = state.pending;
  const sendStop = () => sendMovement(target.token, target.stop.code);
  state.stopping = (async () => {
    const initial = await sendStop().then(result => ({ result }), error => ({ error }));
    const original = pending ? await pending : null;
    if (pending && original?.status !== 503 && original?.status !== 401 && original?.status !== 403) {
      return sendStop();
    }
    if (initial.error) throw initial.error;
    return initial.result;
  })().then(({ status }) => {
    entry(`STOP · HTTP ${status} · respuesta REST`);
    el('control-state').textContent = `STOP respondió HTTP ${status}. Consulta el visor para verificar eventos.`;
  }).catch(error => failure(error, true)).finally(() => {
    state.stopping = null;
    syncControls();
  });
  syncControls();
  return state.stopping;
}

function release(reason) {
  const held = state.held;
  state.held = false;
  filter.reset();
  const stopping = stopRemote();
  if (held && !stopping) el('control-state').textContent = reason;
  syncControls();
  return stopping;
}

function disarm(reason) {
  const stopping = release(reason);
  if (!stopping) el('control-state').textContent = reason;
  state.remote = false;
  syncControls();
  return stopping;
}

function execute(gesture) {
  const command = selected.get(gesture);
  const description = command ? `${command.code} · ${command.name}` : 'sin asignar';
  if (!state.remote) {
    entry(`Simulación local · ${GESTURES[gesture]} · ${description}`);
    return;
  }
  if (!state.credentials || !state.socketReady || !command || !state.stop || state.pending || state.stopping || state.active) return;
  const token = state.credentials.access_token;
  state.active = { token, stop: state.stop, gesture, time: performance.now() };
  state.pending = sendMovement(token, command.code).then(({ status }) => {
    entry(`${description} · HTTP ${status} · respuesta REST`);
    return { status };
  }).catch(error => {
    failure(error);
    if ([401, 403, 503].includes(error.status)) state.active = null;
    else stopRemote();
    return { status: error.status };
  }).finally(() => { state.pending = null; });
}

function invalidate(reason) {
  state.orientation = null;
  state.motion = null;
  state.history = [];
  state.gravity = null;
  state.neutral = null;
  state.neutralSince = null;
  disarm(reason);
  el('calibrate').disabled = true;
  el('sensor-state').textContent = 'Calibración pendiente';
}

function onOrientation(event) {
  if (![event.alpha, event.beta, event.gamma].every(Number.isFinite)) return;
  const time = performance.now();
  state.orientation = { pitch: event.beta, roll: event.gamma, yaw: event.alpha, time };
  state.history.push(state.orientation);
  state.history = state.history.filter(sample => time - sample.time <= 500).slice(-60);
  el('calibrate').disabled = false;
  el('sensor-state').textContent = state.neutral ? 'Calibrado' : 'Orientación activa';
}

function axis(value) {
  return value && [value.x, value.y, value.z].every(Number.isFinite)
    ? { x: value.x, y: value.y, z: value.z } : null;
}

function onMotion(event) {
  const direct = axis(event.acceleration);
  const withGravity = axis(event.accelerationIncludingGravity);
  if (!direct && !withGravity) return;
  let acceleration = direct;
  if (!direct) {
    state.gravity ??= withGravity;
    acceleration = {};
    for (const key of ['x', 'y', 'z']) {
      state.gravity[key] = state.gravity[key] * .88 + withGravity[key] * .12;
      acceleration[key] = withGravity[key] - state.gravity[key];
    }
  }
  state.motion = { x: Math.abs(acceleration.x), y: Math.abs(acceleration.y),
    z: Math.abs(acceleration.z), time: performance.now() };
}

el('enable').addEventListener('click', async () => {
  if (!window.isSecureContext) {
    el('sensor-help').textContent = 'Abre la página por HTTPS para usar los sensores.';
    return;
  }
  const types = [window.DeviceOrientationEvent, window.DeviceMotionEvent];
  const requests = types.map(type => {
    if (!type) return Promise.resolve('unsupported');
    if (typeof type.requestPermission !== 'function') return Promise.resolve('granted');
    try { return Promise.resolve(type.requestPermission()).catch(() => 'denied'); }
    catch { return Promise.resolve('denied'); }
  });
  const [orientation, motion] = await Promise.all(requests);
  if (orientation === 'granted') window.addEventListener('deviceorientation', onOrientation);
  if (motion === 'granted') window.addEventListener('devicemotion', onMotion);
  if (orientation !== 'granted') {
    el('sensor-help').textContent = 'El navegador no entregó acceso a orientación. Revisa los permisos del sitio.';
  } else {
    el('sensor-help').textContent = motion === 'granted'
      ? 'Mantén el teléfono quieto medio segundo y calibra la posición de reposo.'
      : 'Movimiento no disponible. Puedes probar orientación en modo local.';
  }
});

el('calibrate').addEventListener('click', () => {
  const now = performance.now();
  if (!fresh(state.orientation, now)) return;
  release('Se deshabilitó el control para recalibrar.');
  const neutral = calibrate(state.history.filter(sample => now - sample.time < 500));
  state.neutral = neutral;
  state.neutralSince = null;
  el('sensor-state').textContent = neutral ? 'Calibrado' : 'Calibración pendiente';
  el('sensor-help').textContent = neutral ? 'Neutro guardado para esta posición del teléfono.'
    : 'Mantén el teléfono quieto y vuelve a calibrar.';
  syncControls();
});

function tick() {
  const now = performance.now();
  const orient = fresh(state.orientation, now) ? state.orientation : null;
  const motion = fresh(state.motion, now) ? state.motion : null;
  if (state.orientation && !orient && state.neutral) invalidate('Se perdió la señal de orientación. Calibra de nuevo.');
  if (state.remote && !motion) disarm('Se perdió la señal de movimiento. Modo remoto desactivado.');
  if (state.sessionExpires && Date.now() >= state.sessionExpires) clearSession('Sesión vencida.');
  const position = orient && state.neutral ? relative(orient, state.neutral) : null;
  const reading = position ?? orient;
  el('tilt').textContent = reading ? `${Math.round(reading.pitch)}° / ${Math.round(reading.roll)}°` : '—';
  el('yaw').textContent = reading ? `${Math.round(reading.yaw)}°` : '—';
  el('shake').textContent = motion ? `${Math.max(motion.x, motion.y, motion.z).toFixed(1)} m/s²` : '—';
  const limit = angle => Math.round(Math.max(-62, Math.min(62, angle * 1.5)));
  el('dot').style.transform = `translate(${limit(position?.roll ?? 0)}px,${limit(position?.pitch ?? 0)}px)`;
  state.gesture = position ? classify(position, motion) : null;
  state.neutralSince = state.gesture === 'neutral' ? state.neutralSince ?? now : null;
  const command = selected.get(state.gesture);
  el('gesture').textContent = GESTURES[state.gesture] ?? (state.gesture === 'neutral' ? 'Neutro' : '—');
  el('command-label').textContent = command ? `${command.code} · ${command.name}`
    : state.neutral ? (GESTURES[state.gesture] ? 'Sin asignar' : 'Sin movimiento') : 'Calibración pendiente';
  if (state.active && (state.active.gesture.startsWith('shake')
    ? now - state.active.time >= 320 : state.gesture !== state.active.gesture)) stopRemote();
  if (state.held) {
    const gesture = filter.update(state.gesture, now, motion?.time);
    if (gesture) execute(gesture);
  }
  if (!state.remote) syncRemote(now);
}
setInterval(tick, 40);

function hold() {
  const now = performance.now();
  if (state.held || document.hidden || !state.neutral || !fresh(state.orientation, now) ||
      state.neutralSince === null || now - state.neutralSince < 240 ||
      (state.remote && !fresh(state.motion, now))) {
    if (!state.held) el('control-state').textContent = 'Regresa a neutro antes de mantener el control.';
    return false;
  }
  filter.reset();
  filter.update('neutral', now - 240);
  filter.update('neutral', now);
  state.held = true;
  el('control-state').textContent = 'Control habilitado mientras mantengas presionado.';
  syncControls();
  return true;
}
el('hold').addEventListener('pointerdown', event => {
  if (event.isPrimary && event.button === 0 && hold()) {
    event.preventDefault();
    el('hold').setPointerCapture(event.pointerId);
  }
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  el('hold').addEventListener(type, event => {
    if (event.isPrimary) release('Control liberado.');
  });
}
el('hold').addEventListener('keydown', event => {
  if (![' ', 'Enter'].includes(event.key)) return;
  event.preventDefault();
  if (!event.repeat) hold();
});
el('hold').addEventListener('keyup', event => {
  if (![' ', 'Enter'].includes(event.key)) return;
  event.preventDefault();
  release('Control liberado.');
});
el('hold').addEventListener('blur', () => release('Control liberado.'));
window.addEventListener('blur', () => disarm('Se perdió el foco. Modo remoto desactivado.'));
window.addEventListener('pagehide', () => disarm('Se cerró la página.'));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) disarm('La página quedó en segundo plano. Modo remoto desactivado.');
});
window.addEventListener('offline', () => disarm('Red desconectada. No se puede garantizar STOP.'));
screen.orientation?.addEventListener('change', () => invalidate('Cambió la orientación de pantalla. Calibra de nuevo.'));

el('stop').addEventListener('click', () => {
  if (!state.active && !state.stopping && state.remote && state.credentials && state.stop) {
    state.active = { token: state.credentials.access_token, stop: state.stop };
  }
  const stopping = disarm('STOP local · control deshabilitado.');
  if (!stopping) entry('STOP local · control deshabilitado');
});

el('remote').addEventListener('click', () => {
  if (state.remote) {
    disarm('Modo remoto desactivado.');
    return;
  }
  const blocker = remoteBlocker(performance.now());
  if (blocker) {
    if (!state.credentials || !state.stop || !state.socketReady) el('session').open = true;
    syncControls();
    el('remote-state').focus();
    return;
  }
  state.remote = true;
  syncControls();
  el('control-state').textContent = 'Modo remoto activo. Mantén presionado desde neutro para autorizar gestos.';
});

function clearSession(reason) {
  const refresh = state.credentials?.refresh_token;
  disarm(reason);
  const socket = state.socket;
  state.socket = null;
  state.socketReady = false;
  socket?.close();
  state.credentials = null;
  state.sessionExpires = null;
  state.catalog = [];
  state.catalogState = 'idle';
  el('login').hidden = false;
  el('logout').hidden = true;
  el('reconnect').hidden = true;
  el('reload-catalog').hidden = true;
  el('session-state').textContent = reason;
  el('wss').textContent = 'WSS · sin sesión';
  el('wss').dataset.ok = 'false';
  renderCatalog();
  syncControls();
  return refresh;
}

function connectPanel() {
  const previous = state.socket;
  state.socket = null;
  previous?.close();
  state.socketReady = false;
  el('wss').textContent = 'WSS · conectando';
  el('wss').dataset.ok = 'false';
  el('reconnect').hidden = true;
  const socket = listenPanel(state.credentials.access_token, {
    state(message) {
      if (state.socket !== socket) return;
      state.socketReady = message === 'Panel autenticado';
      el('wss').textContent = state.socketReady ? 'WSS · autenticado' : message.startsWith('WSS') ? message : 'WSS · ' + message;
      el('wss').dataset.ok = String(state.socketReady);
      el('reconnect').hidden = !message.startsWith('Cerrado');
      if (!state.socketReady && state.remote) disarm('WSS no disponible. Modo remoto desactivado.');
      syncControls();
    },
    message() {},
  });
  state.socket = socket;
  syncControls();
}
el('reconnect').addEventListener('click', () => {
  if (state.credentials) connectPanel();
});
async function loadCatalog(credentials) {
  state.catalogState = 'loading';
  el('reload-catalog').hidden = true;
  el('session-state').textContent = 'Sesión activa. Consultando catálogo…';
  syncControls();
  try {
    const commands = await catalog(credentials.access_token);
    if (state.credentials !== credentials) return;
    state.catalog = commands;
    state.catalogState = 'ready';
    renderCatalog();
    el('reload-catalog').hidden = Boolean(state.stop);
    el('session-state').textContent = 'Sesión activa.';
  } catch (error) {
    if (state.credentials !== credentials) return;
    state.catalogState = 'error';
    el('reload-catalog').hidden = false;
    el('session-state').textContent = `No se pudo cargar el catálogo${error.status ? ' · HTTP ' + error.status : ''}.`;
  }
  syncControls();
}
el('reload-catalog').addEventListener('click', () => {
  if (state.credentials) loadCatalog(state.credentials);
});
el('login').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  button.disabled = true;
  el('session-state').textContent = 'Iniciando sesión…';
  try {
    const credentials = await login(form.elements.email.value.trim(), form.elements.password.value);
    state.credentials = credentials;
    if (credentials.expires_in > 0) state.sessionExpires = Date.now() + credentials.expires_in * 1000;
    form.hidden = true;
    el('logout').hidden = false;
    connectPanel();
    await loadCatalog(credentials);
  } catch (error) {
    el('session-state').textContent = state.credentials
      ? `Sesión activa. No se pudo cargar el catálogo${error.status ? ' · HTTP ' + error.status : ''}.`
      : `No se pudo iniciar sesión${error.status ? ' · HTTP ' + error.status : ''}.`;
  } finally {
    form.elements.password.value = '';
    button.disabled = false;
    syncControls();
  }
});
el('logout').addEventListener('click', async () => {
  const refresh = clearSession('Sesión local cerrada.');
  if (refresh) {
    try { await logout(refresh); }
    catch { entry('Cierre local completado. Revocación remota sin confirmar.'); }
  }
});
renderCatalog();
syncControls();
