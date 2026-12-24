// The 3D half of the overlay: two metal braces that hold the card, symbols
// orbiting the avatar, and the glyph streams between them. Decorative only:
// overlay.js keeps working, with flat braces, if this file fails.
//
// The z = 0 plane maps one-to-one to CSS pixels, so everything lines up with the
// page. Each burst of glyphs is a single instanced draw whose motion is computed
// in the vertex shader. Rendering stops while there is no card.

import {
  BackSide,
  BoxGeometry,
  BufferAttribute,
  CanvasTexture,
  CircleGeometry,
  Color,
  CustomBlending,
  DirectionalLight,
  DoubleSide,
  ExtrudeGeometry,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  NoColorSpace,
  OneFactor,
  OneMinusSrcAlphaFactor,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  Scene,
  ShaderMaterial,
  Shape,
  TorusGeometry,
  Vector2,
  WebGLRenderer,
} from "./vendor/three/three.module.js";

const SYMBOLS = ["{", "}", "<", ">", "/", ";", "=>", "( )", "[ ]", "#", "&&", "||", "!=", "::", "0", "1"];
const ATLAS_SIDE = 4;
const ATLAS_CELL = 128;

const FIELD_OF_VIEW = 40;
const LAYERS = 5; // stacked copies that give each glyph visible thickness
const MAX_WORD_GLYPHS = 130;
const MAX_PIXEL_RATIO = 2;

// Twice in a row slower than this and the overlay switches to the simple
// animation. OBS sources often run at 30 fps (33 ms), which must pass.
const SLOW_FRAME_MS = 60;
const SLOW_BURSTS_ALLOWED = 1;

const MOTION = { land: 0, cross: 1, scatter: 2, orbit: 3 };
const PALETTES = {
  comment: { main: "#9b7cff", second: "#6a72ff", spark: "#56d9ff" },
  manual: { main: "#56d9ff", second: "#3b8cf5", spark: "#b9a4ff" },
};

const vertexShader = /* glsl */ `
  #define ORBIT_SPEED 0.00055

  attribute vec3 aFrom;
  attribute vec3 aBend;
  attribute vec3 aTo;
  attribute vec4 aSpin;  // axis, radians
  attribute vec4 aLife;  // delay, travel, linger (ms), size (px)
  attribute vec3 aLook;  // symbol, tint, opacity

  uniform float uTime;
  uniform float uMotion;
  uniform float uFade;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vTint;
  varying float vLayer;

  vec3 rotate(vec3 v, vec3 axis, float angle) {
    float c = cos(angle);
    return v * c + cross(axis, v) * sin(angle) + axis * dot(axis, v) * (1.0 - c);
  }

  void main() {
    vUv = (uv + vec2(mod(aLook.x, ${ATLAS_SIDE}.0), floor(aLook.x / ${ATLAS_SIDE}.0))) / ${ATLAS_SIDE}.0;
    vTint = aLook.y;
    vLayer = position.z / 0.16 + 0.5;

    if (uMotion > 2.5) {
      // Orbit: aTo holds radius and phase. Always faces the viewer.
      float angle = aTo.y + uTime * ORBIT_SPEED;
      vec4 seat = modelViewMatrix * vec4(cos(angle) * aTo.x, 0.0, sin(angle) * aTo.x, 1.0);
      vAlpha = uFade * aLook.z;
      gl_Position = projectionMatrix * (seat + vec4(position * aLife.w, 0.0));
      return;
    }

    float age = uTime - aLife.x;
    float p = clamp(age / aLife.y, 0.0, 1.0);
    float linger = clamp((age - aLife.y) / aLife.z, 0.0, 1.0);

    float eased;
    float turn;
    float scale = 1.0;
    float alpha = smoothstep(0.0, 0.2, p) * (1.0 - linger);

    if (uMotion < 0.5) {
      eased = 1.0 - pow(1.0 - p, 3.0);
      turn = 1.0 - eased;
      scale = mix(1.0, 0.5, linger);
    } else if (uMotion < 1.5) {
      eased = p * p * (3.0 - 2.0 * p);
      turn = sin(eased * 3.14159265);
      scale = mix(1.0, 0.5, linger);
    } else {
      eased = 1.0 - pow(1.0 - p, 2.2);
      turn = eased;
      scale = mix(0.7, 1.0, eased);
      alpha = smoothstep(0.0, 0.08, p) * (1.0 - smoothstep(0.35, 1.0, p));
    }

    vec3 centre = mix(mix(aFrom, aBend, eased), mix(aBend, aTo, eased), eased);
    vec3 local = rotate(position * aLife.w * scale, aSpin.xyz, aSpin.w * turn);

    vAlpha = alpha * aLook.z * uFade;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(centre + local, 1.0);
  }
`;

