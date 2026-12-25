// Approximate visual hull for a level orbit. Each silhouette bounds the cross
// section at that height. Opposite views share a width but not a texture.
(function () {
  const rows = 96, tile = 512, segments = 64;
  const step = Math.PI / 4;
  function profile(image) {
    const c = document.createElement("canvas");
    c.width = 160; c.height = rows;
    const ctx = c.getContext("2d");
    ctx.drawImage(image, 0, 0, c.width, c.height);
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    const result = [];
    for (let y = 0; y < rows; y++) {
      let left = c.width, right = -1;
      for (let x = 0; x < c.width; x++) {
        if (data[4 * (x + y * c.width) + 3] < 110) continue;
        left = Math.min(x, left); right = x;
      }
      result.push(right < left ? { centre: 0.5, width: 0.01 } :
        { centre: (left + right + 1) / (2 * c.width), width: (right - left + 1) / c.width });
    }
    return result;
  }

  window.Tour.orbitMesh = (THREE, group, images, aniso) => {
    const atlas = document.createElement("canvas");
    atlas.width = tile * 4; atlas.height = tile * 2;
    const ctx = atlas.getContext("2d");
    const views = images.map((image, i) => {
      ctx.drawImage(image, i % 4 * tile, Math.floor(i / 4) * tile, tile, tile);
      return { profile: profile(image), aspect: image.width / image.height,
        x: Math.cos(i * step), z: -Math.sin(i * step) };
    });
    const map = new THREE.CanvasTexture(atlas);
    map.encoding = THREE.sRGBEncoding; map.anisotropy = aniso;
    const material = new THREE.MeshStandardMaterial({
      map, roughness: 0.78, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.14,
    });
    material.userData.detail = false;
    const positions = [], uv = [], indices = [];
    const width = views[0].aspect, depth = views[2].aspect, columns = segments / 8 + 1;
    const sections = Array.from({ length: rows }, (_, row) => views.slice(0, 4).map((v, j) => {
      const opposite = views[j + 4];
      return (v.profile[row].width * v.aspect + opposite.profile[row].width * opposite.aspect) / 4;
    }));
    // Each sector uses the real photograph facing it, including the rear.
    for (let i = 0; i < views.length; i++) {
      const view = views[i];
      for (let y = -1; y <= rows; y++) {
        const row = Math.max(0, Math.min(rows - 1, y));
        const bounds = sections[row];
        const line = view.profile[row];
        for (let col = 0; col < columns; col++) {
          const angle = (i - 0.5 + col / (columns - 1)) * step;
          const dx = Math.sin(angle), dz = Math.cos(angle);
          let radius = y === -1 || y === rows ? 0 : Infinity;
          for (let j = 0; j < bounds.length; j++) {
            const projection = Math.abs(dx * views[j].x + dz * views[j].z);
            radius = Math.min(radius, bounds[j] / Math.max(1e-5, projection));
          }
          const x = dx * radius, z = dz * radius;
          const u = line.centre + 0.97 * (x * view.x + z * view.z) * line.width / (2 * bounds[i % 4]);
          const k = positions.length / 3;
          positions.push(x / width, 0.5 - Math.max(0, Math.min(1, (y + 0.5) / rows)), z / depth);
          uv.push((i % 4 + Math.max(0.002, Math.min(0.998, u))) / 4,
            1 - (Math.floor(i / 4) + (row + 0.5) / rows) / 2);
          if (y >= 0 && col) indices.push(k - columns - 1, k - 1, k - columns, k - columns, k - 1, k);
        }
      }
    }
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < positions.length; i += 3) {
      minX = Math.min(minX, positions[i]); maxX = Math.max(maxX, positions[i]);
      minZ = Math.min(minZ, positions[i + 2]); maxZ = Math.max(maxZ, positions[i + 2]);
    }
    const centerX = (minX + maxX) / 2, centerZ = (minZ + maxZ) / 2;
    const scaleX = 1 / (maxX - minX), scaleZ = 1 / (maxZ - minZ);
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] = (positions[i] - centerX) * scaleX;
      positions[i + 2] = (positions[i + 2] - centerZ) * scaleZ;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    // The UV seams need separate vertices but should share the same light.
    const normals = geo.attributes.normal, n = new THREE.Vector3(), other = new THREE.Vector3();
    const stride = columns * (rows + 2);
    for (let i = 0; i < views.length; i++) {
      for (let y = 0; y < rows + 2; y++) {
        const a = i * stride + y * columns + columns - 1;
        const b = (i + 1) % views.length * stride + y * columns;
        n.fromBufferAttribute(normals, a).add(other.fromBufferAttribute(normals, b)).normalize();
        normals.setXYZ(a, n.x, n.y, n.z);
        normals.setXYZ(b, n.x, n.y, n.z);
      }
    }
    group.add(new THREE.Mesh(geo, material));
  };
})();
