(function (root) {
  "use strict";

  const DEFAULT_CAMERA = Object.freeze({ yaw: -0.6, pitch: 0.65 });
  const Z_SCALE = 0.95;
  const MARGIN_X = 31;
  const MARGIN_Y = 27;
  const PICK_EPS = 1e-7;
  const DET_EPS = 1e-10;

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function validateInputs({ width, height, values, nx, ny, xmax, ymax, maxValue }) {
    if (
      !(width > 0 && height > 0 && nx >= 2 && ny >= 2 && xmax > 0 && ymax > 0) ||
      !values ||
      values.length !== nx * ny
    ) {
      throw new Error("Invalid surface dimensions");
    }

    let largest = 0;
    for (let i = 0; i < values.length; i++) {
      const value = values[i];
      if (!Number.isFinite(value) || value < 0) {
        throw new Error("Surface values must be finite and nonnegative");
      }
      if (value > largest) largest = value;
    }

    const maximum = Math.max(maxValue || 0, largest);
    const denominator = Math.log1p(maximum);
    return { largest, maximum, denominator };
  }

  function buildProjection({ width, height, xmax, ymax, maximum, denominator, yaw, pitch }) {
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const unit = 2 / Math.max(xmax, ymax);
    const elevation = (value) =>
      denominator ? (Z_SCALE * Math.log1p(value)) / denominator : 0;

    function project(x, y, z) {
      const xx = (x - xmax / 2) * unit;
      const yy = (y - ymax / 2) * unit;
      const horizontal = cy * xx - sy * yy;
      const rear = sy * xx + cy * yy;
      return {
        x: horizontal,
        y: -sp * rear - cp * z,
        depth: -cp * rear + sp * z,
      };
    }

    // Fit the whole fixed-height box, so value changes cannot rescale the scene.
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const zTop = maximum ? Z_SCALE : 0;
    for (const x of [0, xmax]) {
      for (const y of [0, ymax]) {
        for (const z of [0, zTop]) {
          const p = project(x, y, z);
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;
        }
      }
    }

    const scale = Math.min(
      Math.max(1, width - 2 * MARGIN_X) / (maxX - minX),
      Math.max(1, height - 2 * MARGIN_Y) / (maxY - minY),
    );
    const offsetX = (width - scale * (minX + maxX)) / 2;
    const offsetY = (height - scale * (minY + maxY)) / 2;

    function screen(x, y, z) {
      const p = project(x, y, z);
      return {
        x: offsetX + p.x * scale,
        y: offsetY + p.y * scale,
        depth: p.depth,
      };
    }

    return { unit, elevation, screen };
  }

  function buildMesh({ values, nx, ny, xmax, ymax, unit, elevation, screen }) {
    const dxStep = xmax / (nx - 1);
    const dyStep = ymax / (ny - 1);
    const vertices = Array.from(values, (value, n) => {
      const x = (n % nx) * dxStep;
      const y = Math.floor(n / nx) * dyStep;
      const z = elevation(value);
      return { ...screen(x, y, z), stateX: x, stateY: y, z, value };
    });

    const faces = [];
    function pushFace(a, b, c) {
      const dx1 = (b.stateX - a.stateX) * unit;
      const dy1 = (b.stateY - a.stateY) * unit;
      const dz1 = b.z - a.z;
      const dx2 = (c.stateX - a.stateX) * unit;
      const dy2 = (c.stateY - a.stateY) * unit;
      const dz2 = c.z - a.z;

      const normalX = dy1 * dz2 - dz1 * dy2;
      const normalY = dz1 * dx2 - dx1 * dz2;
      const normalZ = dx1 * dy2 - dy1 * dx2;
      const length = Math.hypot(normalX, normalY, normalZ);
      const light =
        length > 0
          ? (0.25 * normalX - 0.35 * normalY + 0.9 * normalZ) / length
          : 0;

      faces.push({
        a,
        b,
        c,
        depth: (a.depth + b.depth + c.depth) / 3,
        value: (a.value + b.value + c.value) / 3,
        shade: 0.76 + 0.24 * Math.max(0, light),
        minX: Math.min(a.x, b.x, c.x),
        maxX: Math.max(a.x, b.x, c.x),
        minY: Math.min(a.y, b.y, c.y),
        maxY: Math.max(a.y, b.y, c.y),
      });
    }

    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const n = j * nx + i;
        pushFace(vertices[n], vertices[n + 1], vertices[n + nx + 1]);
        pushFace(vertices[n], vertices[n + nx + 1], vertices[n + nx]);
      }
    }
    faces.sort((a, b) => a.depth - b.depth);
    return faces;
  }

  function pickFace(faces, px, py, xmax, ymax) {
    // Reverse painter order selects the visible triangle, not the ground below it.
    for (let i = faces.length - 1; i >= 0; i--) {
      const f = faces[i];
      if (
        px < f.minX - PICK_EPS ||
        px > f.maxX + PICK_EPS ||
        py < f.minY - PICK_EPS ||
        py > f.maxY + PICK_EPS
      ) {
        continue;
      }
      const { a, b, c } = f;
      const determinant =
        (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
      if (Math.abs(determinant) < DET_EPS) continue;

      const u =
        ((b.y - c.y) * (px - c.x) + (c.x - b.x) * (py - c.y)) / determinant;
      const v =
        ((c.y - a.y) * (px - c.x) + (a.x - c.x) * (py - c.y)) / determinant;
      const w = 1 - u - v;
      if (u >= -PICK_EPS && v >= -PICK_EPS && w >= -PICK_EPS) {
        return {
          x: clamp(u * a.stateX + v * b.stateX + w * c.stateX, 0, xmax),
          y: clamp(u * a.stateY + v * b.stateY + w * c.stateY, 0, ymax),
        };
      }
    }
    return null;
  }

  function strokeLine(ctx, points) {
    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      if (i === 0) ctx.moveTo(points[i].x, points[i].y);
      else ctx.lineTo(points[i].x, points[i].y);
    }
    ctx.stroke();
  }

  function drawSurface(ctx, scene, heat, heightLabel = "h") {
    const { faces, screen, xmax, ymax, maximum, width, height } = scene;
    ctx.save();
    ctx.strokeStyle = "#a6c9d126";
    ctx.lineWidth = 0.7;
    for (let i = 0; i <= 5; i++) {
      strokeLine(ctx, [
        screen((xmax * i) / 5, 0, 0),
        screen((xmax * i) / 5, ymax, 0),
      ]);
      strokeLine(ctx, [
        screen(0, (ymax * i) / 5, 0),
        screen(xmax, (ymax * i) / 5, 0),
      ]);
    }

    ctx.lineWidth = 0.45;
    for (let i = 0; i < faces.length; i++) {
      const f = faces[i];
      const baseRgb = heat(f.value, maximum);
      const shade = f.shade;
      const color = `rgb(${Math.round(baseRgb[0] * shade)},${Math.round(baseRgb[1] * shade)},${Math.round(baseRgb[2] * shade)})`;
      ctx.fillStyle = color;
      // Same-color fine strokes close antialiasing seams between triangles.
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(f.a.x, f.a.y);
      ctx.lineTo(f.b.x, f.b.y);
      ctx.lineTo(f.c.x, f.c.y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    const origin = screen(0, 0, 0);
    const endX = screen(xmax, 0, 0);
    const endY = screen(0, ymax, 0);
    const top = screen(0, 0, maximum ? Z_SCALE : 0.12);
    ctx.strokeStyle = "#a0b8caaa";
    ctx.lineWidth = 1;
    strokeLine(ctx, [endX, origin, endY]);
    strokeLine(ctx, [origin, top]);

    ctx.font = "11px -apple-system, sans-serif";
    ctx.fillStyle = "#bdcbd7";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    function axisLabel(text, p, dx, dy) {
      ctx.fillText(
        text,
        clamp(p.x + dx, 13, width - 13),
        clamp(p.y + dy, 11, height - 11),
      );
    }
    axisLabel("x₁", endX, 12, 13);
    axisLabel("x₂", endY, -12, 13);
    axisLabel(heightLabel, top, -11, -10);
    ctx.restore();
  }

  function create({
    width,
    height,
    values,
    nx,
    ny,
    xmax,
    ymax,
    maxValue,
    yaw = DEFAULT_CAMERA.yaw,
    pitch = DEFAULT_CAMERA.pitch,
  }) {
    const { maximum, denominator } = validateInputs({
      width,
      height,
      values,
      nx,
      ny,
      xmax,
      ymax,
      maxValue,
    });

    const { unit, elevation, screen } = buildProjection({
      width,
      height,
      xmax,
      ymax,
      maximum,
      denominator,
      yaw,
      pitch,
    });

    const faces = buildMesh({
      values,
      nx,
      ny,
      xmax,
      ymax,
      unit,
      elevation,
      screen,
    });

    function sample(x, y) {
      const xx = clamp((x / xmax) * (nx - 1), 0, nx - 1);
      const yy = clamp((y / ymax) * (ny - 1), 0, ny - 1);
      const i = Math.min(nx - 2, Math.floor(xx));
      const j = Math.min(ny - 2, Math.floor(yy));
      const a = xx - i;
      const b = yy - j;
      const n = j * nx + i;
      return (
        (1 - b) * ((1 - a) * values[n] + a * values[n + 1]) +
        b * ((1 - a) * values[n + nx] + a * values[n + nx + 1])
      );
    }

    const scene = { faces, screen, xmax, ymax, maximum, width, height };

    return {
      to: (x, y) =>
        screen(clamp(x, 0, xmax), clamp(y, 0, ymax), elevation(sample(x, y))),
      floor: (x, y) => screen(clamp(x, 0, xmax), clamp(y, 0, ymax), 0),
      pick: (px, py) => pickFace(faces, px, py, xmax, ymax),
      draw: (ctx, heat, heightLabel) => drawSurface(ctx, scene, heat, heightLabel),
      x: 4,
      y: 4,
      pw: width - 8,
      ph: height - 8,
    };
  }

  const api = { create, DEFAULT_CAMERA };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.HJBSurface = api;
})(typeof window !== "undefined" ? window : globalThis);
