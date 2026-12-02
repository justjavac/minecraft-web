import { describe, expect, it } from 'vitest';
import { BLOCKS, STONE, WATER, GLASS } from '../blocks';
import { buildChunkGeometry, buildFromGrid, chunkNeighborhood } from '../mesher';
import { VOID_TERRAIN } from '../noise';
import { CHUNK_SIZE, CHUNK_VOLUME, WORLD_HEIGHT, World } from '../world';

function voidWorld(): World {
  return new World('test', undefined, VOID_TERRAIN);
}

describe('mesher 面剔除', () => {
  it('孤立方块生成 6 个面', () => {
    const w = voidWorld();
    w.setBlock(8, 8, 8, STONE);
    const g = buildChunkGeometry(w, w.getChunk(0, 0));
    expect(g.solid.indices.length).toBe(6 * 6);
    expect(g.solid.positions.length).toBe(24 * 3);
    expect(g.water.indices.length).toBe(0);
  });

  it('相邻同类方块之间的面被剔除', () => {
    const w = voidWorld();
    w.setBlock(8, 8, 8, STONE);
    w.setBlock(9, 8, 8, STONE);
    const g = buildChunkGeometry(w, w.getChunk(0, 0));
    // 12 面 - 2 共享面 = 10 面
    expect(g.solid.indices.length).toBe(10 * 6);
  });

  it('满 chunk 只渲染外表面', () => {
    const w = voidWorld();
    for (let y = 0; y < WORLD_HEIGHT; y++) {
      for (let z = 0; z < CHUNK_SIZE; z++) {
        for (let x = 0; x < CHUNK_SIZE; x++) {
          w.setBlock(x, y, z, STONE);
        }
      }
    }
    const g = buildChunkGeometry(w, w.getChunk(0, 0));
    // 4 个侧面 16×64 + 顶/底 16×16
    const faces = 4 * CHUNK_SIZE * WORLD_HEIGHT + 2 * CHUNK_SIZE * CHUNK_SIZE;
    expect(g.solid.indices.length).toBe(faces * 6);
  });

  it('水走透明几何，水-水相邻面剔除', () => {
    const w = voidWorld();
    w.setBlock(4, 4, 4, WATER);
    w.setBlock(5, 4, 4, WATER);
    const g = buildChunkGeometry(w, w.getChunk(0, 0));
    expect(g.solid.indices.length).toBe(0);
    expect(g.water.indices.length).toBe(10 * 6);
  });

  it('相邻玻璃之间不画内部面', () => {
    const w = voidWorld();
    w.setBlock(4, 4, 4, GLASS);
    w.setBlock(4, 4, 5, GLASS);
    const g = buildChunkGeometry(w, w.getChunk(0, 0));
    expect(g.solid.indices.length).toBe(10 * 6);
  });

  it('未知方块 id 按空气处理，不抛错', () => {
    const w = voidWorld();
    w.setBlock(4, 4, 4, BLOCKS.length + 100); // 超出注册表的 id（如旧版本存档残留）
    w.setBlock(5, 4, 4, STONE);
    const g = buildChunkGeometry(w, w.getChunk(0, 0));
    expect(g.solid.indices.length).toBe(6 * 6); // 只剩石头方块的 6 面
  });

  it('AO：孤立方块顶面全亮（侧面按 MC 方向明暗），有相邻遮挡时顶点变暗', () => {
    const w1 = voidWorld();
    w1.setBlock(8, 8, 8, STONE);
    const g1 = buildChunkGeometry(w1, w1.getChunk(0, 0));
    expect(g1.solid.colors.length).toBe(g1.solid.positions.length); // 每顶点一个 RGB
    expect(Math.max(...g1.solid.colors)).toBe(1); // 顶面全亮（MC 方向明暗：顶 1.0）
    expect(Math.min(...g1.solid.colors)).toBe(0.5); // 底面 0.5

    const w2 = voidWorld();
    w2.setBlock(8, 8, 8, STONE);
    w2.setBlock(9, 9, 8, STONE); // 挡住 +x 面上角的侧边，产生遮蔽
    const g2 = buildChunkGeometry(w2, w2.getChunk(0, 0));
    expect(Math.min(...g2.solid.colors)).toBeLessThan(1);
  });

  it('水面高度 0.875，水柱内部顶面被剔除', () => {
    const w1 = voidWorld();
    w1.setBlock(4, 4, 4, WATER);
    const g1 = buildChunkGeometry(w1, w1.getChunk(0, 0));
    const ys1 = [...g1.water.positions].filter((_, i) => i % 3 === 1);
    expect(Math.max(...ys1)).toBeCloseTo(4.875);

    const w2 = voidWorld();
    w2.setBlock(4, 4, 4, WATER);
    w2.setBlock(4, 5, 4, WATER);
    const g2 = buildChunkGeometry(w2, w2.getChunk(0, 0));
    const ys2 = [...g2.water.positions].filter((_, i) => i % 3 === 1);
    expect(Math.max(...ys2)).toBeCloseTo(5.875); // 只有上层水的顶面，且同样下沉
    expect(ys2.some((y) => y > 5.875)).toBe(false);
  });
});

