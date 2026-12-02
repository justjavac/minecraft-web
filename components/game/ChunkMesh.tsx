'use client';

import { memo, useEffect, useReducer, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { buildChunkGeometry, cachedChunkBiomes, chunkNeighborhood, type GeometryData } from '@/lib/mesher';
import { getMesherPool } from '@/lib/mesherPool';
import type { Chunk, World } from '@/lib/world';
import type { AtlasMaterials } from '@/lib/textures';

export function toGeometry(data: GeometryData): THREE.BufferGeometry | null {
  if (data.indices.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
  geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
  return geo;
}

interface ChunkMeshProps {
  world: World;
  chunk: Chunk;
  materials: AtlasMaterials;
}

export const ChunkMesh = memo(function ChunkMesh({ world, chunk, materials }: ChunkMeshProps) {
  const groupRef = useRef<THREE.Group>(null);
  /** 当前展示中的 mesh（新几何就绪后才替换，消除加载闪烁） */
  const currentRef = useRef<THREE.Mesh[]>([]);
  /** 已处理的 chunk 版本（在组件内部轮询，避免整张 chunk 列表每帧重渲染）；初值取挂载时的版本，避免首帧多建一次 */
  const seenVersion = useRef(chunk.version);
  const [, bumpVersion] = useReducer((n: number) => n + 1, 0);

  // chunk 版本由世界 tick 递增；这里只让真正变脏的那个 chunk 重渲染，
  // 父组件不再需要为新版本重建整个列表（数百个元素的 diff 每帧一次）
  useFrame(() => {
    if (chunk.version === seenVersion.current) return;
    seenVersion.current = chunk.version;
    bumpVersion();
  });

  // 网格化优先交给 Worker 池（后台线程）；Worker 不可用或出错时回退主线程同步构建。
  // 旧 mesh 保留到新几何就绪再交换；mesh 命令式创建（three#30398），几何与 effect 成对释放
  const version = chunk.version; // 本次渲染读到的版本（useFrame 触发重渲染后即为最新）
  useEffect(() => {
    const group = groupRef.current;
    if (!group) return;
    let cancelled = false;
    const key = `${chunk.cx},${chunk.cz}`;
    // 邻居只带 2 格厚边条（网格化/AO 的最远读取范围），避免每次重建结构化克隆约 1.1 MB
    const { datas, lights, skys } = chunkNeighborhood(world, chunk.cx, chunk.cz);

    const swap = (solid: GeometryData, water: GeometryData): void => {
      if (cancelled) return;
      const next: THREE.Mesh[] = [];
      for (const [data, mat] of [
        [solid, materials.solid],
        [water, materials.water],
      ] as const) {
        const geo = toGeometry(data);
        if (!geo) continue;
        const mesh = new THREE.Mesh(geo, mat);
        mesh.matrixAutoUpdate = false; // 世界坐标已烘进几何，无需每帧重算矩阵
        next.push(mesh);
        group.add(mesh);
      }
      for (const m of currentRef.current) {
        m.removeFromParent();
        m.geometry.dispose();
      }
      currentRef.current = next;
    };

    const fallback = () => {
      // 微任务延后：StrictMode 模拟卸载先跑完 cleanup，避免同步构建出的几何被误销毁
      queueMicrotask(() => {
        if (cancelled) return;
        const { solid, water } = buildChunkGeometry(world, chunk);
        swap(solid, water);
      });
    };

    const pool = getMesherPool();
    if (pool) {
      pool
        .build(key, version, chunk.cx, chunk.cz, datas, lights, skys, cachedChunkBiomes(world, chunk.cx, chunk.cz))
        .then(({ solid, water, version: v }) => {
          if (cancelled) return;
          if (v !== version) return; // 过期结果
          // Worker 结果为空但中心 chunk 实际有内容：说明 worker 出错，回退主线程
          if (solid.indices.length === 0 && water.indices.length === 0 && datas[4]?.some((b) => b !== 0)) {
            fallback();
            return;
          }
          swap(solid, water);
        })
        .catch(() => {
          if (!cancelled) fallback();
        });
    } else {
      fallback();
    }
    return () => {
      cancelled = true;
      getMesherPool()?.cancel(key);
    };
  }, [world, chunk, version, materials]);

  // 组件卸载时清理当前 mesh（StrictMode 模拟卸载发生在任何构建完成之前，数组必为空，安全）
  useEffect(
    () => () => {
      for (const m of currentRef.current) {
        m.removeFromParent();
        m.geometry.dispose();
      }
      currentRef.current = [];
    },
    [],
  );

  return <group ref={groupRef} />;
});