const fragmentShader = /* glsl */ `
  uniform sampler2D uAtlas;
  uniform vec3 uMain;
  uniform vec3 uSecond;
  uniform vec3 uSpark;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vTint;
  varying float vLayer;

  void main() {
    vec4 glyph = texture2D(uAtlas, vUv); // r: sharp shape, g: blurred halo
    vec3 tint = vTint > 0.8 ? uSpark : mix(uMain, uSecond, vTint);
    float front = step(0.99, vLayer);

    vec3 face = mix(tint * mix(0.35, 0.7, vLayer), mix(tint, vec3(1.0), 0.4), front);
    float halo = glyph.g * 0.45 * front * (1.0 - glyph.r);

    // Premultiplied, as both the canvas and OBS expect.
    gl_FragColor = vec4(face * glyph.r + tint * halo, glyph.r + halo) * vAlpha;
    if (gl_FragColor.a < 0.004) discard;
  }
`;

// Braces, in design pixels.
const BRACE = { width: 42, tip: 22, thickness: 15, depth: 20, closedHeight: 170, closedGap: 34 };

export function createEffects(canvas, { onUnusable }) {
  const renderer = new WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    failIfMajorPerformanceCaveat: true, // software rendering would stutter on stream
  });
  renderer.setClearColor(0x000000, 0);

  const scene = new Scene();
  scene.environment = createStudio(renderer);
  const light = new DirectionalLight(0xffffff, 2.2);
  light.position.set(-0.5, 1, 0.9);
  scene.add(light);
  const camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 1, 10000);
  const atlas = createAtlas();

  // Uses CSS pixels from the page's top-left corner, with y pointing up.
  const world = new Group();
  scene.add(world);
  const bursts = new Group();
  world.add(bursts);

  let braces = null;
  let orbit = null;
  let clock = 0;
  let rate = 1;
  let events = [];

  let frame = 0;
  let previousFrameAt = 0;
  let frameTimes = [];
  let slowTransitions = 0;
  let usable = true;

  canvas.addEventListener("webglcontextlost", () => giveUp("WebGL context lost"));
  warmUp();

  function giveUp(reason) {
    if (!usable) {
      return;
    }
    usable = false;
    cancelAnimationFrame(frame);
    onUnusable(reason);
  }

  // Compile every shader now, not during the first message.
  function warmUp() {
    resize();
    const layout = {
      unit: 1,
      manual: false,
      body: { x: 0, y: 0, width: 600, height: 200 },
      braceGap: 40,
      avatar: { x: 60, y: 0, radius: 60 },
      words: [],
    };
    addBurst([createGlyph({ size: 0 })], MOTION.land, layout);
    const warmBurst = bursts.children[0];
    showBraces(layout, 0);
    showOrbit(layout, 0);
    renderer.render(scene, camera);
    renderer.clear();
    // Its material is deliberately not disposed: three.js drops a shader program
    // with its last material, and every burst would then recompile it.
    bursts.remove(warmBurst);
    warmBurst.geometry.dispose();
    reset();
  }

  function resize() {
    const width = window.innerWidth;
    const height = window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.position.z = height / 2 / Math.tan((FIELD_OF_VIEW * Math.PI) / 360);
    camera.updateProjectionMatrix();
    world.position.set(-width / 2, height / 2, 0);
  }

  /* ---------- Render loop ---------- */

  function begin() {
    resize();
    canvas.hidden = false;
    frameTimes = [];
    if (!frame) {
      previousFrameAt = 0;
      frame = requestAnimationFrame(render);
    }
  }

  function render() {
    const now = performance.now();
    if (previousFrameAt) {
      const elapsed = now - previousFrameAt;
      clock += elapsed * rate;
      if (bursts.children.length) {
        frameTimes.push(elapsed);
      }
    }
    previousFrameAt = now;

    const due = events.filter((event) => event.at <= clock);
    events = events.filter((event) => event.at > clock);
    due.sort((first, second) => first.at - second.at).forEach((event) => event.run());

    for (const mesh of [...bursts.children]) {
      const age = clock - mesh.userData.startedAt;
      mesh.material.uniforms.uTime.value = age;
      if (age > mesh.userData.lifetime) {
        disposeOf(mesh);
        if (!bursts.children.length) {
          judgeSpeed();
        }
      }
    }
    if (!usable) {
      return;
    }
    braces?.update(clock);
    orbit?.update(clock);
    renderer.render(scene, camera);

    if (bursts.children.length || braces || events.length) {
      frame = requestAnimationFrame(render);
    } else {
      frame = 0;
      canvas.hidden = true;
    }
  }

  function judgeSpeed() {
    if (document.hidden || frameTimes.length < 2) {
      return;
    }
    const average = frameTimes.reduce((sum, time) => sum + time, 0) / frameTimes.length;
    frameTimes = [];
    slowTransitions = average > SLOW_FRAME_MS ? slowTransitions + 1 : 0;
    if (slowTransitions > SLOW_BURSTS_ALLOWED) {
      giveUp(`3D is too slow here (${Math.round(average)} ms per frame)`);
    }
  }

  function at(time, run) {
    events.push({ at: time, run });
  }

  function disposeOf(object) {
    object.removeFromParent();
    object.traverse((child) => {
      child.geometry?.dispose();
      child.material?.map?.dispose();
      child.material?.dispose();
    });
  }

  function reset() {
    [...bursts.children].forEach(disposeOf);
    events = [];
    hideBraces();
    hideOrbit();
  }

  /* ---------- Braces ---------- */

  function showBraces(layout, start) {
    hideBraces();
    braces = createBraces(layout, start);
    world.add(braces.object);
  }

  function hideBraces() {
    if (braces) {
      disposeOf(braces.object);
      braces = null;
    }
  }

  function showOrbit(layout, start) {
    hideOrbit();
    if (layout.avatar) {
      orbit = createOrbit(layout, start, atlas);
      world.add(orbit.object);
    }
  }

  function hideOrbit() {
    if (orbit) {
      disposeOf(orbit.object);
      orbit = null;
    }
  }

  /* ---------- Bursts ---------- */

  function addBurst(glyphs, motion, { manual }) {
    if (!glyphs.length) {
      return;
    }
    const mesh = new Mesh(
      createGlyphGeometry(glyphs),
      createGlyphMaterial(atlas, motion, paletteFor(manual)),
    );
    mesh.frustumCulled = false;
    mesh.renderOrder = 3;
    mesh.userData.startedAt = clock;
    mesh.userData.lifetime = Math.max(...glyphs.map(({ life }) => life[0] + life[1] + life[2]));
    bursts.add(mesh);
  }

  // From all over the scene into the shape of two closed braces.
  function gather(layout) {
    const { unit } = layout;
    const centre = centreOf(layout.body);
    const glyphs = Array.from({ length: 150 }, (_, index) => {
      const side = index % 2 ? 1 : -1;
      const [x, y] = pointOnBrace(Math.random(), BRACE.closedHeight);
      const target = [
        centre[0] + side * (BRACE.closedGap - x) * unit,
        centre[1] + y * unit,
        random(-10, 10) * unit,
      ];
      const angle = random(0, Math.PI * 2);
      const distance = random(320, 900) * unit;
      const from = [
        target[0] + Math.cos(angle) * distance * 1.3,
        target[1] + Math.sin(angle) * distance * 0.7,
        random(-900, 700) * unit,
      ];
      const travel = random(620, 900);
      const land = random(640, 960);
      return createGlyph({
        from,
        bend: swirl(from, target, centre, 0.55),
        to: target,
        turns: random(0.6, 1.4),
        delay: Math.max(0, land - travel),
        travel: Math.min(travel, land),
        linger: random(160, 300),
        size: glyphSize() * unit,
      });
    });
    addBurst(glyphs, MOTION.land, layout);
  }

  // Out of the nearest brace and into each word as it is typed.
  function feed(layout) {
    const { unit, body, braceGap } = layout;
    const middle = body.x + body.width / 2;
    const glyphs = pointsOnWords(layout.words, unit).map(({ point, at: arrival }) => {
      const fromLeft = point[0] < middle;
      const from = [
        fromLeft ? body.x - braceGap : body.x + body.width + braceGap,
        -(body.y + body.height * random(0.1, 0.9)),
        random(-20, 60) * unit,
      ];
      const land = arrival + random(-90, 30);
      const travel = random(520, 800);
      return createGlyph({
        from,
        bend: [
          mix(from[0], point[0], 0.4),
          point[1] + random(-110, 190) * unit,
          random(80, 420) * unit,
        ],
        to: point,
        turns: random(0.4, 1),
        delay: Math.max(0, land - travel),
        travel,
        linger: random(90, 170),
        size: glyphSize() * unit,
      });
    });
    addBurst(glyphs, MOTION.land, layout);
  }

  // The message comes apart and is pulled in as the braces shut.
  function swallow(layout, shut) {
    const { unit } = layout;
    const centre = centreOf(layout.body);
    const glyphs = pointsOnWords(layout.words, unit).map(({ point }) => {
      const delay = random(0, 260);
      return createGlyph({
        from: point,
        bend: [
          mix(point[0], centre[0], 0.35) + random(-80, 80) * unit,
          point[1] + random(-120, 220) * unit,
          random(80, 480) * unit,
        ],
        to: [centre[0] + random(-14, 14) * unit, centre[1] + random(-60, 60) * unit, 0],
        turns: random(0.3, 0.8),
        delay,
        travel: shut.start + shut.duration + random(-120, 30) - delay,
        linger: random(60, 120),
        size: glyphSize() * unit,
      });
    });
    addBurst(glyphs, MOTION.cross, layout);
  }

  function scatter(layout) {
    const { unit } = layout;
    const centre = centreOf(layout.body);
    const glyphs = Array.from({ length: 130 }, (_, index) => {
      const side = index % 2 ? 1 : -1;
      const [x, y] = pointOnBrace(Math.random(), BRACE.closedHeight);
      const from = [
        centre[0] + side * (BRACE.closedGap - x) * unit,
        centre[1] + y * unit,
        0,
      ];
      const angle = Math.atan2(from[1] - centre[1], from[0] - centre[0]) + random(-0.6, 0.6);
      const distance = random(140, 560) * unit;
      const to = [
        from[0] + Math.cos(angle) * distance,
        from[1] + Math.sin(angle) * distance * 0.8,
        random(-500, 560) * unit,
      ];
      return createGlyph({
        from,
        bend: swirl(from, to, centre, 0.35),
        to,
        turns: random(0.4, 1.1),
        delay: random(0, 90),
        travel: random(800, 1200),
        linger: 1,
        size: glyphSize() * unit,
      });
    });
    addBurst(glyphs, MOTION.scatter, layout);
  }

  // Times are in milliseconds from the call, on the same clock as overlay.js.
  return {
    compile({ open, avatarAt, ...layout }) {
      begin();
      const now = clock;
      gather(layout);
      feed(layout);
      showBraces(layout, now);
      braces.appear(now + 430, 520);
      braces.open(now + open.start, open.duration);
      at(now + avatarAt, () => showOrbit(layout, clock));
    },

    recompile({ from, to, shut, open, avatarAt }) {
      begin();
      const now = clock;
      const shutAt = now + shut.start + shut.duration;
      if (!braces) {
        showBraces(from, now);
        braces.rest();
      }
      orbit?.leave(now + 100, 400);
      swallow(from, shut);
      feed(to);
      braces.close(now + shut.start, shut.duration);
      at(shutAt, () => {
        hideOrbit();
        showBraces(to, clock);
        braces.moveFrom(from, shutAt, open.start - shut.start - shut.duration);
        braces.open(now + open.start, open.duration);
      });
      at(now + avatarAt, () => showOrbit(to, clock));
    },

    decompile({ shut, ...layout }) {
      begin();
      const now = clock;
      const shutAt = now + shut.start + shut.duration;
      if (!braces) {
        showBraces(layout, now);
        braces.rest();
      }
      orbit?.leave(now + 100, 400);
      swallow(layout, shut);
      braces.close(now + shut.start, shut.duration);
      braces.vanish(shutAt, 260);
      at(shutAt + 120, () => scatter(layout));
      at(shutAt + 280, () => {
        hideBraces();
        hideOrbit();
      });
    },

    setRate(next) {
      rate = next;
    },

    reset,
  };
}

