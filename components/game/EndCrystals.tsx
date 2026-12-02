'use client';

import { useEffect, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Group, Mesh, MeshBasicMaterial, OctahedronGeometry } from 'three';
import { endCrystals, crystalVersion, type EndCrystal } from '@/lib/endfight';

/** 末影水晶：黑曜石柱顶旋转浮动的粉紫晶体（MC 标志）；击毁爆炸、为龙回血见 lib/endfight.ts */
export function EndCrystals() {
  const groupRef = useRef<Group>(null);
  const meshMap = useRef(new Map<EndCrystal, Mesh>());
  const assets = useRef<{ geo: OctahedronGeometry; mat: MeshBasicMaterial } | null>(null);
  /** 已同步的 crystalVersion（列表增删/击毁都靠它触发重建） */
  const syncedVersion = useRef(-1);

  useEffect(() => {
    const geo = new OctahedronGeometry(0.55);
    const mat = new MeshBasicMaterial({ color: '#e080ff', transparent: true, opacity: 0.9, fog: false });
    assets.current = { geo, mat };
    return () => {
      geo.dispose();
      mat.dispose();
      assets.current = null;
    };
  }, []);

  useFrame(({ clock }) => {
    const group = groupRef.current;
    const a = assets.current;
    if (!group || !a) return;
    const map = meshMap.current;
    // 只在列表版本变化时对账：clearEndFight/initEndFight 会直接清空数组（不翻 alive），
    // 只按 alive 剪枝会留下朝向末地柱坐标的幽灵水晶，并随每次进场累积
    if (syncedVersion.current !== crystalVersion.v) {
      syncedVersion.current = crystalVersion.v;
      const live = new Set(endCrystals.filter((c) => c.alive));
      for (const [c, mesh] of map) {
        if (live.has(c)) continue;
        mesh.removeFromParent();
        map.delete(c);
      }
      for (const c of live) {
        if (map.has(c)) continue;
        const mesh = new Mesh(a.geo, a.mat);
        map.set(c, mesh);
        group.add(mesh);
      }
    }
    for (const [c, mesh] of map) {
      mesh.position.set(c.x, c.y + Math.sin(clock.elapsedTime * 1.5 + c.x) * 0.15, c.z);
      mesh.rotation.y = clock.elapsedTime * 1.2;
    }
  });

  return <group ref={groupRef} />;
}
