import {library} from './library.js';
import * as view from './view.js';
const $ = id => document.getElementById(id);
const config = await fetch('./parkline.json', {cache:'no-cache'}).then(r => r.json());
const base = new URL(config.api || location.origin);
// The park server may sit under a path on an address it shares with other things (https://host/parkline).
const server = new URL(base.pathname.replace(/\/?$/, '/'), base);
const lobby = new URL(config.lobby || './', location.href);
if (config.cover) $('cover').src = config.cover;
else $('cover').hidden = true;
$('caption').textContent = config.caption || 'Park view';
const sessionKey = 'parkline.session.' + base.origin;
let token = sessionStorage.getItem(sessionKey);
let pass = new URLSearchParams(location.hash.slice(1)).get('pass');
let player, display, outdated = false;
if (pass) {
  history.replaceState(null, '', location.pathname + location.search);
  $('headline').textContent = 'Claim your pass.';
  $('intro').textContent = 'Choose a password for your invited player account.';
  $('name-label').hidden = true;
  $('name').required = false;
  $('password').minLength = 12;
  $('password').autocomplete = 'new-password';
  $('password-label').firstElementChild.textContent = 'Password · at least 12 characters';
  $('signin').textContent = 'Activate pass →';
  $('hint').textContent = 'This invitation can be used once.';
}
export async function api(path, data, options = {}) {
  const headers = token ? {Authorization: 'Bearer ' + token} : {};
  const response = await fetch(new URL('api/' + path, server), {
    method: data === undefined ? 'GET' : 'POST', body: data === undefined ? undefined : JSON.stringify(data),
    ...options, headers:{...headers,...(data === undefined ? {} : {'Content-Type':'application/json'}),...options.headers}, cache:'no-store'
  }).catch(async () => {
    // fetch only rejects when the server cannot be reached at all; its own message is not meant for players.
    // Chrome and Edge ask before a public site may reach a server on a private network (a VPN address, say),
    // and a player who said no gets the same failure.
    const refused = await navigator.permissions?.query({name: 'local-network-access'}).then(p => p.state === 'denied', () => false);
    throw new Error(refused
      ? 'Your browser is stopping this site from reaching the park server on your private network. Allow “local network access” for this site from the address bar, then reload.'
      : 'Can’t reach the park server. Copies saved on this device still work offline.');
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new Error(detail.error || 'The park server is unavailable.');
  }
  if(options.raw) return response;
  return response.headers.get('content-type')?.includes('application/json') ? response.json() : response.blob();
}
function notify(message='') { $('notice').textContent = message; }
function showRoom(info) {
  player = info;
  view.allow(info.display);
  $('room').hidden = false;
  $('welcome').hidden = true;
  $('park').textContent = info.park;
  $('occupancy').textContent = info.name + ' · ' + (info.role === 'host' ? 'Park host' : 'Club member') + ' · ' + info.playing.length + ' of ' + info.capacity + ' playing';
  $('game-title').textContent = info.park;
  $('passes').hidden = info.role !== 'host';
  $('play-passes').hidden = info.role !== 'host';
  $('install').hidden = navigator.standalone !== false;   // only Safari on iOS has this; false means "in the browser, with its bars"
  renderCopies().catch(error=>notify(error.message));
}
$('login').onsubmit = async event => {
  event.preventDefault();
  $('signin').disabled = true;
  try {
    const info = await api('login', {name:$('name').value.trim(), password:$('password').value, invite:pass || ''});
    token = info.token;
    sessionStorage.setItem(sessionKey, token);
    $('password').value = '';
    pass = null;
    notify();
    showRoom(info);
  } catch (error) { notify(error.message); }
  finally { $('signin').disabled = false; }
};
$('logout').onclick = async () => {
  try { await api('logout', {}); } catch (error) { notify(error.message); return; }
  sessionStorage.removeItem(sessionKey);
  localStorage.removeItem('parkline.devicePlayer');
  location.reload();
};
async function roster() {
  const list = await api('members');
  $('roster').replaceChildren(...list.map(({name,status,role}) => {
    const row = document.createElement('li');
    const label = document.createElement('strong');
    const state = document.createElement('small');
    label.textContent = name;
    state.textContent = status;
    row.append(label,state);
    if (role === 'guest' && status !== 'Revoked') {
      const revoke = document.createElement('button');
      revoke.className = 'link';
      revoke.textContent = 'Revoke';
      revoke.onclick = async () => {
        if (!confirm('Revoke the park pass for ' + name + '?')) return;
        try { await api('revoke', {name}); await roster(); }
        catch (error) { $('member-note').textContent = error.message; }
      };
      row.append(revoke);
    }
    return row;
  }));
}
$('passes').onclick = $('play-passes').onclick = async () => {
  $('members').showModal();
  try { await roster(); } catch (error) { $('member-note').textContent = error.message; }
};
$('close-passes').onclick = () => $('members').close();
$('issue').onsubmit = async event => {
  event.preventDefault();
  try {
    const {invite} = await api('invite', {name:$('friend').value.trim()});
    const url = new URL(lobby);
    url.hash = new URLSearchParams({pass:invite});
    $('issued').hidden = false;
    $('invite-url').value = url.href;
    $('member-note').textContent = '';
    $('friend').value = '';
    await roster();
  } catch (error) { $('member-note').textContent = error.message; }
};
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText($('invite-url').value); $('member-note').textContent = 'Invitation copied.'; }
  catch { $('invite-url').select(); $('member-note').textContent = 'Copy the selected link.'; }
};
function shut(...ids) {      // close the panels that sit over the game
  for (const id of ids) $(id).hidden = true;
  $('game').classList.remove('menu-open');
  $('menu').setAttribute('aria-expanded', 'false');
  $('adjust').setAttribute('aria-expanded', !$('settings').hidden);
}
// The browser colours its own bars, and a phone its status bar, to match: dark around the game, paper around the lobby.
const tint = document.querySelector('meta[name=theme-color]'), paper = tint.content;
function playing(yes) {
  document.documentElement.classList.toggle('playing', yes);
  tint.content = yes ? '#10201b' : paper;
}
function closeDisplay(message) {
  display = null;
  view.detach();
  shut('type-form', 'settings');
  $('game').hidden = true;
  playing(false);
  if (outdated) return location.reload();
  notify(message);
  api('me').then(showRoom).catch(() => {});
}
$('play').onclick = async () => {
  $('play').disabled = true;
  notify();
  try {
    const {default:RFB} = await import('@novnc/novnc');
    const {ticket} = await api('ticket', {});
    const address = new URL('api/display', server);
    address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:';
    $('game').hidden = false;
    playing(true);
    address.search = new URLSearchParams(view.open());   // the size this screen wants the game drawn at
    $('connection').textContent = 'Connecting to your park view…';
    const rfb = new RFB($('picture'), address.href, {wsProtocols:['binary','pass.'+ticket]});
    display = rfb;
    rfb.lossless = true;   // read by the build's noVNC edit, see vite.config.js
    rfb.showDotCursor = true;
    view.attach(rfb, size => api('display/size', size));
    rfb.addEventListener('connect', () => { $('connection').textContent=''; rfb.focus(); });
    rfb.addEventListener('disconnect', e => {
      if (display === rfb) closeDisplay(e.detail.clean ? '' : 'Connection closed. Check your network and seat availability, then enter again.');
    });
  } catch (error) { closeDisplay(error.message); }
  finally { $('play').disabled = false; }
};
$('leave').onclick = () => display?.disconnect();
$('menu').onclick = () => {
  const open = !$('game').classList.contains('menu-open');
  shut('type-form', 'settings');
  $('game').classList.toggle('menu-open', open);
  $('menu').setAttribute('aria-expanded', open);
};
document.querySelector('.gamebar').addEventListener('click', event => {
  if (event.target.closest('button')) { $('game').classList.remove('menu-open'); $('menu').setAttribute('aria-expanded', 'false'); }
});
$('adjust').onclick = () => {
  const open = $('settings').hidden;
  shut('type-form');
  $('settings').hidden = !open;
  $('adjust').setAttribute('aria-expanded', open);
};
$('close-settings').onclick = () => { shut('settings'); display?.focus(); };
// The game closes its front window on Backspace. Its own close buttons are a few points wide on a phone.
$('shut').onclick = () => display?.sendKey(0xff08, 'Backspace');
$('full').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else if ($('game').requestFullscreen) await $('game').requestFullscreen();
    else $('connection').textContent = 'Use Add to Home Screen for a full-height park view.';
  } catch { $('connection').textContent = 'Full screen is unavailable in this browser.'; }
};
$('escape').onclick = () => display?.sendKey(0xff1b, 'Escape');
$('type').onclick = () => {
  $('type-form').hidden = !$('type-form').hidden;
  if (!$('type-form').hidden) $('key-text').focus();
};
$('type-form').onsubmit = event => {
  event.preventDefault();
  for (const c of $('key-text').value) {
    const n = c.codePointAt(0);
    display?.sendKey(n <= 255 ? n : 0x01000000+n);
  }
  $('key-text').value = '';
  $('type-form').hidden = true;
  display?.focus();
};
const renderCopies=library({base,request:api,who:()=>player});
renderCopies().catch(error=>notify(error.message));
if (token && !pass) {
  try { showRoom(await api('me')); } catch (error) { notify(error.message); }
}
export const getPlayer = () => player;
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  const replacing = !!navigator.serviceWorker.controller;   // a first visit has no earlier version to replace
  navigator.serviceWorker.register('./sw.js').catch(() => notify('Offline installation is unavailable.'));
  // A newer lobby has been installed and the old one's files are gone. This page is still the old one,
  // so load the new one, or wait until the player leaves the park if they are in it.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!replacing) return;
    if (display) outdated = true;
    else location.reload();
  });
}

