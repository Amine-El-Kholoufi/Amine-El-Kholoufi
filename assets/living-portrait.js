/*
 * Living portraits: plays the build's AI portrait video (generated on a chroma
 * green background, see src/lib/portfolio-motion.ts) through a WebGL key, so
 * the page shows through around the person: Poster's giant word sits behind
 * them, Spotlight's red hero surrounds them.
 *
 *   GitSkinsLivingPortrait.mount(box, img, {
 *     src, frame: { x, y, w, h },   // the person's box in the 9:16 video
 *     sound: false,                  // true for the talking intro
 *     autoplay: 'visible' | 'load' | 'none',
 *     delay: 0,                      // ms to wait first, e.g. for an entrance animation
 *   }) → Promise<controller | null>
 *
 * The flat cut-out <img> keeps the layout; the canvas is placed over it so the
 * video's person lines up with the photo, with room around it for the head to
 * turn. Returns null (and leaves the image alone) when anything is missing.
 */
(() => {
  const MARGIN_X = 0.16;   // extra video sampled either side of the person box
  const MARGIN_TOP = 0.1;

  const VERT = `
    attribute vec2 aPos; varying vec2 vUv; uniform vec4 uCrop;
    void main() {
      vec2 t = aPos * 0.5 + 0.5;
      vUv = vec2(uCrop.x + t.x * uCrop.z, uCrop.y + (1.0 - t.y) * uCrop.w);
      gl_Position = vec4(aPos, 0.0, 1.0);
    }`;
  // Key in YCbCr against the generated green, with a soft edge and despill.
  const FRAG = `
    precision mediump float;
    uniform sampler2D uVideo; uniform vec3 uKey; varying vec2 vUv;
    vec2 chroma(vec3 c) { return vec2(-0.1687 * c.r - 0.3313 * c.g + 0.5 * c.b, 0.5 * c.r - 0.4187 * c.g - 0.0813 * c.b); }
    void main() {
      vec4 c = texture2D(uVideo, vUv);
      float d = distance(chroma(c.rgb), chroma(uKey));
      float a = smoothstep(0.11, 0.2, d);
      float spill = max(0.0, c.g - max(c.r, c.b));
      vec3 rgb = c.rgb - vec3(0.0, spill * 0.9, 0.0) + vec3(spill * 0.25);
      gl_FragColor = vec4(rgb * a, a);
    }`;

  function compile(gl) {
    const make = (type, src) => {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const p = gl.createProgram();
    gl.attachShader(p, make(gl.VERTEX_SHADER, VERT));
    gl.attachShader(p, make(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }

  function cropFor(frame) {
    const x = Math.max(0, frame.x - frame.w * MARGIN_X);
    const y = Math.max(0, frame.y - frame.h * MARGIN_TOP);
    const right = Math.min(1, frame.x + frame.w * (1 + MARGIN_X));
    const bottom = Math.min(1, frame.y + frame.h);
    return { x, y, w: right - x, h: bottom - y };
  }

  async function mount(box, img, options) {
    const { src, frame, sound = false, autoplay = 'visible', delay = 0 } = options || {};
    if (!box || !img || !src || !frame || !(frame.w > 0 && frame.h > 0)) return null;
    const video = document.createElement('video');
    Object.assign(video, { muted: true, playsInline: true, preload: 'auto', crossOrigin: 'anonymous', loop: false });
    video.setAttribute('playsinline', '');
    video.setAttribute('muted', '');
    video.src = src;

    const canvas = document.createElement('canvas');
    canvas.className = 'portrait-live';
    canvas.setAttribute('aria-hidden', 'true');
    const gl = canvas.getContext('webgl', { premultipliedAlpha: true, alpha: true });
    if (!gl) return null;
    try {
      await new Promise((resolve, reject) => {
        video.addEventListener('loadeddata', resolve, { once: true });
        video.addEventListener('error', () => reject(new Error('video failed')), { once: true });
        setTimeout(() => reject(new Error('video timeout')), 20000);
      });
    } catch (error) {
      console.warn('[living-portrait] video unavailable', error);
      return null;
    }

    const prog = compile(gl);
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const crop = cropFor(frame);
    gl.uniform4f(gl.getUniformLocation(prog, 'uCrop'), crop.x, crop.y, crop.w, crop.h);
    gl.uniform3f(gl.getUniformLocation(prog, 'uKey'), 0.063, 0.965, 0.094);
    gl.uniform1i(gl.getUniformLocation(prog, 'uVideo'), 0);

    const draw = () => {
      if (video.readyState < 2) return;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    // Map the person box onto the photo's rendered box; margins spill around it.
    const place = () => {
      const w = img.offsetWidth, h = img.offsetHeight;
      if (!w || !h) return;
      const sx = w / frame.w, sy = h / frame.h;       // CSS px per unit of video
      const left = img.offsetLeft - (frame.x - crop.x) * sx;
      const top = img.offsetTop - (frame.y - crop.y) * sy;
      const cw = crop.w * sx, ch = crop.h * sy;
      const dpr = Math.min(devicePixelRatio || 1, 2);
      Object.assign(canvas.style, { position: 'absolute', left: `${left}px`, top: `${top}px`, width: `${cw}px`, height: `${ch}px`, pointerEvents: 'none' });
      canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
      gl.viewport(0, 0, canvas.width, canvas.height);
      draw();
    };

    box.appendChild(canvas);
    place();
    new ResizeObserver(place).observe(img);
    box.classList.add('living');

    let raf = 0;
    const loop = () => {
      draw();
      if (!video.paused && !video.ended) {
        raf = video.requestVideoFrameCallback ? video.requestVideoFrameCallback(loop) : requestAnimationFrame(loop);
      }
    };
    video.addEventListener('play', () => { cancelAnimationFrame(raf); loop(); });
    // The decoded frame is not always ready at 'seeked'; paint on the next one.
    video.addEventListener('seeked', () => (video.requestVideoFrameCallback ? video.requestVideoFrameCallback(draw) : draw()));
    video.addEventListener('ended', draw);
    canvas.addEventListener('webglcontextlost', () => { video.pause(); canvas.remove(); box.classList.remove('living'); });
    draw();

    let played = false;
    const start = () => {
      if (played) return;
      played = true;
      setTimeout(() => video.play().catch(() => { played = false; }), delay);
    };
    if (autoplay === 'load') start();
    else if (autoplay === 'visible') {
      new IntersectionObserver(([entry], observer) => {
        if (entry.intersectionRatio >= 0.45) { start(); observer.disconnect(); }
      }, { threshold: [0, 0.45, 1] }).observe(box);
    }

    const controller = {
      video,
      play: () => { video.currentTime = 0; return video.play(); },
      /** Sound needs a user gesture; turning it on restarts the intro so it is heard from the start. */
      setSound(on) {
        if (!sound) return;
        video.muted = !on;
        if (on && (video.ended || video.currentTime > 0.5)) video.currentTime = 0;
        if (on && video.paused) video.play().catch(() => {});
      },
    };
    box.gitskinsLivingPortrait = controller;
    return controller;
  }

  window.GitSkinsLivingPortrait = { mount };
})();
