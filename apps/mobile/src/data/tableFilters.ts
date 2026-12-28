import { isDateKey } from '@nforce/core';
import type { DirectoryEntry } from './types';

export type Facet = 'team' | 'department' | 'status' | 'kind' | 'finding' | 'level';
export type TableFilter = Partial<Record<Facet | 'name' | 'manager' | 'from' | 'to', string>>;
export interface RowFields extends Partial<Record<Facet, string | null>> {
  name?: string;
  manager?: readonly string[];
  start?: string;
  end?: string;
}

export function validRange({ from, to }: TableFilter) {
  return (!from || isDateKey(from)) && (!to || isDateKey(to)) && (!from || !to || from <= to);
}

const normalized = (value = '') =>
  value
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

export function includesRow(row: RowFields, filter: TableFilter) {
  if (filter.from && (!row.start || (row.end ?? row.start) < filter.from)) return false;
  if (filter.to && (!row.start || row.start > filter.to)) return false;
  if (filter.name && !normalized(row.name).includes(normalized(filter.name))) return false;
  if (filter.manager && !row.manager?.some((name) => normalized(name).includes(normalized(filter.manager)))) return false;
  return (['team', 'department', 'status', 'kind', 'finding', 'level'] as const).every(
    (key) => !filter[key] || row[key] === filter[key],
  );
}

/** Only follow already visible directory links. Never use this to decide access. */
export function reportingFields(directory: readonly DirectoryEntry[]) {
  const byId = new Map<string, DirectoryEntry>(directory.map((entry) => [entry.person.id, entry]));
  return (id: string): RowFields => {
    const employee = byId.get(id);
    const manager: string[] = [];
    const seen = new Set([id]);
    let boss = employee?.manager;
    while (boss && !seen.has(boss.id)) {
      seen.add(boss.id);
      manager.push(boss.name);
      boss = byId.get(boss.id)?.manager;
    }
    return { team: employee?.teamName, department: employee?.department, manager };
  };
}