/* ---------- Braces ---------- */

function createBraces({ body, braceGap, unit, manual }) {
  const height = body.height / unit;
  const palette = paletteFor(manual);
  const geometry = createBraceGeometry(height);
  const object = new Group();
  const pair = new Group();
  pair.scale.setScalar(unit);
  object.add(pair);

  const [left, right] = [-1, 1].map((side) => {
    const brace = new Group();
    const halo = createHalo(height, side < 0 ? palette.main : palette.spark);
    const material = new MeshPhysicalMaterial({
      color: side < 0 ? palette.main : palette.spark,
      metalness: 0.85,
      roughness: 0.24,
      clearcoat: 1,
      clearcoatRoughness: 0.15,
      emissive: side < 0 ? palette.main : palette.second,
      emissiveIntensity: 0.22,
      transparent: true,
    });
    const mesh = new Mesh(geometry, material);
    mesh.renderOrder = 2;
    const glow = new Mesh(
      halo.geometry,
      new MeshBasicMaterial({
        map: halo.texture,
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
      }),
    );
    // Behind the metal; the right brace is turned around, so its back is +z.
    glow.position.set(halo.offset, 0, side * BRACE.depth);
    glow.renderOrder = 1;
    brace.add(glow, mesh);
    pair.add(brace);
    return { brace, side, material, glow: glow.material };
  });

  const home = centreOf(body);
  const openGap = body.width / 2 / unit + braceGap / unit;
  const closedScale = BRACE.closedHeight / height;
  // openness and presence run 0..1; spin is in turns; the rest is an offset from home.
  const pose = { openness: 0, presence: 1, spin: 0, x: 0, y: 0 };
  const tweens = [];

  function tween(key, from, to, start, duration, ease = easeInOut) {
    tweens.push({ key, from, to, start, duration, ease });
  }

  return {
    object,

    appear(start, duration) {
      pose.presence = 0;
      tween("presence", 0, 1, start, duration, easeOut);
      tween("spin", -1, 0, start, duration + 250, easeOut);
    },
    open(start, duration) {
      tween("openness", 0, 1, start, duration);
    },
    close(start, duration) {
      tween("openness", 1, 0, start, duration);
    },
    rest() {
      pose.openness = 1;
    },
    // Travel, still shut, from where another card's braces met.
    moveFrom(other, start, duration) {
      const origin = centreOf(other.body);
      tween("x", origin[0] - home[0], 0, start, duration);
      tween("y", origin[1] - home[1], 0, start, duration);
      tween("spin", -1, 0, start, duration + 100);
      pose.x = origin[0] - home[0];
      pose.y = origin[1] - home[1];
    },
    vanish(start, duration) {
      tween("spin", 0, 0.6, start, duration, easeIn);
      tween("presence", 1, 0, start, duration, easeIn);
    },

    update(time) {
      for (const { key, from, to, start, duration, ease } of tweens) {
        if (time >= start) {
          pose[key] = mix(from, to, ease(clamp((time - start) / duration, 0, 1)));
        }
      }
      const { openness, presence, spin } = pose;
      object.position.set(home[0] + pose.x, home[1] + pose.y, 0);
      object.rotation.y = spin * Math.PI * 2;
      object.scale.setScalar(mix(0.6, 1, presence));

      const sway = Math.sin(time * 0.0011) * 0.13 * openness;
      for (const { brace, side, material, glow } of [left, right]) {
        // Follows overlay.js's clip exactly once past the closed gap.
        brace.position.x = side * Math.max(BRACE.closedGap, openGap * openness);
        brace.scale.setScalar(mix(closedScale, 1, openness));
        // A half turn makes the right brace a mirror of the left one.
        const lean = 0.42 * openness + Math.sin(openness * Math.PI) * 0.7;
        brace.rotation.y = (side > 0 ? Math.PI : 0) - side * lean + sway;
        material.opacity = presence;
        glow.opacity = presence * 0.55;
      }
    },
  };
}

