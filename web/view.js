// How the streamed game is sized, placed and touched on this device.
//
// The server draws the game at whatever size it is asked for. plan() chooses that size from the room on
// screen and the player's size setting, place() lays the finished picture over that room, and the touch
// handlers turn fingers into the mouse the game expects.
//
// This reaches into noVNC for one private method, _sendMouse; its version is pinned in package.json.
// Without that method noVNC's own touch handling is left in place.
const $ = id => document.getElementById(id);
const clamp = (value, low, high) => Math.min(Math.max(value, low), high);
const game = $('game'), stage = $('stage'), frame = $('screen'), picture = $('picture');
const canvas = () => picture.querySelector('canvas');

let coarse = matchMedia('(pointer: coarse)').matches;        // fingers rather than a mouse
let limits = {smallest: [720, 480], largest: [2560, 1440]};  // replaced by the server's own, see allow()
let rfb = null, request = null, own = false;                 // the open display, how to ask for a size, whether touch is ours
let wanted = null, asked = null, settling = 0, watcher = null;
let offset = [0, 0], zoom = 1, wasOver = false, sharp = true, fading = 0;
let inset = [0, 0, 0, 0], split = false;                      // the screen's unsafe margins: left, top, right, bottom
let fitted = false, kept = null;                             // zoomed out to see the whole game; where the view was before

// ---- Settings, kept on this device ---------------------------------------------------------------------
// scale: screen points per game pixel, or null to choose automatically. smooth: null follows the screen.
const KEY = 'parkline.view';
const prefs = {scale: null, smooth: null, left: false, big: false, turn: true, saver: false};
try { Object.assign(prefs, JSON.parse(localStorage.getItem(KEY))); } catch { /* nothing saved yet */ }
if (!(prefs.scale > 0)) prefs.scale = null;
function store() {
  try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* private browsing: kept for this visit only */ }
}

// The smallest and largest game the server will draw, sent with the player's sign-in.
export function allow(display) {
  if (display?.smallest?.length === 2 && display?.largest?.length === 2) limits = display;
}

// ---- Choosing a size -----------------------------------------------------------------------------------
// For a room of width x height screen points, decide how large to draw the game.
// scale is how many screen points one game pixel covers; width and height are the game's size in its own pixels.
const FINGER = 1.4;   // at this scale the game's 28-pixel buttons are about 40 points, the size phones give their own
export function plan(width, height) {
  const [minW, minH] = limits.smallest, [maxW, maxH] = limits.largest;
  const whole = Math.min(width / minW, height / minH);   // the largest scale that still shows the whole game
  const least = Math.max(width / maxW, height / maxH);   // any smaller and the server would have to draw more than it will
  // A mouse is precise: one game pixel per screen point, and the whole game in view.
  // Fingers need the game's buttons large enough to hit. Where the whole game cannot be shown that large (a phone),
  // it is drawn larger than the screen and the player drags the view around it.
  const usual = !coarse ? Math.min(whole, width > maxW || height > maxH ? 2 : 1)
    : whole >= FINGER * .85 ? Math.min(whole, 1.5) : FINGER;
  const auto = Math.max(least, usual);
  // Only touch can slide a picture that is larger than the screen, so only touch may go past "whole".
  const most = Math.max(least, coarse ? Math.max(whole, 2.5) : whole);
  const scale = clamp(prefs.scale ?? auto, least, most);
  const size = [clamp(Math.round(width / scale), minW, maxW), clamp(Math.round(height / scale), minH, maxH)];
  return {scale, auto, least, most, whole, width: size[0], height: size[1],
          over: size[0] * scale > width + 1 || size[1] * scale > height + 1};
}

const phoneUpright = () => coarse && innerHeight > innerWidth && innerWidth < 600;