/** 采集 3×3 邻居的整块数组（旧协议：9 个整块） */
function fullNeighborhood(w: World, cx: number, cz: number) {
  const datas: (Uint16Array | null)[] = [];
  const lights: (Uint8Array | null)[] = [];
  const skys: (Uint8Array | null)[] = [];
  for (let gz = -1; gz <= 1; gz++) {
    for (let gx = -1; gx <= 1; gx++) {
      const c = w.getChunk(cx + gx, cz + gz);
      datas.push(c.data);
      lights.push(c.light);
      skys.push(c.sky);
    }
  }
  return { datas, lights, skys };
}

describe('chunkNeighborhood 瘦邻居布局', () => {
  /** 跨 chunk 边界的方块 + 非零光照：面剔除、AO、光照都读到邻居数据 */
  function boundaryWorld(): World {
    const w = new World('neighborhood', undefined, VOID_TERRAIN);
    for (let gz = -1; gz <= 1; gz++) for (let gx = -1; gx <= 1; gx++) w.getChunk(gx, gz);
    // 中心 chunk 东边界内外各 2 格（x = 14..17）、西边界内外各 2 格（x = -2..1）
    for (let y = 30; y < 34; y++) {
      for (const x of [14, 15, 16, 17, -2, -1, 0, 1]) w.setBlock(x, y, 8, STONE);
      for (const z of [14, 15, 16, 17, -2, -1, 0, 1]) w.setBlock(8, y, z, STONE);
    }
    // 邻居顶角的斜向遮挡（AO 对角探测会读到 x=17,z=17 这种位置）
    w.setBlock(16, 34, 16, STONE);
    w.setBlock(17, 34, 17, STONE);
    w.setBlock(-2, 34, -2, STONE);
    // 光照/天空光铺满 3×3（确定性图案），确保光照项也走邻居数组
    for (let gz = -1; gz <= 1; gz++) {
      for (let gx = -1; gx <= 1; gx++) {
        const c = w.getChunk(gx, gz);
        for (let i = 0; i < CHUNK_VOLUME; i++) {
          c.light[i] = (i * 7 + gx * 3 + gz * 5) % 16;
          c.sky[i] = (i * 11 + gx + gz * 2) % 16;
        }
      }
    }
    return w;
  }

  it('边条输入与整块输入产生完全相同的几何', () => {
    const w = boundaryWorld();
    const full = fullNeighborhood(w, 0, 0);
    const slim = chunkNeighborhood(w, 0, 0);
    // fullBlocks = true 走旧的整块取数路径，作为瘦邻居布局的对照
    const a = buildFromGrid(0, 0, full.datas, full.lights, full.skys, null, true);
    const b = buildFromGrid(0, 0, slim.datas, slim.lights, slim.skys, null);
    expect(a.solid.positions.length).toBeGreaterThan(0);
    expect(b.solid.positions).toEqual(a.solid.positions);
    expect(b.solid.colors).toEqual(a.solid.colors);
    expect(b.solid.uvs).toEqual(a.solid.uvs);
    expect(b.solid.indices).toEqual(a.solid.indices);
    expect(b.water.indices).toEqual(a.water.indices);
  });

  it('跨 chunk 边界的面被邻居方块剔除（外 2 格内）', () => {
    const w = new World('cull', undefined, VOID_TERRAIN);
    for (let gz = -1; gz <= 1; gz++) for (let gx = -1; gx <= 1; gx++) w.getChunk(gx, gz);
    w.setBlock(15, 40, 8, STONE);
    const alone = buildChunkGeometry(w, w.getChunk(0, 0)).solid.indices.length;
    w.setBlock(16, 40, 8, STONE); // 邻居 chunk 的第一列：中心 chunk 只画 5 个面
    const withNeighbor = buildChunkGeometry(w, w.getChunk(0, 0)).solid.indices.length;
    expect(alone).toBe(6 * 6);
    expect(withNeighbor).toBe(5 * 6);
  });

  it('AO 读取邻居 chunk 内的遮挡（边条深度足够）', () => {
    const w = new World('ao', undefined, VOID_TERRAIN);
    for (let gz = -1; gz <= 1; gz++) for (let gx = -1; gx <= 1; gx++) w.getChunk(gx, gz);
    w.setBlock(15, 40, 8, STONE);
    const bright = buildChunkGeometry(w, w.getChunk(0, 0)).solid.colors;
    w.setBlock(16, 41, 9, STONE); // 邻居 chunk 第一列：+x 面对角的侧边遮挡
    const shaded = buildChunkGeometry(w, w.getChunk(0, 0)).solid.colors;
    expect(shaded.length).toBe(bright.length);
    let darker = 0;
    for (let i = 0; i < bright.length; i++) if (shaded[i] < bright[i]) darker++;
    expect(darker).toBeGreaterThan(0);
  });
});
