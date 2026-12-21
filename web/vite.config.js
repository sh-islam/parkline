import { defineConfig } from 'vite';

// noVNC is pinned in package.json because these edits reach into its source. Each one must match
// exactly once, so a noVNC upgrade that moves the code fails the build instead of changing behaviour.
function edit(source, changes) {
  for (const [from, to] of changes) {
    if (source.split(from).length !== 2) throw new Error('Review this edit for the installed noVNC version: ' + from);
    source = source.replace(from, to);
  }
  return source;
}

const display = {
  name: 'parkline-display',
  enforce: 'pre',
  transform(source, id) {
    id = id.replaceAll('\\', '/');
    if (id.endsWith('/@novnc/novnc/core/rfb.js')) return edit(source, [
      // The game draws 256-colour pixel art. Tight sends that exactly and decodes quickly in a browser;
      // the video and whole-picture JPEG encodings would blur it.
      ['encs.push(encodings.encodingH264);', ''],
      ['encs.push(encodings.encodingJPEG);', ''],
      // A quality level tells the server it may use JPEG inside Tight. Leaving it out keeps Tight exact.
      ['encs.push(encodings.pseudoEncodingQualityLevel0 + this._qualityLevel);',
       'if (!this.lossless) encs.push(encodings.pseudoEncodingQualityLevel0 + this._qualityLevel);'],
    ]);
    if (id.endsWith('/@novnc/novnc/core/util/element.js')) return edit(source, [
      // noVNC finds the mouse by subtracting the canvas corner, which only holds for an untransformed canvas.
      // view.js scales the picture with CSS and turns it a quarter on an upright phone, so the place is
      // worked out as a share of the canvas box instead, in the canvas's own pixels.
      ['const bounds = elem.getBoundingClientRect();', `const bounds = elem.getBoundingClientRect();
    {
        let across = (x - bounds.left) / bounds.width, down = (y - bounds.top) / bounds.height;
        if (elem.closest('.turned')) [across, down] = [down, 1 - across];
        const inside = (share, size) => Math.min(Math.max(Math.floor(share * size), 0), size - 1);
        return { x: inside(across, elem.offsetWidth), y: inside(down, elem.offsetHeight) };
    }`],
    ]);
  }
};

export default defineConfig({
  base: './',
  plugins: [display],
  optimizeDeps: {exclude: ['@novnc/novnc']},
  build: {target: 'es2022', rollupOptions:{input:{lobby:'index.html',offline:'offline.html'}}}
});
