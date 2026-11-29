/* 大肥鱼的家 · 3D 家具模型
   每个家具都是一组真正的 three.js 实体（盒子 / 圆柱 / 球），不是贴图立牌。
   只在有光照时才有明暗 —— 房间里的灯在 house.html 里加（半球光 + 斜向平行光）。
   约定：原点在地面中心，向上是 +y，模型尺寸贴着 footprint（w 沿 x，d 沿 z）。 */

export function buildFurniture3D(THREE, opt) {
  const { type, w, d, meta = {}, ghost = false } = opt;
  const H = meta.h || 0.9;
  const main = meta.color || "#9a8a7a";
  // 目录里大多数家具只给了主色；缺 accent 时从主色提亮推导，别硬塞一个米色
  const accent = meta.accent ? new THREE.Color(meta.accent) : new THREE.Color(main).multiplyScalar(1.25);
  const seed = opt.seed || 0.5;

  const grp = new THREE.Group();
  const mats = [];
  const mat = (hex, mul = 1) => {
    const c = new THREE.Color(hex).multiplyScalar(mul);
    const m = new THREE.MeshLambertMaterial({
      color: c,
      transparent: ghost,
      opacity: ghost ? 0.55 : 1,
    });
    m.userData.base = c.clone();
    mats.push(m);
    return m;
  };
  const dark = (hex, k = 0.84) => mat(hex, k);
  const light = (hex, k = 1.16) => mat(hex, k);

  const box = (bw, bh, bd, m, x = 0, y = 0, z = 0, ry = 0) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), m);
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.position.set(x, y, z);
    if (ry) mesh.rotation.y = ry;
    grp.add(mesh);
    return mesh;
  };
  const cyl = (rt, rb, hgt, m, x = 0, y = 0, z = 0, seg = 20, rx = 0, rz = 0) => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, hgt, seg), m);
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.position.set(x, y, z);
    if (rx) mesh.rotation.x = rx;
    if (rz) mesh.rotation.z = rz;
    grp.add(mesh);
    return mesh;
  };
  const ball = (r, m, x = 0, y = 0, z = 0, sy = 1) => {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12), m);
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.position.set(x, y, z);
    mesh.scale.y = sy;
    grp.add(mesh);
    return mesh;
  };
  const torus = (r, tube, m, x = 0, y = 0, z = 0, rx = 0, ry = 0) => {
    const mesh = new THREE.Mesh(new THREE.TorusGeometry(r, tube, 8, 24), m);
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.position.set(x, y, z);
    mesh.rotation.x = rx;
    mesh.rotation.y = ry;
    grp.add(mesh);
    return mesh;
  };

  const woodM = mat(main);
  const woodLight = light(main);
  const woodDark = dark(main, 0.78);
  const accentM = mat(accent);
  const accentLight = light(accent);
  const cloth = mat(meta.accent && type === "bed" ? accent : main);
  const legM = dark(main, 0.66);

  switch (type) {
    /* ---------------- 床 ---------------- */
    case "bed": {
      const hw = w, hd = d;
      box(hw, 0.26, hd, woodM, 0, 0.13, 0);                        // 床架
      box(hw - 0.16, 0.22, hd - 0.18, mat("#f2ece1"), 0, 0.38, 0.02); // 床垫
      box(hw - 0.08, 0.1, hd * 0.58, accentLight, 0, 0.52, hd * 0.19); // 被子
      box(hw * 0.62, 0.1, 0.16, mat("#f7f2e8"), 0, 0.56, -hd * 0.19);   // 枕头
      box(hw * 0.62, 0.1, 0.16, mat("#f7f2e8"), 0, 0.66, -hd * 0.19);   // 枕头 2
      box(hw, 0.62, 0.1, woodLight, 0, 0.34, -hd / 2 + 0.05);           // 床头板
      box(0.1, 0.34, 0.1, legM, -hw / 2 + 0.1, 0.17, hd / 2 - 0.1);
      box(0.1, 0.34, 0.1, legM, hw / 2 - 0.1, 0.17, hd / 2 - 0.1);
      break;
    }

    /* ---------------- 沙发 / 单人沙发 ---------------- */
    case "sofa":
    case "armchair": {
      const single = type === "armchair";
      const hw = w, hd = d;
      const baseH = 0.3;
      box(hw, baseH, hd, mat(main), 0, baseH / 2, 0);
      // 坐垫
      const n = single ? 1 : 2;
      const cw = (hw - 0.28) / n;
      for (let i = 0; i < n; i++) {
        const cx = -hw / 2 + 0.14 + cw * (i + 0.5);
        box(cw - 0.04, 0.16, hd - 0.24, meta.accent ? accentLight : light(main, 1.12), cx, baseH + 0.08, 0.02);
      }
      // 靠背
      box(hw, 0.5, 0.18, mat(main), 0, baseH + 0.25, -hd / 2 + 0.09);
      // 扶手
      box(0.16, 0.34, hd - 0.06, mat(main), -hw / 2 + 0.08, baseH + 0.17, 0);
      box(0.16, 0.34, hd - 0.06, mat(main), hw / 2 - 0.08, baseH + 0.17, 0);
      // 脚
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        box(0.08, 0.12, 0.08, legM, sx * (hw / 2 - 0.12), 0.06, sz * (hd / 2 - 0.12));
      }
      break;
    }

    /* ---------------- 圆桌 ---------------- */
    case "table": {
      const r = Math.min(w, d) / 2 * 0.94;
      cyl(r, r, 0.1, woodLight, 0, H - 0.05, 0, 28);
      cyl(r * 0.92, r * 0.92, 0.04, woodDark, 0, H - 0.11, 0, 28);
      cyl(0.09, 0.11, H - 0.16, woodDark, 0, (H - 0.16) / 2, 0, 14);
      cyl(r * 0.34, r * 0.4, 0.06, woodDark, 0, 0.03, 0, 20);
      break;
    }

    /* ---------------- 书桌 + 显示器 ---------------- */
    case "desk": {
      const hw = w, hd = d;
      box(hw, 0.08, hd, woodLight, 0, H - 0.04, 0);
      box(0.08, H - 0.08, hd - 0.06, woodM, -hw / 2 + 0.04, (H - 0.08) / 2, 0);
      box(0.08, H - 0.08, hd - 0.06, woodM, hw / 2 - 0.04, (H - 0.08) / 2, 0);
      box(hw - 0.2, 0.5, 0.05, woodDark, 0, H - 0.3, hd / 2 - 0.05);   // 挡板
      // 显示器
      box(0.34, 0.03, 0.2, dark(main, 0.6), 0, H + 0.02, hd * 0.22);
      box(0.07, 0.22, 0.07, dark(main, 0.6), 0, H + 0.13, hd * 0.22);
      box(Math.min(1.0, hw * 0.66), 0.44, 0.04, mat("#20262b"), 0, H + 0.46, hd * 0.22);
      box(Math.min(0.92, hw * 0.6), 0.36, 0.02, mat("#6fd3e8"), 0, H + 0.46, hd * 0.22 - 0.03);
      // 键盘 + 书
      box(0.5, 0.03, 0.16, mat("#e8e2d4"), 0, H + 0.02, -hd * 0.06);
      box(0.22, 0.05, 0.16, accentM, -hw * 0.3, H + 0.03, -hd * 0.28);
      box(0.2, 0.04, 0.15, mat("#d8c6a8"), -hw * 0.3, H + 0.08, -hd * 0.28);
      break;
    }

    /* ---------------- 书架 ---------------- */
    case "bookshelf": {
      const hw = w, hd = d;
      box(0.1, H, hd, woodM, -hw / 2 + 0.05, H / 2, 0);
      box(0.1, H, hd, woodM, hw / 2 - 0.05, H / 2, 0);
      box(hw, 0.1, hd, woodLight, 0, H - 0.05, 0);
      box(hw, 0.08, hd, woodDark, 0, 0.04, 0);
      box(hw - 0.2, H - 0.16, 0.04, dark(main, 0.7), 0, H / 2, -hd / 2 + 0.02); // 背板
      const shelves = 4;
      const bookCols = ["#c96f6f", "#7fa7c9", "#d9b25f", "#8fbf8a", "#b48fc9", "#e0d3b8"];
      for (let s = 0; s < shelves; s++) {
        const y = 0.1 + (H - 0.2) * ((s + 0.5) / shelves);
        box(hw - 0.22, 0.06, hd - 0.06, woodLight, 0, y - 0.14, 0);
        // 一排书
        let x = -hw / 2 + 0.18;
        const limit = hw / 2 - 0.16;
        let i = 0;
        while (x < limit - 0.1) {
          const bw = 0.07 + ((seed * 37 + s * 11 + i * 7) % 5) * 0.014;
          const bh = 0.2 + ((seed * 53 + i * 13) % 6) * 0.026;
          const col = bookCols[(s * 3 + i) % bookCols.length];
          box(bw, bh, hd * 0.62, mat(col), x + bw / 2, y - 0.11 + bh / 2, 0.01);
          x += bw + 0.012;
          i++;
        }
      }
      break;
    }

    /* ---------------- 衣柜 ---------------- */
    case "wardrobe": {
      const hw = w, hd = d;
      box(hw, H - 0.08, hd, mat(main), 0, (H - 0.08) / 2 + 0.08, 0);
      box(hw + 0.06, 0.08, hd + 0.04, woodLight, 0, H - 0.02, 0);
      box(hw - 0.1, 0.08, hd - 0.06, dark(main, 0.7), 0, 0.04, 0);
      box(hw / 2 - 0.05, H - 0.24, 0.04, accentM, -hw / 4 + 0.01, H / 2 + 0.02, hd / 2 + 0.01);
      box(hw / 2 - 0.05, H - 0.24, 0.04, accentM, hw / 4 - 0.01, H / 2 + 0.02, hd / 2 + 0.01);
      cyl(0.02, 0.02, 0.12, dark(main, 0.5), -0.06, H * 0.55, hd / 2 + 0.05, 10);
      cyl(0.02, 0.02, 0.12, dark(main, 0.5), 0.06, H * 0.55, hd / 2 + 0.05, 10);
      break;
    }

    /* ---------------- 床头柜 ---------------- */
    case "nightstand": {
      const hw = w, hd = d;
      box(hw, H - 0.1, hd, mat(main), 0, (H - 0.1) / 2 + 0.06, 0);
      box(hw + 0.05, 0.06, hd + 0.05, woodLight, 0, H - 0.02, 0);
      box(hw - 0.1, 0.16, 0.03, accentM, 0, H * 0.68, hd / 2 + 0.005);
      box(hw - 0.1, 0.16, 0.03, accentM, 0, H * 0.4, hd / 2 + 0.005);
      ball(0.025, dark(main, 0.5), 0, H * 0.68, hd / 2 + 0.04);
      ball(0.025, dark(main, 0.5), 0, H * 0.4, hd / 2 + 0.04);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        box(0.06, 0.08, 0.06, legM, sx * (hw / 2 - 0.08), 0.04, sz * (hd / 2 - 0.08));
      }
      break;
    }

    /* ---------------- 电视柜 + 电视 ---------------- */
    case "tv_stand": {
      const hw = w, hd = d;
      box(hw, H - 0.08, hd, mat(main), 0, (H - 0.08) / 2 + 0.06, 0);
      box(hw + 0.04, 0.06, hd + 0.04, dark(main, 1.2), 0, H - 0.02, 0);
      box(hw - 0.16, 0.22, 0.03, dark(main, 0.7), 0, H * 0.55, hd / 2 + 0.005);
      // 电视
      box(0.5, 0.04, 0.22, dark(main, 0.5), 0, H + 0.02, -hd * 0.1);
      box(0.08, 0.3, 0.08, dark(main, 0.5), 0, H + 0.19, -hd * 0.1);
      box(hw * 0.78, 0.62, 0.05, mat("#1c2126"), 0, H + 0.66, -hd * 0.1);
      box(hw * 0.72, 0.54, 0.02, mat("#6fd3e8"), 0, H + 0.66, -hd * 0.1 + 0.035);
      break;
    }

    /* ---------------- 门 ---------------- */
    case "door": {
      const hw = w, hd = Math.max(d, 0.18);
      box(0.12, H, hd, woodDark, -hw / 2 + 0.06, H / 2, 0);
      box(0.12, H, hd, woodDark, hw / 2 - 0.06, H / 2, 0);
      box(hw, 0.12, hd, woodDark, 0, H - 0.06, 0);
      box(hw - 0.26, H - 0.2, 0.06, accentM, 0, (H - 0.2) / 2 + 0.02, 0);
      box(hw - 0.5, H * 0.34, 0.02, accentLight, 0, H * 0.68, hd / 2 - 0.02);
      ball(0.04, mat("#e8c98a"), hw / 2 - 0.22, H * 0.48, hd / 2 - 0.01);
      break;
    }

    /* ---------------- 浴缸 ---------------- */
    case "bathtub": {
      const hw = w, hd = d;
      const t = 0.1;
      box(hw, 0.14, hd, mat("#e8eef2"), 0, 0.07, 0);
      box(hw, H - 0.14, t, mat("#f2f6f8"), 0, (H - 0.14) / 2 + 0.14, hd / 2 - t / 2);
      box(hw, H - 0.14, t, mat("#f2f6f8"), 0, (H - 0.14) / 2 + 0.14, -hd / 2 + t / 2);
      box(t, H - 0.14, hd - 2 * t, mat("#f2f6f8"), hw / 2 - t / 2, (H - 0.14) / 2 + 0.14, 0);
      box(t, H - 0.14, hd - 2 * t, mat("#f2f6f8"), -hw / 2 + t / 2, (H - 0.14) / 2 + 0.14, 0);
      box(hw, 0.05, hd, dark("#dfe8ee", 0.94), 0, H - 0.02, 0);            // 缸沿
      box(hw - 2 * t, 0.06, hd - 2 * t, mat("#9fc0d8"), 0, H - 0.2, 0);   // 水
      box(hw - 2 * t - 0.02, 0.02, hd - 2 * t - 0.02, light("#9fc0d8", 1.2), 0, H - 0.16, 0);
      cyl(0.03, 0.03, 0.16, mat("#c9ced2"), -hw / 2 + 0.16, H + 0.03, -hd / 2 + 0.18, 10);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        box(0.1, 0.06, 0.1, mat("#c9ced2"), sx * (hw / 2 - 0.12), 0.03, sz * (hd / 2 - 0.12));
      }
      break;
    }

    /* ---------------- 食盆 ---------------- */
    case "food_bowl": {
      const r = Math.min(w, d) / 2 * 0.9;
      cyl(r, r * 0.62, H, mat(main), 0, H / 2, 0, 24);
      cyl(r * 0.82, r * 0.82, 0.02, dark(main, 0.8), 0, H - 0.01, 0, 24);
      cyl(r * 0.72, r * 0.72, 0.05, accentM, 0, H - 0.04, 0, 24);
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        ball(0.045, accentLight, Math.cos(a) * r * 0.32, H - 0.02, Math.sin(a) * r * 0.32, 0.7);
      }
      break;
    }

    /* ---------------- 地球仪 ---------------- */
    case "globe": {
      const r = Math.min(w, d) * 0.4;
      cyl(r * 1.05, r * 1.15, 0.06, dark(main, 0.55), 0, 0.03, 0, 20);   // 底座
      cyl(0.028, 0.032, H * 0.42, mat("#c9b391"), 0, H * 0.24, 0, 12);    // 支杆
      const pivot = new THREE.Group();
      pivot.position.set(0, H * 0.66, 0);
      pivot.rotation.z = 0.38;                                            // 地轴倾角
      const sphere = new THREE.Mesh(new THREE.SphereGeometry(r * 0.78, 20, 14), mat(main));
      pivot.add(sphere);
      const land = new THREE.Mesh(new THREE.SphereGeometry(r * 0.79, 16, 10, 0.6, 1.5, 0.5, 1.1), mat(light(main, 1.25)));
      pivot.add(land);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(r * 0.82, 0.012, 8, 26), mat(accent));
      ring.rotation.x = Math.PI / 2;
      pivot.add(ring);
      pivot.userData.base = undefined;
      grp.add(pivot);
      break;
    }

    /* ---------------- 音响 ---------------- */
    case "speaker": {
      const hw = w * 0.6, hd = d * 0.6;
      box(hw, H, hd, mat(main), 0, H / 2, 0);
      cyl(H * 0.16, H * 0.16, 0.03, mat("#1c2126"), 0, H * 0.68, hd / 2 + 0.01, 20, Math.PI / 2, 0);
      cyl(H * 0.1, H * 0.1, 0.03, mat("#1c2126"), 0, H * 0.3, hd / 2 + 0.01, 20, Math.PI / 2, 0);
      ball(0.02, accentM, 0, H * 0.92, hd / 2 + 0.01);
      break;
    }

    /* ---------------- 鱼缸 ---------------- */
    case "fishtank": {
      const hw = w, hd = d;
      const standH = H * 0.42;
      box(hw, standH, hd, woodM, 0, standH / 2, 0);
      const glassH = H - standH;
      const glass = new THREE.MeshLambertMaterial({ color: new THREE.Color("#cfeaf4"), transparent: true, opacity: ghost ? 0.4 : 0.28 });
      glass.userData.base = new THREE.Color("#cfeaf4");
      mats.push(glass);
      box(hw, glassH, hd, glass, 0, standH + glassH / 2, 0);
      box(hw - 0.08, glassH * 0.62, hd - 0.08, mat("#7fc3d8"), 0, standH + glassH * 0.42, 0);
      box(hw - 0.1, 0.05, hd - 0.1, mat("#d8c6a0"), 0, standH + 0.05, 0);
      ball(0.08, mat("#8fbf8a"), hw * 0.2, standH + 0.14, hd * 0.1, 0.7);
      ball(0.03, accentM, -hw * 0.2, standH + glassH * 0.5, 0.02);
      ball(0.028, accentM, hw * 0.08, standH + glassH * 0.66, -0.03);
      break;
    }

    /* ---------------- 盆栽 ---------------- */
    case "plant":
    case "window_plant": {
      const r = Math.min(w, d) / 2 * 0.86;
      const potH = Math.max(0.18, H * 0.26);
      cyl(r, r * 0.72, potH, mat(accent), 0, potH / 2, 0, 18);
      cyl(r * 0.92, r * 0.92, 0.04, mat("#5a4636"), 0, potH - 0.02, 0, 18);
      cyl(0.035, 0.045, H * 0.5, dark("#7d6a4f", 1), 0, potH + H * 0.25, 0, 10);
      const leaf1 = mat(main);
      const leaf2 = light(main, 1.15);
      const top = potH + H * 0.52;
      ball(r * 1.05, leaf1, 0, top, 0, 0.72);
      ball(r * 0.78, leaf2, r * 0.7, top - r * 0.35, r * 0.3, 0.7);
      ball(r * 0.78, leaf1, -r * 0.62, top - r * 0.3, -r * 0.35, 0.7);
      ball(r * 0.6, leaf2, r * 0.1, top + r * 0.55, -r * 0.4, 0.75);
      break;
    }

    /* ---------------- 落地灯 ---------------- */
    case "floor_lamp": {
      const poleH = H * 0.72;
      cyl(0.22, 0.24, 0.05, mat("#4a3a2c"), 0, 0.025, 0, 20);
      cyl(0.03, 0.035, poleH, mat("#4a3a2c"), 0, poleH / 2, 0, 12);
      cyl(0.24, 0.34, H * 0.26, accentM, 0, poleH + H * 0.13, 0, 20);
      ball(0.1, light(accent, 1.3), 0, poleH + H * 0.1, 0);
      break;
    }

    /* ---------------- 圆凳 ---------------- */
    case "stool": {
      const r = Math.min(w, d) / 2 * 0.94;
      cyl(r, r * 0.94, 0.1, accentM, 0, H - 0.05, 0, 22);
      cyl(r * 0.9, r * 0.9, 0.03, accentLight, 0, H - 0.02, 0, 22);
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2 + 0.4;
        cyl(0.035, 0.035, H - 0.1, legM, Math.cos(a) * r * 0.6, (H - 0.1) / 2, Math.sin(a) * r * 0.6, 8);
      }
      break;
    }

    /* ---------------- 地毯 ---------------- */
    case "rug": {
      const hw = w, hd = d;
      box(hw, 0.03, hd, mat(main), 0, 0.015, 0);
      box(hw * 0.86, 0.035, hd * 0.86, light(main, 1.18), 0, 0.018, 0);
      box(hw * 0.54, 0.04, hd * 0.54, dark(main, 0.9), 0, 0.02, 0);
      break;
    }

    /* ---------------- 墙挂画 ---------------- */
    case "painting": {
      const hw = w, hh = Math.max(0.5, meta.h || 1.4);
      box(hw, hh, 0.07, dark(main, 0.8), 0, hh / 2, 0);
      box(hw - 0.16, hh - 0.16, 0.05, accentM, 0, hh / 2, 0.05);
      box(hw * 0.5, hh * 0.36, 0.02, light(accent, 1.25), 0, hh * 0.62, 0.08);
      box(hw * 0.66, hh * 0.1, 0.02, mat(main), 0, hh * 0.34, 0.08);
      break;
    }

    /* ---------------- 挂钟 ---------------- */
    case "clock": {
      const r = Math.min(w, meta.h || 0.6) / 2;
      cyl(r, r, 0.06, mat(main), 0, r + 0.12, 0, 24, Math.PI / 2, 0);
      torus(r, 0.03, mat(accent), 0, r + 0.12, 0.03, 0, 0);
      box(0.02, r * 0.5, 0.01, mat("#2c3a4e"), 0, r + 0.12 + r * 0.2, 0.05);
      box(r * 0.36, 0.02, 0.01, mat("#2c3a4e"), r * 0.16, r + 0.12, 0.05);
      break;
    }

    /* ---------------- 星星串灯 ---------------- */
    case "star_lights": {
      const hw = w;
      box(hw, 0.02, 0.02, mat("#6a5a4a"), 0, 0.16, 0);
      for (let i = 0; i < 7; i++) {
        const x = -hw / 2 + (hw / 6) * i;
        const y = 0.16 - Math.sin((i / 6) * Math.PI) * 0.1;
        ball(0.035, light(accent, 1.25), x, y, 0.02);
      }
      break;
    }

    /* ---------------- 窗户 ---------------- */
    case "window": {
      const hw = w, hh = Math.max(0.8, meta.h || 1.8);
      const frameM = mat("#e8e2d4");
      box(hw, 0.1, 0.12, frameM, 0, hh - 0.05, 0);
      box(hw, 0.1, 0.12, frameM, 0, 0.05, 0);
      box(0.1, hh, 0.12, frameM, -hw / 2 + 0.05, hh / 2, 0);
      box(0.1, hh, 0.12, frameM, hw / 2 - 0.05, hh / 2, 0);
      const glass = new THREE.MeshLambertMaterial({ color: new THREE.Color("#cfeaf4"), transparent: true, opacity: ghost ? 0.4 : 0.5 });
      glass.userData.base = new THREE.Color("#cfeaf4");
      mats.push(glass);
      box(hw - 0.16, hh - 0.16, 0.03, glass, 0, hh / 2, 0);
      box(0.05, hh - 0.16, 0.06, frameM, 0, hh / 2, 0.02);
      box(hw - 0.16, 0.05, 0.06, frameM, 0, hh / 2, 0.02);
      box(hw + 0.1, 0.06, 0.18, mat("#e8e2d4"), 0, 0.02, 0.04);
      break;
    }

    /* ---------------- 兜底：色块 ---------------- */
    default: {
      box(w * 0.88, H, d * 0.88, mat(main), 0, H / 2, 0);
      box(w * 0.92, 0.04, d * 0.92, accentM, 0, H - 0.02, 0);
      break;
    }
  }

  grp.traverse((o) => {
    if (o.material && o.material.transparent && !ghost) o.castShadow = false;
  });
  if (ghost) {
    grp.traverse((o) => {
      if (o.material) {
        o.material.transparent = true;
        o.material.opacity = 0.55;
        o.material.depthWrite = false;
      }
    });
  }
  grp.userData.mats = mats;
  return grp;
}