// Classes and sizes the stylesheet lays the play view out by.
function dress() {
  const turned = prefs.turn && phoneUpright();
  game.classList.toggle('touch', coarse);
  game.classList.toggle('left', coarse && prefs.left);
  game.classList.toggle('big', coarse && prefs.big);
  game.classList.toggle('turned', turned);
  $('rail').hidden = !coarse;
  // Turned, the stage is the screen's size on its side, rotated a quarter clockwise about its top-left corner
  // and pushed back into view. The player holds the phone with its top to the left.
  stage.style.width = turned ? game.clientHeight + 'px' : '';
  stage.style.height = turned ? game.clientWidth + 'px' : '';
  stage.style.transform = turned ? `translateX(${game.clientWidth}px) rotate(90deg)` : '';
  // #insets is padded by the stylesheet with the screen's unsafe margins as the stage sees them.
  const pad = getComputedStyle($('insets'));
  inset = ['Left', 'Top', 'Right', 'Bottom'].map(side => parseFloat(pad['padding' + side]) || 0);
  // A margin wide enough for a notch at the far end is room for a second strip of controls. With one at each
  // end the game between them is clear of both margins.
  const both = coarse && inset[prefs.left ? 2 : 0] >= 40;
  if (both !== split) {
    split = both;
    $('more').append(...(split ? ['menu', 'fit'] : []).map($));
    $('rail').append(...(split ? ['shut', 'pan'] : ['menu', 'pan', 'fit', 'shut']).map($));
  }
  $('more').hidden = !split;
  game.classList.toggle('split', split);
}

// How far in from each edge of the game's room the screen is unsafe to draw under (left, top, right, bottom).
// A strip of controls already fills the margin at its end; without touch the stage is padded clear of them all.
function margins() {
  if (!coarse) return [0, 0, 0, 0];
  const railLeft = prefs.left || split, railRight = !prefs.left || split;
  return [railLeft ? 0 : inset[0], inset[1], railRight ? 0 : inset[2], inset[3]];
}

// Work out the layout again. Returns the plan, or null while the play view has no room yet.
function refresh() {
  dress();
  const edge = margins(), width = frame.clientWidth - edge[0] - edge[2], height = frame.clientHeight - edge[1] - edge[3];
  if (width <= 0 || height <= 0) return null;
  wanted = plan(width, height);
  if (!wanted.over) fitted = false;
  $('fit').hidden = !wanted.over;
  $('fit').setAttribute('aria-pressed', fitted);
  $('fit').setAttribute('aria-label', fitted ? 'Back to the larger game' : 'Show the whole game');
  $('fit-what').textContent = fitted ? 'in' : 'out';
  const turned = game.classList.contains('turned');
  const say = [turned ? 'Hold your phone sideways.' : phoneUpright() ? 'Turn your phone sideways for a bigger park.' : '',
               coarse && wanted.over ? 'Drag to look around.' : ''].filter(Boolean).join(' ');
  if ($('rotate').textContent !== say) { $('rotate').textContent = say; $('rotate').hidden = !say; }
  place();
  describe();
  return wanted;
}

// Ask the server for the planned size once the layout has stopped changing (a slider drag, a turning phone).
function settle() {
  clearTimeout(settling);
  settling = setTimeout(async () => {
    if (!rfb || !wanted || (asked && asked[0] === wanted.width && asked[1] === wanted.height)) return;
    asked = [wanted.width, wanted.height];
    try { await request({width: asked[0], height: asked[1]}); } catch { /* the picture keeps its last size, fitted to the room */ }
  }, 250);
}

