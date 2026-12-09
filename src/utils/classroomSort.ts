export type ClassroomSortMode = 'type_alpha' | 'alpha';

export type ClassroomTypeKey = 'bercario' | 'maternal' | 'jardim' | 'outros';

export interface ClassroomTypeInfo {
  key: ClassroomTypeKey;
  label: string;
  rank: number;
}

export interface ClassroomGroup<T> {
  key: ClassroomTypeKey;
  label: string;
  rank: number;
  items: T[];
}

function normalizeText(value?: string | null): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function getClassroomTypeInfo(cycle?: string | null): ClassroomTypeInfo {
  const norm = normalizeText(cycle);

  if (norm.includes('bercario')) {
    return { key: 'bercario', label: 'Berçário', rank: 1 };
  }
  if (norm.includes('maternal')) {
    return { key: 'maternal', label: 'Maternal', rank: 2 };
  }
  if (norm.includes('pre-escolar') || norm.includes('pre escolar') || norm.includes('jardim')) {
    return { key: 'jardim', label: 'Pré-Escolar & Jardim', rank: 3 };
  }

  return {
    key: 'outros',
    label: (cycle || '').trim() || 'Outros Ciclos',
    rank: 4
  };
}

export function compareClassroomNames(aName?: string | null, bName?: string | null): number {
  return (aName || '')
    .trim()
    .localeCompare((bName || '').trim(), 'pt', {
      sensitivity: 'base',
      numeric: true
    });
}

export function sortClassroomsByTypeAndName<
  T extends { name: string; cycle?: string | null }
>(classrooms: readonly T[], mode: ClassroomSortMode = 'type_alpha'): T[] {
  const copy = [...classrooms];

  copy.sort((a, b) => {
    if (mode === 'alpha') {
      const byName = compareClassroomNames(a.name, b.name);
      if (byName !== 0) return byName;
      return getClassroomTypeInfo(a.cycle).rank - getClassroomTypeInfo(b.cycle).rank;
    }

    const typeA = getClassroomTypeInfo(a.cycle);
    const typeB = getClassroomTypeInfo(b.cycle);

    if (typeA.rank !== typeB.rank) {
      return typeA.rank - typeB.rank;
    }

    if (typeA.key === 'outros' && typeB.key === 'outros') {
      const byCycle = compareClassroomNames(typeA.label, typeB.label);
      if (byCycle !== 0) return byCycle;
    }

    return compareClassroomNames(a.name, b.name);
  });

  return copy;
}

export function groupClassroomsByType<
  T extends { name: string; cycle?: string | null }
>(classrooms: readonly T[]): ClassroomGroup<T>[] {
  const sorted = sortClassroomsByTypeAndName(classrooms, 'type_alpha');
  const groups: ClassroomGroup<T>[] = [];
  const byGroupKey = new Map<string, ClassroomGroup<T>>();

  for (const item of sorted) {
    const info = getClassroomTypeInfo(item.cycle);
    const mapKey = info.key === 'outros' ? `outros:${normalizeText(info.label)}` : info.key;
    let group = byGroupKey.get(mapKey);
    if (!group) {
      group = {
        key: info.key,
        label: info.label,
        rank: info.rank,
        items: []
      };
      byGroupKey.set(mapKey, group);
      groups.push(group);
    }
    group.items.push(item);
  }

  return groups;
}