// Half of a "{" from the end of its upper arm to its tip, as [point, direction].
function braceCentreline(height) {
  const { width, tip } = BRACE;
  const bend = Math.min(30, height / 4);
  const top = height / 2 - BRACE.thickness / 2;
  const samples = [];
  const curve = (a, b, c) => {
    for (let step = 0; step <= 14; step += 1) {
      const t = step / 14;
      const point = [0, 1].map((i) => (1 - t) ** 2 * a[i] + 2 * t * (1 - t) * b[i] + t ** 2 * c[i]);
      const slope = [0, 1].map((i) => (1 - t) * (b[i] - a[i]) + t * (c[i] - b[i]));
      const length = Math.hypot(...slope);
      samples.push([point, slope.map((value) => value / length)]);
    }
  };
  curve([width / 2 + 8, top], [0, top], [0, top - bend]);
  curve([0, bend], [0, 0], [-tip, 0]);
  return samples;
}

function createBraceGeometry(height) {
  const half = BRACE.thickness / 2;
  const samples = braceCentreline(height);
  const offset = (distance) => samples.map(([[x, y], [dx, dy]]) =>
    new Vector2(x + dy * distance, y - dx * distance));
  const outer = offset(half);
  // Where the two halves meet, keep the notch rather than letting them overlap.
  const inner = offset(-half).filter(({ y }) => y > 0.5);
  const mirrored = (points) => [...points].reverse().map(({ x, y }) => new Vector2(x, -y));

  const shape = new Shape([...outer, ...mirrored(outer), ...inner.map(({ x, y }) => new Vector2(x, -y)), ...[...inner].reverse()]);
  const geometry = new ExtrudeGeometry(shape, {
    depth: BRACE.depth,
    bevelEnabled: true,
    bevelThickness: 3.5,
    bevelSize: 2.5,
    bevelSegments: 4,
  });
  geometry.translate(0, 0, -BRACE.depth / 2);
  return geometry;
}