// Lay the picture over its room: fitted and centred, or at the chosen scale when that is larger than the room.
// The room runs to the screen's edges. A fitted picture stays inside the safe part of it; a larger one covers
// all of it, and can be dragged until any of its edges is clear of a notch or the home bar.
function place() {
  const drawn = canvas(), room = [frame.clientWidth, frame.clientHeight];
  if (!drawn?.width || !room[0] || !room[1]) return;
  const size = [drawn.width, drawn.height], edge = margins();
  const safe = [room[0] - edge[0] - edge[2], room[1] - edge[1] - edge[3]];
  // Larger than the room only once the server has drawn the size planned for it; until then, show all of it.
  const over = !fitted && !!wanted?.over && size[0] === wanted.width && size[1] === wanted.height;
  zoom = over ? wanted.scale : Math.min(safe[0] / size[0], safe[1] / size[1]);
  const shown = [size[0] * zoom, size[1] * zoom];
  if (over && !wasOver) offset = kept || [-edge[0], -edge[1]];      // start at the game's top left, where it opens its windows
  wasOver = over;
  // offset is how much of the picture is hidden off the left and top; negative leaves a gap there
  offset = offset.map((hidden, i) => shown[i] <= safe[i] + .5 ? (shown[i] - safe[i]) / 2 - edge[i]
    : clamp(hidden, -edge[i], shown[i] - room[i] + edge[i + 2]));
  if (over) kept = offset;
  const dots = devicePixelRatio || 1, snap = value => Math.round(value * dots) / dots;
  picture.style.width = size[0] + 'px';
  picture.style.height = size[1] + 'px';
  picture.style.transform = `translate(${snap(-offset[0])}px,${snap(-offset[1])}px) scale(${zoom})`;
  // Sharp pixels suit a whole number of screen dots per game pixel, or two and more; in between they look ragged.
  const each = zoom * dots;
  sharp = prefs.smooth === null ? each >= 2 || Math.abs(each - 1) < .01 : !prefs.smooth;
  drawn.style.imageRendering = sharp ? 'pixelated' : 'auto';
  for (const [i, bar, from, length] of [[0, $('slide-x'), 'left', 'width'], [1, $('slide-y'), 'top', 'height']]) {
    bar.hidden = shown[i] <= room[i] + 1;
    bar.style[length] = room[i] * room[i] / shown[i] + 'px';
    bar.style[from] = offset[i] * room[i] / shown[i] + 'px';
  }
}

// Move the view over a picture that is larger than its room, and show where it now is.
function slide(to) {
  const before = offset;
  offset = to;
  place();
  if (offset[0] === before[0] && offset[1] === before[1]) return;
  frame.classList.add('sliding');
  clearTimeout(fading);
  fading = setTimeout(() => frame.classList.remove('sliding'), 150);
}

// ---- The display's life --------------------------------------------------------------------------------
// Call with the play view on screen and before connecting. Returns the size to ask the server for.
export function open() {
  offset = [0, 0];
  wasOver = fitted = false;
  kept = null;
  $('full').hidden = !(document.fullscreenEnabled || document.webkitFullscreenEnabled);
  $('home-tip').hidden = navigator.standalone !== false;   // only Safari on iOS has this; false means "in the browser"
  const size = refresh() || {width: limits.smallest[0], height: limits.smallest[1]};
  asked = [size.width, size.height];
  return {width: size.width, height: size.height};
}

// display is the noVNC connection drawing into #picture; ask(size) tells the server to redraw at a new size.
export function attach(display, ask) {
  rfb = display;
  request = ask;
  own = typeof display._sendMouse === 'function';
  display.compressionLevel = prefs.saver ? 6 : 2;
  watcher = new ResizeObserver(() => { if (refresh()) settle(); });
  watcher.observe(frame);
  watcher.observe(canvas());      // its size changes when the server starts drawing at a new size
}

export function detach() {
  watcher?.disconnect();
  clearTimeout(settling);
  letGo();
  rfb = request = watcher = wanted = null;
  fingers = new Map();
  mode = 'idle';
  $('settings').hidden = true;
  picture.replaceChildren();
}

addEventListener('resize', () => { if (rfb && refresh()) settle(); });
// A touch on a device that reported a mouse (a laptop with a touch screen): bring out the touch controls.
game.addEventListener('touchstart', () => {
  if (coarse) return;
  coarse = true;
  if (rfb && refresh()) settle();
}, {capture: true, passive: true});

// ---- Settings panel ------------------------------------------------------------------------------------
const percent = value => Math.round(value * 100);
function describe() {
  if (!wanted) return;
  const slider = $('scale'), low = Math.ceil(percent(Math.max(wanted.least, .5)) / 5) * 5;
  const high = Math.max(low, Math.floor(percent(wanted.most) / 5) * 5);
  slider.min = low;
  slider.max = high;
  slider.value = clamp(percent(wanted.scale), low, high);
  slider.disabled = low === high;
  $('scale-value').textContent = (prefs.scale === null ? 'Automatic · ' : '') + percent(wanted.scale) + '%';
  $('scale-auto').hidden = prefs.scale === null;
  $('scale-note').textContent = wanted.over
    ? 'The game is larger than this screen. Drag to look around it; Zoom out shows all of it.'
    : `Everything fits: the game is drawn at ${wanted.width} × ${wanted.height}`
      + (wanted.most > wanted.whole + .01 ? `. Past ${percent(wanted.whole)}% it becomes larger than this screen.` : '.');
  $('smooth').checked = !sharp;
  for (const name of ['saver', 'left', 'big', 'turn']) $(name).checked = prefs[name];
}
function changed() {
  store();
  if (rfb) rfb.compressionLevel = prefs.saver ? 6 : 2;
  if (refresh()) settle();
}
$('scale').oninput = () => {
  const value = $('scale').value / 100;
  // The slider moves in steps of 5%; landing next to "everything just fits" means exactly that.
  prefs.scale = wanted && Math.abs(value - wanted.whole) < .03 ? wanted.whole : value;
  changed();
};
$('scale-auto').onclick = () => { prefs.scale = null; changed(); };
$('smooth').onchange = () => { prefs.smooth = $('smooth').checked; changed(); };
for (const name of ['saver', 'left', 'big', 'turn']) $(name).onchange = () => { prefs[name] = $(name).checked; changed(); };

