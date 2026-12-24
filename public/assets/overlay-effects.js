// The glyph bursts behind the overlay's compile / recompile / decompile
// transitions. Purely decorative: overlay.js keeps working if this file fails.
//
// The z = 0 plane maps one-to-one to CSS pixels, so glyphs can aim at real card
// and word positions. Each burst is a single instanced draw whose motion is
// computed in the vertex shader; the render loop stops when no burst is alive.

import {
  BufferAttribute,
  CanvasTexture,
  CustomBlending,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  NoColorSpace,
  OneFactor,
  OneMinusSrcAlphaFactor,
  PerspectiveCamera,
  Scene,
  ShaderMaterial,
  Color,
  DoubleSide,
  WebGLRenderer,
} from "./vendor/three/three.module.js";

const SYMBOLS = ["{", "}", "<", ">", "/", ";", "=>", "( )", "[ ]", "#", "&&", "||", "!=", "::", "0", "1"];
const ATLAS_SIDE = 4;
const ATLAS_CELL = 128;

const FIELD_OF_VIEW = 40;
const LAYERS = 5; // stacked copies that give each glyph visible thickness
const MAX_WORD_GLYPHS = 190;
const MAX_PIXEL_RATIO = 2;

// Twice in a row slower than this and the overlay switches to the simple
// animation. OBS sources often run at 30 fps (33 ms), which must pass.
const SLOW_FRAME_MS = 60;
const SLOW_BURSTS_ALLOWED = 1;

const MOTION = { compile: 0, recompile: 1, decompile: 2 };
const PALETTES = {
  comment: { main: "#9b7cff", second: "#6a72ff", spark: "#56d9ff" },
  manual: { main: "#56d9ff", second: "#3b8cf5", spark: "#b9a4ff" },
};