// A point on a "{" of the given height; `position` runs 0..1 from top to bottom.
function pointOnBrace(position, height) {
  const samples = braceCentreline(height);
  const upper = position < 0.5;
  const along = upper ? position * 2 : 2 - position * 2;
  const [x, y] = samples[Math.min(samples.length - 1, Math.floor(along * samples.length))][0];
  return [x, upper ? y : -y];
}

function createHalo(height, color) {
  const pad = 46;
  const width = BRACE.width + BRACE.tip + pad * 2;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height + pad * 2;
  const context = canvas.getContext("2d");
  context.filter = "blur(14px)";
  context.strokeStyle = color;
  context.lineWidth = BRACE.thickness + 8;
  const samples = braceCentreline(height).map(([point]) => point);
  for (const flip of [1, -1]) {
    context.beginPath();
    samples.forEach(([x, y]) => context.lineTo(x + BRACE.tip + pad, canvas.height / 2 - y * flip));
    context.stroke();
  }
  return {
    geometry: new PlaneGeometry(width, canvas.height),
    texture: new CanvasTexture(canvas),
    offset: width / 2 - BRACE.tip - pad,
  };
}

// Soft boxes for the metal to reflect.
function createStudio(renderer) {
  const studio = new Scene();
  const box = new BoxGeometry(1, 1, 1);
  const add = (color, intensity, position, size) => {
    const material = new MeshBasicMaterial({ color, side: BackSide });
    material.color.multiplyScalar(intensity);
    const mesh = new Mesh(box, material);
    mesh.position.set(...position);
    mesh.scale.set(...size);
    studio.add(mesh);
    return mesh;
  };
  add("#1a1730", 1, [0, 0, 0], [20, 20, 20]);
  for (const [color, intensity, position, size] of [
    ["#ffffff", 9, [0, 8, 3], [9, 0.5, 4]],
    ["#a48bff", 6, [-8, 1, 3], [0.5, 9, 3]],
    ["#56d9ff", 6, [8, 0, 3], [0.5, 9, 3]],
    ["#ffffff", 4, [2, 1, 9], [1.2, 9, 0.5]],
  ]) {
    add(color, intensity, position, size).material.side = DoubleSide;
  }
  const generator = new PMREMGenerator(renderer);
  const { texture } = generator.fromScene(studio, 0.03);
  generator.dispose();
  return texture;
}