// ---- Touch ---------------------------------------------------------------------------------------------
// One finger: a tap clicks, a held finger right-clicks, a drag moves what is on screen (or works the game's
// tool, see #pan). Two fingers: a drag does the same, a pinch zooms the map.
// A drag first slides the view over a picture that is larger than the screen; once the view is at the picture's
// edge, or when the picture fits, it moves the game's map. The game pans its map on a right-button drag and
// zooms on the wheel, so that is what is sent.
const LEFT = 1, RIGHT = 4, WHEEL_IN = 8, WHEEL_OUT = 16;   // mouse buttons as the display protocol numbers them
const SLOP = 8;      // screen points a finger may wander and still be a tap
const HOLD = 650;    // ms before a still finger becomes a right-click
const TICK = 40;     // ms, a little over one game tick (25 ms)
const PINCH = 1.4;   // how far two fingers spread or close for one zoom step
const PAN = 2;       // the game slides its map two pixels for each one the pointer travels in a right-button drag

let fingers = new Map(), mode = 'idle', start = null, hold = 0, two = null, panning = true;
let chain = Promise.resolve(), want = 0, sent = 0, aim = [0, 0], next = null;

// Where on the game a place on the screen is, in game pixels.
function spot(x, y) {
  const drawn = canvas(), box = drawn.getBoundingClientRect();
  let across = (x - box.left) / box.width, down = (y - box.top) / box.height;
  if (game.classList.contains('turned')) [across, down] = [down, 1 - across];
  return [clamp(Math.floor(across * drawn.width), 0, drawn.width - 1), clamp(Math.floor(down * drawn.height), 0, drawn.height - 1)];
}

// Pointer steps go out in order. A pause after a step gives the game a tick to act on it before the next one:
// it reads the pointer's place once per tick, so a press and a move sent together would look like a press
// at the place moved to.
function step(action) { chain = chain.then(action).catch(() => {}); }
function point(x, y, buttons, pause = 0) {
  want = buttons;
  aim = [x, y];
  step(() => {
    sent = buttons;
    rfb?._sendMouse(x, y, buttons);
    if (pause) return new Promise(done => setTimeout(done, pause));
  });
}
// While a finger drags only its latest place matters, so moves waiting behind a pause become one.
function follow(x, y) {
  aim = [x, y];
  const waiting = next;
  next = [x, y];
  if (!waiting) step(() => { const [x, y] = next; next = null; rfb?._sendMouse(x, y, sent); });
}
function click(at, button) {
  point(...at, 0);
  point(...at, button, TICK);
  point(...at, 0);
}
// End whatever a finger was doing. The pause lets the last move land first, or the game takes a short
// right-button drag for a right-click.
function letGo() {
  clearTimeout(hold);
  if (!want) return;
  point(...aim, want, TICK);
  point(...aim, 0);
}
function wheel(button, mid) {
  const held = want, at = held ? aim : spot(...mid);   // a drag in progress must not jump to the pinch
  point(...at, held | button);
  point(...at, held);
}
const first = () => fingers.values().next().value;
const middle = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const reach = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

