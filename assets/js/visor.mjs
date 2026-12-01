import { listenPanel, login, loginFailureMessage, redactEvent } from './api.mjs';

const el = id => document.getElementById(id);
const form = el('connect');
const connect = form.querySelector('[type=submit]');
const disconnect = el('disconnect');
let socket = null;

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (socket || connect.disabled) return;
  const email = form.elements.email.value.trim();
  const password = form.elements.password.value;
  const jwt = form.elements.jwt.value.trim();
  form.elements.password.value = '';
  form.elements.jwt.value = '';
  if (!jwt && (!email || !password)) {
    el('socket-state').textContent = 'Introduce correo y contraseña o un JWT de acceso.';
    return;
  }
  connect.disabled = true;
  el('socket-state').textContent = 'Conectando…';
  try {
    const token = jwt || (await login(email, password)).access_token;
    const current = listenPanel(token, {
      state(message) {
        if (socket !== current) return;
        el('socket-state').textContent = message;
        if (message.startsWith('Cerrado')) {
          socket = null;
          connect.disabled = false;
          disconnect.disabled = true;
        }
      },
      message(value) {
        if (socket !== current) return;
        const row = document.createElement('li');
        const time = document.createElement('time');
        const details = document.createElement('pre');
        time.textContent = new Date().toLocaleTimeString('es-MX');
        details.textContent = redactEvent(value);
        row.append(time, details);
        el('messages').prepend(row);
        el('empty').hidden = true;
        while (el('messages').children.length > 100) el('messages').lastElementChild.remove();
      },
    });
    socket = current;
    disconnect.disabled = false;
  } catch (error) {
    el('socket-state').textContent = error.status ? loginFailureMessage(error) : 'No se pudo abrir la conexión.';
    connect.disabled = false;
  }
});
disconnect.addEventListener('click', () => socket?.close(1000));
window.addEventListener('pagehide', () => socket?.close(1000));
el('clear').addEventListener('click', () => {
  el('messages').replaceChildren();
  el('empty').hidden = false;
});