/* ---------- Orbit ---------- */

// Symbols circling the avatar. An invisible hexagon the size of the avatar
// hides whatever passes behind it, although the avatar itself is HTML.
function createOrbit({ avatar, unit, manual }, start, atlas) {
  const palette = paletteFor(manual);
  const radius = avatar.radius * 1.36;
  const object = new Group();
  object.position.set(avatar.x, -avatar.y, 0);

  const mask = new Mesh(
    new CircleGeometry(avatar.radius, 6, Math.PI / 2),
    new MeshBasicMaterial({ colorWrite: false }),
  );
  mask.renderOrder = 0;

  const ring = new Group();
  ring.rotation.set(0.38, 0, -0.42);
  const track = new Mesh(
    new TorusGeometry(radius, 0.9 * unit, 6, 120),
    new MeshBasicMaterial({ color: palette.spark, transparent: true, depthWrite: false }),
  );
  track.rotation.x = Math.PI / 2;
  track.renderOrder = 1;

  const count = 9;
  const glyphs = Array.from({ length: count }, (_, index) => createGlyph({
    to: [radius, (index / count) * Math.PI * 2, 0],
    size: random(19, 25) * unit,
  }));
  const material = createGlyphMaterial(atlas, MOTION.orbit, palette);
  material.depthTest = true;
  const symbols = new Mesh(createGlyphGeometry(glyphs), material);
  symbols.frustumCulled = false;
  symbols.renderOrder = 1;
  ring.add(track, symbols);
  object.add(mask, ring);

  let leaving = null;
  return {
    object,
    leave(at, duration) {
      leaving = { at, duration };
    },
    update(time) {
      const arrival = easeOut(clamp((time - start) / 1100, 0, 1));
      const departure = leaving ? clamp((time - leaving.at) / leaving.duration, 0, 1) : 0;
      const fade = arrival * (1 - departure);
      ring.scale.setScalar(mix(0.5, 1, arrival) + departure * 0.3);
      ring.rotation.z = -0.42 + (1 - arrival) * 1.6;
      material.uniforms.uTime.value = time - start;
      material.uniforms.uFade.value = fade;
      track.material.opacity = fade * 0.5;
      mask.visible = fade > 0;
    },
  };
}