const vertexShader = /* glsl */ `
  attribute vec3 aFrom;
  attribute vec3 aBend;
  attribute vec3 aTo;
  attribute vec4 aSpin;  // axis, radians
  attribute vec4 aLife;  // delay, travel, linger (ms), size (px)
  attribute vec3 aLook;  // symbol, tint, opacity

  uniform float uTime;
  uniform float uMotion;

  varying vec2 vUv;
  varying float vAlpha;
  varying float vTint;
  varying float vLayer;

  vec3 rotate(vec3 v, vec3 axis, float angle) {
    float c = cos(angle);
    return v * c + cross(axis, v) * sin(angle) + axis * dot(axis, v) * (1.0 - c);
  }

  void main() {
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

    vUv = (uv + vec2(mod(aLook.x, ${ATLAS_SIDE}.0), floor(aLook.x / ${ATLAS_SIDE}.0))) / ${ATLAS_SIDE}.0;
    vAlpha = alpha * aLook.z;
    vTint = aLook.y;
    vLayer = position.z / 0.16 + 0.5;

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

export function createEffects(canvas, { onUnusable }) {
  const renderer = new WebGLRenderer({
    canvas,
    alpha: true,
    antialias: true,
    failIfMajorPerformanceCaveat: true, // software rendering would stutter on stream
  });
  renderer.setClearColor(0x000000, 0);

  const scene = new Scene();
  const bursts = new Group();
  scene.add(bursts);
  const camera = new PerspectiveCamera(FIELD_OF_VIEW, 1, 1, 10000);
  const atlas = createAtlas();

  let frame = 0;
  let previousFrameAt = 0;
  let frameTimes = [];
  let slowBursts = 0;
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

  // Compile the shader and upload the atlas now, not during the first message.
  function warmUp() {
    resize();
    const mesh = createBurst([createGlyph({ size: 0 })], MOTION.compile, PALETTES.comment);
    bursts.add(mesh);
    renderer.render(scene, camera);
    renderer.clear();
    // Its material is deliberately not disposed: three.js drops a shader program
    // with its last material, and every burst would then recompile it.
    bursts.remove(mesh);
    mesh.geometry.dispose();
  }

  function resize() {
    const width = window.innerWidth;
    const height = window.innerHeight;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.position.z = height / 2 / Math.tan((FIELD_OF_VIEW * Math.PI) / 360);
    camera.updateProjectionMatrix();
    // Lets glyph positions use CSS pixels from the top-left corner.
    bursts.position.set(-width / 2, height / 2, 0);
  }

  function play(glyphs, motion, manual) {
    if (!usable) {
      return;
    }
    resize();
    canvas.hidden = false;
    const mesh = createBurst(glyphs, motion, manual ? PALETTES.manual : PALETTES.comment);
    mesh.userData.startedAt = performance.now();
    bursts.add(mesh);

    if (!frame) {
      previousFrameAt = 0;
      frameTimes = [];
      frame = requestAnimationFrame(render);
    }
  }

  function render() {
    const now = performance.now();
    if (previousFrameAt) {
      frameTimes.push(now - previousFrameAt);
    }
    previousFrameAt = now;

    for (const mesh of [...bursts.children]) {
      const age = now - mesh.userData.startedAt;
      if (age > mesh.userData.lifetime) {
        removeBurst(mesh);
      } else {
        mesh.material.uniforms.uTime.value = age;
      }
    }
    renderer.render(scene, camera);

    if (bursts.children.length) {
      frame = requestAnimationFrame(render);
    } else {
      frame = 0;
      canvas.hidden = true;
      judgeSpeed();
    }
  }

  function judgeSpeed() {
    if (document.hidden || frameTimes.length < 2) {
      return;
    }
    const average = frameTimes.reduce((sum, time) => sum + time, 0) / frameTimes.length;
    slowBursts = average > SLOW_FRAME_MS ? slowBursts + 1 : 0;
    if (slowBursts > SLOW_BURSTS_ALLOWED) {
      giveUp(`3D is too slow here (${Math.round(average)} ms per frame)`);
    }
  }

  function createBurst(glyphs, motion, palette) {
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

    const material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uAtlas: { value: atlas },
        uTime: { value: 0 },
        uMotion: { value: motion },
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

    const mesh = new Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.userData.lifetime = Math.max(...glyphs.map(({ life }) => life[0] + life[1] + life[2]));
    return mesh;
  }

  function removeBurst(mesh) {
    bursts.remove(mesh);
    mesh.geometry.dispose();
    mesh.material.dispose();
  }

  return {
    // Glyphs stream in from depth, land along the edge as it is traced and on
    // each word as it appears.
    compile({ card, words, trace, manual, unit }) {
      const centre = centreOf(card);
      const glyphs = [];
      const flyTo = (target, land, size, linger) => {
        const travel = Math.min(land, random(380, 620));
        const angle = random(0, Math.PI * 2);
        const distance = random(260, 720) * unit;
        const from = [
          target[0] + Math.cos(angle) * distance * 1.3,
          target[1] + Math.sin(angle) * distance * 0.8,
          random(-800, 700) * unit,
        ];
        glyphs.push(createGlyph({
          from,
          bend: swirl(from, target, centre, 0.45),
          to: target,
          turns: random(0.6, 1.6),
          delay: land - travel,
          travel,
          linger,
          size: size * unit,
        }));
      };

      const edgeCount = Math.round(clamp((card.width + card.height) / (15 * unit), 40, 100));
      for (let index = 0; index < edgeCount; index += 1) {
        const position = (index + Math.random()) / edgeCount;
        const land = trace.start + trace.duration * position + random(0, 240);
        flyTo(pointOnEdge(card, position), land, glyphSize(), random(180, 300));
      }
      for (const { point, at } of pointsOnWords(words, unit)) {
        // Gone by the time the word is solid, so they never get in the way of reading.
        flyTo(point, at + random(-60, 40), glyphSize(), random(70, 150));
      }
      play(glyphs, MOTION.compile, manual);
    },

    // The old text lifts off toward the viewer and lands as the new text.
    recompile({ from, to, manual, unit }) {
      const starts = shuffle(pointsOnWords(from.words, unit));
      const ends = pointsOnWords(to.words, unit);
      const count = Math.max(starts.length, ends.length);
      const glyphs = Array.from({ length: count }, (_, index) => {
        const start = starts[index % starts.length].point;
        const end = ends[index % ends.length];
        const land = end.at + random(-60, 40);
        const delay = random(0, 110);
        return createGlyph({
          from: start,
          bend: [
            (start[0] + end.point[0]) / 2 + random(-90, 90) * unit,
            (start[1] + end.point[1]) / 2 + random(40, 240) * unit,
            random(60, 520) * unit,
          ],
          to: end.point,
          turns: random(0.2, 0.6),
          delay,
          travel: land - delay,
          linger: random(70, 150),
          size: glyphSize() * unit,
        });
      });
      play(glyphs, MOTION.recompile, manual);
    },

    decompile({ card, words, manual, unit }) {
      const centre = centreOf(card);
      const edge = Array.from({ length: 70 }, () => pointOnEdge(card, Math.random()));
      const text = pointsOnWords(words, unit).map(({ point }) => point);
      const glyphs = [...edge, ...text].map((from) => {
        const angle = Math.atan2(from[1] - centre[1], from[0] - centre[0]) + random(-0.7, 0.7);
        const distance = random(90, 360) * unit;
        const to = [
          from[0] + Math.cos(angle) * distance,
          from[1] + Math.sin(angle) * distance + random(20, 120) * unit,
          random(-420, 460) * unit,
        ];
        return createGlyph({
          from,
          bend: swirl(from, to, centre, 0.25),
          to,
          turns: random(0.3, 0.9),
          delay: random(0, 130),
          travel: random(360, 480),
          linger: 1,
          size: glyphSize() * unit,
        });
      });
      play(glyphs, MOTION.decompile, manual);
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

// `position` runs 0..1 clockwise from the top-left corner, like the SVG edge trace.
function pointOnEdge({ x, y, width, height }, position) {
  let distance = position * 2 * (width + height);
  if (distance < width) {
    return [x + distance, -y, 0];
  }
  distance -= width;
  if (distance < height) {
    return [x + width, -(y + distance), 0];
  }
  distance -= height;
  if (distance < width) {
    return [x + width - distance, -(y + height), 0];
  }
  distance -= width;
  return [x, -(y + height - distance), 0];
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

function shuffle(items) {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}
