/*
 * Poster: the cut-out portrait as a turning 3D relief.
 *
 * The builder stores a depth map next to the cut-out (Depth Anything V2,
 * computed in the browser). Here the cut-out becomes a grid mesh pushed
 * forward by that depth, so the portrait turns and sways in 3D and follows
 * the pointer. Plain WebGL 1, no dependencies. The flat <img> stays in the
 * layout underneath and is shown again if anything here fails.
 *
 *   GitSkinsDepthPortrait.mount(box, img, depthUrl)
 */
(() => {
  const GRID = 140;        // columns of the mesh; rows follow the aspect ratio
  const RELIEF = 0.24;     // nearest point, as a share of the portrait's height
  const PAD_X = 0.16;      // canvas overflow so the turning head is not clipped
  const PAD_Y = 0.05;
  const SWAY = 0.34;       // radians either side when idle (~19°)
  const FOLLOW = 0.42;     // radians at the edge of the screen when following
  const CAMERA = 3.2;      // perspective distance, in portrait heights

  const VERT = `
    attribute vec3 aPos; attribute vec2 aUv; attribute vec3 aNormal;
    uniform float uYaw, uPitch, uPivot, uCamera; uniform vec2 uScale;
    varying vec2 vUv; varying float vLight;
    void main() {
      float cy = cos(uYaw), sy = sin(uYaw), cx = cos(uPitch), sx = sin(uPitch);
      mat3 r = mat3(cy, 0.0, -sy, 0.0, 1.0, 0.0, sy, 0.0, cy) * mat3(1.0, 0.0, 0.0, 0.0, cx, sx, 0.0, -sx, cx);
      vec3 q = r * (aPos - vec3(0.0, 0.0, uPivot)) + vec3(0.0, 0.0, uPivot);
      float w = uCamera / (uCamera - q.z);
      gl_Position = vec4(q.xy * w * uScale, -q.z * 0.5, 1.0);
      vUv = aUv;
      vec3 n = normalize(r * aNormal);
      vLight = 0.9 + 0.22 * dot(n, normalize(vec3(-0.35, 0.45, 1.0))) - 0.12 * (1.0 - n.z);
    }`;
  const FRAG = `
    precision mediump float;
    uniform sampler2D uTex; varying vec2 vUv; varying float vLight;
    void main() {
      vec4 c = texture2D(uTex, vUv);
      if (c.a < 0.04) discard;
      gl_FragColor = vec4(c.rgb * clamp(vLight, 0.75, 1.08), c.a);
    }`;

  const loadImage = (src) => new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });

  function sample(img, cols, rows) {
    const c = document.createElement('canvas');
    c.width = cols; c.height = rows;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, cols, rows);
    return ctx.getImageData(0, 0, cols, rows).data;
  }

  /** Per-vertex height in [0, 1], filled outward past the silhouette and smoothed. */
  function heights(photo, depth, cols, rows) {
    const alpha = sample(photo, cols, rows);
    const raw = sample(depth, cols, rows);
    const n = cols * rows;
    const inside = [];
    for (let i = 0; i < n; i++) if (alpha[i * 4 + 3] > 110) inside.push(raw[i * 4]);
    if (inside.length < n * 0.02) return null;
    inside.sort((a, b) => a - b);
    const lo = inside[Math.floor(inside.length * 0.03)];
    const hi = inside[Math.floor(inside.length * 0.985)];
    const span = Math.max(1, hi - lo);

    let h = new Float32Array(n).fill(NaN);
    for (let i = 0; i < n; i++) if (alpha[i * 4 + 3] > 110) h[i] = Math.min(1, Math.max(0, (raw[i * 4] - lo) / span));
    // Grow the silhouette outward so edges do not fold back into walls.
    for (let pass = 0; pass < 24; pass++) {
      let missing = 0;
      const next = h.slice();
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
        const i = y * cols + x;
        if (!Number.isNaN(h[i])) continue;
        let sum = 0, count = 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          const v = h[ny * cols + nx];
          if (!Number.isNaN(v)) { sum += v; count++; }
        }
        if (count) next[i] = sum / count; else missing++;
      }
      h = next;
      if (!missing) break;
    }
    for (let i = 0; i < n; i++) if (Number.isNaN(h[i])) h[i] = 0;
    // Two light box blurs: depth maps are noisy at mesh resolution.
    for (let pass = 0; pass < 2; pass++) {
      const next = new Float32Array(n);
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
        let sum = 0, count = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
          sum += h[ny * cols + nx]; count++;
        }
        next[y * cols + x] = sum / count;
      }
      h = next;
    }
    return h;
  }

  function buildMesh(gl, h, cols, rows, aspect) {
    const pos = new Float32Array(cols * rows * 3);
    const uv = new Float32Array(cols * rows * 2);
    const nor = new Float32Array(cols * rows * 3);
    const dx = aspect / (cols - 1), dy = 1 / (rows - 1);
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const i = y * cols + x;
      pos.set([-aspect / 2 + x * dx, 0.5 - y * dy, h[i] * RELIEF], i * 3);
      uv.set([x / (cols - 1), y / (rows - 1)], i * 2);
      const zl = h[y * cols + Math.max(0, x - 1)], zr = h[y * cols + Math.min(cols - 1, x + 1)];
      const zu = h[Math.max(0, y - 1) * cols + x], zd = h[Math.min(rows - 1, y + 1) * cols + x];
      const gx = ((zr - zl) * RELIEF) / (2 * dx), gy = ((zu - zd) * RELIEF) / (2 * dy);
      const len = Math.hypot(gx, gy, 1);
      nor.set([-gx / len, -gy / len, 1 / len], i * 3);
    }
    const index = new (rows * cols > 65535 ? Uint32Array : Uint16Array)((cols - 1) * (rows - 1) * 6);
    let k = 0;
    for (let y = 0; y < rows - 1; y++) for (let x = 0; x < cols - 1; x++) {
      const a = y * cols + x, b = a + 1, c = a + cols, d = c + 1;
      index.set([a, c, b, b, c, d], k); k += 6;
    }
    const buffer = (data, target = gl.ARRAY_BUFFER) => {
      const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, data, gl.STATIC_DRAW); return b;
    };
    return { pos: buffer(pos), uv: buffer(uv), nor: buffer(nor), index: buffer(index, gl.ELEMENT_ARRAY_BUFFER), count: index.length, type: index instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT };
  }

  function program(gl) {
    const shader = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(p, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }

  // One shared pointer: the portrait looks toward it while it moves.
  const pointer = { x: 0, y: 0, at: -1e9 };
  addEventListener('pointermove', (e) => {
    pointer.x = (e.clientX / innerWidth) * 2 - 1;
    pointer.y = (e.clientY / innerHeight) * 2 - 1;
    pointer.at = performance.now();
  }, { passive: true });

  /**
   * The relief itself, independent of any page: a WebGL canvas showing the
   * cut-out at a given yaw and pitch. Poster mounts it over the portrait; the
   * builder's Reel export draws it frame by frame. Returns null when the depth
   * map is unusable or WebGL is missing.
   */
  function createRenderer(photo, depth) {
    const aspect = photo.naturalWidth / photo.naturalHeight;
    const cols = GRID, rows = Math.max(2, Math.round(GRID / aspect));
    const h = heights(photo, depth, cols, rows);
    if (!h) return null;

    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl', { premultipliedAlpha: true, antialias: true, alpha: true, preserveDrawingBuffer: true })
      || canvas.getContext('experimental-webgl');
    if (!gl) return null;
    if (h.length > 65535 && !gl.getExtension('OES_element_index_uint')) return null;

    const prog = program(gl);
    gl.useProgram(prog);
    const mesh = buildMesh(gl, h, cols, rows, aspect);
    const attr = (name, buf, size) => {
      const loc = gl.getAttribLocation(prog, name);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    };
    attr('aPos', mesh.pos, 3); attr('aUv', mesh.uv, 2); attr('aNormal', mesh.nor, 3);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.index);

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, photo);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const u = (name) => gl.getUniformLocation(prog, name);
    const uYaw = u('uYaw'), uPitch = u('uPitch');
    gl.uniform1f(u('uPivot'), RELIEF * 0.45);
    gl.uniform1f(u('uCamera'), CAMERA);
    gl.uniform2f(u('uScale'), 2 / (aspect * (1 + 2 * PAD_X)), 2 / (1 + 2 * PAD_Y));
    gl.uniform1i(u('uTex'), 0);

    return {
      canvas,
      gl,
      /** The canvas covers the portrait plus PAD_X / PAD_Y on each side. */
      pad: { x: PAD_X, y: PAD_Y },
      aspect,
      resize(width, height) {
        canvas.width = Math.max(1, Math.round(width)); canvas.height = Math.max(1, Math.round(height));
        gl.viewport(0, 0, canvas.width, canvas.height);
      },
      draw(yaw, pitch) {
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.uniform1f(uYaw, yaw); gl.uniform1f(uPitch, pitch);
        gl.drawElements(gl.TRIANGLES, mesh.count, mesh.type, 0);
      },
    };
  }

  async function mount(box, img, depthUrl) {
    if (!box || !img || !depthUrl) return false;
    try {
      const [photo, depth] = await Promise.all([loadImage(img.currentSrc || img.src), loadImage(depthUrl)]);
      const renderer = createRenderer(photo, depth);
      if (!renderer) return false;
      const { canvas } = renderer;
      canvas.className = 'portrait-3d';
      canvas.setAttribute('aria-hidden', 'true');

      const place = () => {
        const w = img.offsetWidth, hgt = img.offsetHeight;
        if (!w || !hgt) return;
        const dpr = Math.min(devicePixelRatio || 1, 2);
        const cw = w * (1 + 2 * PAD_X), ch = hgt * (1 + 2 * PAD_Y);
        Object.assign(canvas.style, {
          position: 'absolute', left: `${img.offsetLeft - w * PAD_X}px`, top: `${img.offsetTop - hgt * PAD_Y}px`,
          width: `${cw}px`, height: `${ch}px`, pointerEvents: 'none',
        });
        renderer.resize(cw * dpr, ch * dpr);
      };

      box.appendChild(canvas);
      place();
      new ResizeObserver(place).observe(img);

      let visible = true, yaw = 0, pitch = 0, last = performance.now(), frame = 0;
      const draw = (now) => {
        frame = 0;
        const dt = Math.min(0.05, (now - last) / 1000); last = now;
        const following = now - pointer.at < 2500;
        const targetYaw = following ? pointer.x * FOLLOW : Math.sin(now / 1000 * 0.9) * SWAY;
        const targetPitch = following ? pointer.y * 0.1 : Math.sin(now / 1000 * 0.6) * 0.03;
        const ease = 1 - Math.exp(-dt * (following ? 5 : 2.2));
        yaw += (targetYaw - yaw) * ease; pitch += (targetPitch - pitch) * ease;
        renderer.draw(yaw, pitch);
        if (visible && !document.hidden) frame = requestAnimationFrame(draw);
      };
      new IntersectionObserver(([entry]) => {
        visible = entry.isIntersecting;
        if (visible && !frame) { last = performance.now(); frame = requestAnimationFrame(draw); }
      }).observe(box);
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && visible && !frame) { last = performance.now(); frame = requestAnimationFrame(draw); }
      });
      canvas.addEventListener('webglcontextlost', () => { cancelAnimationFrame(frame); canvas.remove(); box.classList.remove('turning'); });

      draw(performance.now());
      box.classList.add('turning');
      return true;
    } catch (error) {
      console.warn('[poster] 3D portrait unavailable', error);
      return false;
    }
  }

  window.GitSkinsDepthPortrait = { mount, createRenderer, loadImage, SWAY };
})();