/* ---------- Glyphs ---------- */

// Mostly small, with a few large ones to sell the depth.
function glyphSize() {
  return Math.random() < 0.08 ? random(48, 72) : random(22, 40);
}

function createGlyph({
  from = [0, 0, 0],
  bend = from,
  to = from,
  turns = 0,
  delay = 0,
  travel = 1,
  linger = 1,
  size,
}) {
  // Mostly tumbling around the vertical axis keeps symbols recognisable.
  const axis = [random(-0.5, 0.5), 1, random(-0.35, 0.35)];
  const length = Math.hypot(...axis);
  const direction = Math.random() < 0.5 ? -1 : 1;
  return {
    from,
    bend,
    to,
    spin: [...axis.map((value) => value / length), turns * direction * Math.PI * 2],
    life: [delay, travel, linger, size],
    look: [Math.floor(Math.random() * SYMBOLS.length), Math.random(), random(0.65, 1)],
  };
}

// Positions are [x, y, z] with y pointing up, hence the negated screen y.

function centreOf({ x, y, width, height }) {
  return [x + width / 2, -(y + height / 2), 0];
}

function pointsOnWords(words, unit) {
  const total = words.reduce((sum, word) => sum + word.width, 0);
  const spacing = Math.max(13 * unit, total / MAX_WORD_GLYPHS);
  return words.flatMap(({ x, y, width, height, at }) =>
    Array.from({ length: Math.max(1, Math.round(width / spacing)) }, () => ({
      point: [x + Math.random() * width, -(y + height * random(0.25, 0.75)), 0],
      at,
    })),
  );
}

