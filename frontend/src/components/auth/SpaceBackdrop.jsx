import { useEffect, useRef } from "preact/hooks";

function starSprite(color) {
  const sprite = document.createElement("canvas");
  sprite.width = sprite.height = 96;
  const ctx = sprite.getContext("2d");
  const light = ctx.createRadialGradient(48, 48, 0, 48, 48, 48);
  light.addColorStop(0, "#fff");
  light.addColorStop(0.08, color);
  light.addColorStop(0.14, color + "9c");
  light.addColorStop(0.26, color + "28");
  light.addColorStop(0.56, color + "09");
  light.addColorStop(1, color + "00");
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, 96, 96);
  return sprite;
}

function drawBeacon(ctx, sprite, x, y, scale) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.globalAlpha = 0.42;
  ctx.drawImage(sprite, -249, -249, 498, 498);
  ctx.globalAlpha = 1;
  ctx.drawImage(sprite, -60, -60, 120, 120);
  ctx.drawImage(sprite, -168, -7, 336, 14);
  ctx.drawImage(sprite, -7, -168, 14, 336);
  ctx.drawImage(sprite, -40, -40, 80, 80);
  ctx.restore();
}

function drawSky(background, foreground, sprites) {
  const { clientWidth: width, clientHeight: height } = background.canvas;
  const ratio = Math.min(window.devicePixelRatio, 2, Math.sqrt(4_000_000 / (width * height)));
  for (const ctx of [background, foreground]) {
    ctx.canvas.width = Math.round(width * ratio);
    ctx.canvas.height = Math.round(height * ratio);
    ctx.scale(ratio, ratio);
    ctx.globalCompositeOperation = "lighter";
  }

  const scale = Math.min(1.4, Math.max(0.76, width / 1280));
  const peak = Math.min(height * 0.26, Math.max(height * 0.12, height / 2 - 265));
  const curve = Math.min(width * 0.31, height * 0.56);
  const depth = Math.min(width * 0.65, height * 0.7);
  const count = Math.min(21_000, (width * depth) / 40);
  const moving = [];
  // Keep the same star positions when a mobile keyboard resizes the viewport.
  let seed = 247;
  function random() {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  }

  for (let i = 0; i < count; i++) {
    const u = random() * 2 - 1;
    const arc = 1 - Math.sqrt(1 - 0.94 * u * u);
    const distance = random() ** 1.85;
    const x = ((1 + u) * width) / 2;
    const scatter = (random() + random() - 1) * 24;
    const y =
      peak + curve * arc + depth * distance + scale * (22 + scatter - (i % 22 === 0 ? 74 : 0));
    const hue = random();
    const sprite = sprites[hue < 0.42 ? 0 : hue < 0.8 ? 1 : hue < 0.93 ? 2 : 3];
    const alpha = (1 - distance) * (1 - arc) * (0.58 + 0.42 * random());
    const size = (7 + random() ** 3 * 12) * scale;
    if (i % 9 === 0) {
      const bright = i % 207 === 0;
      moving.push({
        x,
        y,
        sprite: bright ? sprites[hue < 0.5 ? 1 : 3] : sprite,
        size: bright ? (28 + random() * 36) * scale : size * 1.4,
        alpha: bright ? 0.75 + 0.25 * alpha : alpha,
        phase: random() * 2 * Math.PI,
        speed: 0.3 + random() * 0.65,
      });
    } else {
      background.globalAlpha = alpha;
      background.drawImage(sprite, x - size / 2, y - size / 2, size, size);
    }
  }
  // Blend the rays together before dimming so their overlap doesn't stay pure white.
  drawBeacon(foreground, sprites[1], width / 2, peak, scale);
  background.globalAlpha = 0.5;
  background.drawImage(foreground.canvas, 0, 0, width, height);

  return (time) => {
    foreground.clearRect(0, 0, width, height);
    for (const { x, y, size, sprite, alpha, phase, speed } of moving) {
      const angle = phase + time * speed;
      foreground.globalAlpha = alpha * (0.72 + 0.28 * Math.sin(angle * 2.3));
      foreground.drawImage(
        sprite,
        x + 9 * Math.cos(angle) - size / 2,
        y + 7 * Math.sin(angle * 0.8) - size / 2,
        size,
        size
      );
    }
  };
}

export default function SpaceBackdrop() {
  const sky = useRef(null);
  const stars = useRef(null);

  useEffect(() => {
    const background = sky.current.getContext("2d");
    const foreground = stars.current.getContext("2d");
    if (!background || !foreground) {
      return;
    }

    const sprites = ["#419dff", "#91caff", "#e5f2ff", "#ffcca7"].map(starSprite);
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame;
    let last = 0;
    let draw;
    function animate(time) {
      if (time - last >= 1000 / 30) {
        draw(time / 1000);
        last = time;
      }
      frame = requestAnimationFrame(animate);
    }

    function resize() {
      cancelAnimationFrame(frame);
      draw = drawSky(background, foreground, sprites);
      last = performance.now();
      draw(motion.matches ? 0 : last / 1000);
      if (!motion.matches) {
        frame = requestAnimationFrame(animate);
      }
    }

    resize();
    window.addEventListener("resize", resize);
    motion.addEventListener("change", resize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      motion.removeEventListener("change", resize);
    };
  }, []);

  return (
    <div
      aria-hidden="true"
      className="site-space pointer-events-none fixed -inset-1 overflow-hidden blur-[0.8px] brightness-[1.35]">
      <canvas ref={sky} className="absolute inset-0 size-full" />
      <canvas ref={stars} className="absolute inset-0 size-full" />
    </div>
  );
}
