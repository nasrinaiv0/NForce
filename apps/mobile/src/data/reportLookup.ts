import { z } from 'zod';
import { ApiError } from './types';
const person = z.strictObject({
  userId: z.string().min(1),
  name: z.string(),
  title: z.string().nullable(),
  team: z.string().nullable(),
  department: z.string().nullable(),
});
export type LookupReport = z.infer<typeof person>;
const result = z
  .array(person)
  .max(12)
  .refine((people) => new Set(people.map((p) => p.userId)).size === people.length);
export function readReports(raw: unknown, actor: string): LookupReport[] {
  const parsed = result.safeParse(raw);
  if (!parsed.success || parsed.data.some((p) => p.userId === actor)) throw new ApiError('forbidden', 'Search unavailable.');
  return parsed.data;
}
export function matchReports(people: readonly LookupReport[], query: string): LookupReport[] {
  const needle = query.trim().toLowerCase();
  if (needle.length < 2 || needle.length > 64) return [];
  const order = (r: LookupReport) => (r.name.toLowerCase() === needle ? 0 : r.name.toLowerCase().startsWith(needle) ? 1 : 2);
  return people
    .filter((r) => [r.name, r.title, r.department, r.team].filter(Boolean).join(' ').toLowerCase().includes(needle))
    .sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId))
    .slice(0, 12);
}