// A curve control point pushed sideways, so paths wind around the card.
function swirl(from, to, centre, strength) {
  const x = from[0] - centre[0];
  const y = from[1] - centre[1];
  return [
    (from[0] + to[0]) / 2 - y * strength,
    (from[1] + to[1]) / 2 + x * strength,
    from[2] * 0.4 + to[2] * 0.3,
  ];
}

/* ---------- Shared resources ---------- */

function paletteFor(manual) {
  return manual ? PALETTES.manual : PALETTES.comment;
}

function createGlyphGeometry(glyphs) {
  // Not shared between bursts: disposing one would free buffers another still draws.
  const quad = createLayeredQuad();
  const geometry = new InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.setAttribute("position", quad.position);
  geometry.setAttribute("uv", quad.uv);
  geometry.instanceCount = glyphs.length;
  for (const [name, size] of [["from", 3], ["bend", 3], ["to", 3], ["spin", 4], ["life", 4], ["look", 3]]) {
    const attribute = `a${name[0].toUpperCase()}${name.slice(1)}`;
    const values = new Float32Array(glyphs.flatMap((glyph) => glyph[name]));
    geometry.setAttribute(attribute, new InstancedBufferAttribute(values, size));
  }
  return geometry;
}

function createGlyphMaterial(atlas, motion, palette) {
  return new ShaderMaterial({
    vertexShader,
    fragmentShader,
    uniforms: {
      uAtlas: { value: atlas },
      uTime: { value: 0 },
      uMotion: { value: motion },
      uFade: { value: 1 },
      uMain: { value: rawColor(palette.main) },
      uSecond: { value: rawColor(palette.second) },
      uSpark: { value: rawColor(palette.spark) },
    },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: DoubleSide,
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
  });
}

function createLayeredQuad() {
  const positions = [];
  const uvs = [];
  const index = [];
  for (let layer = 0; layer < LAYERS; layer += 1) {
    const z = (layer / (LAYERS - 1) - 0.5) * 0.16;
    const first = layer * 4;
    // The atlas cell holds the symbol plus its halo, hence quads twice the glyph size.
    positions.push(-1, -1, z, 1, -1, z, 1, 1, z, -1, 1, z);
    uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
    index.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }
  return {
    index: new BufferAttribute(new Uint16Array(index), 1),
    position: new BufferAttribute(new Float32Array(positions), 3),
    uv: new BufferAttribute(new Float32Array(uvs), 2),
  };
}

function createAtlas() {
  const canvas = document.createElement("canvas");
  canvas.width = ATLAS_SIDE * ATLAS_CELL;
  canvas.height = ATLAS_SIDE * ATLAS_CELL;
  const context = canvas.getContext("2d");
  context.fillStyle = "#000";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.globalCompositeOperation = "lighter";
  context.textAlign = "center";
  context.textBaseline = "middle";

  SYMBOLS.forEach((symbol, index) => {
    const x = ((index % ATLAS_SIDE) + 0.5) * ATLAS_CELL;
    // Texture rows run bottom to top.
    const y = (ATLAS_SIDE - 0.5 - Math.floor(index / ATLAS_SIDE)) * ATLAS_CELL;
    const size = symbol.length > 1 ? 46 : 62;
    context.font = `700 ${size}px ui-monospace, Menlo, Consolas, monospace`;
    context.fillStyle = "#0f0";
    context.filter = "blur(9px)";
    context.fillText(symbol, x, y);
    context.filter = "none";
    context.fillStyle = "#f00";
    context.fillText(symbol, x, y);
  });

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = NoColorSpace;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.anisotropy = 4;
  return texture;
}

// The shader writes display colours directly, so skip three.js colour conversion.
function rawColor(hex) {
  return new Color().setStyle(hex, NoColorSpace);
}

/* ---------- Maths ---------- */

function random(min, max) {
  return min + Math.random() * (max - min);
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function mix(from, to, amount) {
  return from + (to - from) * amount;
}

// Matches easeInOutCss in overlay.js.
function easeInOut(t) {
  return t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
}

function easeOut(t) {
  return 1 - (1 - t) ** 3;
}

function easeIn(t) {
  return t ** 3;
}