function begin() {
  if (fingers.size === 1 && mode === 'idle') {
    const [x, y] = first();
    start = {x, y, at: spot(x, y)};
    mode = 'press';
    point(...start.at, 0);      // the game highlights what is under the finger
    hold = setTimeout(() => { if (mode === 'press') { mode = 'spent'; click(start.at, RIGHT); } }, HOLD);
  } else if (fingers.size === 2 && mode !== 'two' && mode !== 'spent') {
    letGo();
    const [a, b] = [...fingers.values()];
    two = {mid: middle(a, b), spread: Math.max(reach(a, b), 24), view: [...offset], map: null};
    mode = 'two';
  } else {
    letGo();
    mode = 'spent';             // a third finger, or one that arrives late: wait for all of them to lift
  }
}

function travel() {
  if (mode === 'press') {
    const [x, y] = first();
    if (Math.hypot(x - start.x, y - start.y) < SLOP) return;
    clearTimeout(hold);
    mode = panning ? 'pan' : 'tool';
    if (panning) Object.assign(start, {view: [...offset], map: null});
    else point(...start.at, LEFT, TICK);
  }
  if (mode === 'tool') follow(...spot(...first()));
  else if (mode === 'pan') carry(start, [start.x, start.y], first());
  else if (mode === 'two' && fingers.size === 2) pair();
}

// Move what is on screen by as far as a drag has gone, from where it began to where it is now.
// grip remembers where the view was when the drag began (view) and where on the game the map was taken hold of (map).
function carry(grip, from, to) {
  const drawn = canvas();
  let moved = [to[0] - from[0], to[1] - from[1]];
  if (game.classList.contains('turned')) moved = [moved[1], -moved[0]];    // in the stage's own directions
  // A picture larger than the screen slides first. Travel it cannot take (it reached an edge, or it fits) moves the map.
  const hoped = [grip.view[0] - moved[0], grip.view[1] - moved[1]];
  slide(hoped);
  const rest = [offset[0] - hoped[0], offset[1] - hoped[1]];
  if (!grip.map && Math.hypot(...rest) > SLOP) {
    grip.map = spot(...to);
    point(...grip.map, RIGHT, TICK);
  }
  if (grip.map) {
    // Half as far as the drag went, so the map stays under the finger (see PAN).
    follow(clamp(Math.round(grip.map[0] + rest[0] / zoom / PAN), 0, drawn.width - 1),
           clamp(Math.round(grip.map[1] + rest[1] / zoom / PAN), 0, drawn.height - 1));
  }
}

function pair() {
  const [a, b] = [...fingers.values()], mid = middle(a, b), spread = reach(a, b);
  carry(two, two.mid, mid);
  while (spread > two.spread * PINCH) { wheel(WHEEL_IN, mid); two.spread *= PINCH; }
  while (spread < two.spread / PINCH) { wheel(WHEEL_OUT, mid); two.spread /= PINCH; }
}

function end(event) {
  if (mode === 'press' && event.type === 'touchend' && !fingers.size) {
    clearTimeout(hold);
    click(start.at, LEFT);
  } else letGo();
  mode = fingers.size ? 'spent' : 'idle';
  two = null;
}

for (const [type, handle] of [['touchstart', begin], ['touchmove', travel], ['touchend', end], ['touchcancel', end]]) {
  // Capturing on the frame keeps these touches from noVNC, which waits for 50 points of travel before a drag starts.
  frame.addEventListener(type, event => {
    if (!rfb || !own || !canvas()?.width) return;
    event.preventDefault();
    event.stopPropagation();
    fingers = new Map([...event.touches].filter(touch => frame.contains(touch.target))
      .map(touch => [touch.identifier, [touch.clientX, touch.clientY]]));
    handle(event);
  }, {capture: true, passive: false});
}

// Zoom out shows the whole game for a moment, to find a window or a toolbar; Zoom in goes back to the size
// chosen in settings and to where the view was. The game itself is not redrawn, so nothing in it moves.
$('fit').onclick = () => {
  fitted = !fitted;
  picture.classList.add('gliding');
  setTimeout(() => picture.classList.remove('gliding'), 250);
  refresh();
};

$('pan').onclick = () => {
  panning = !panning;
  $('pan').setAttribute('aria-pressed', !panning);
  $('pan').setAttribute('aria-label', panning ? 'One finger drags the map' : 'One finger drags the game’s tool');
  $('pan-what').textContent = panning ? 'map' : 'tool';
};
