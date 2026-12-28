import { describe, expect, it } from 'vitest';
import { UserId, type OrgMember, timeAuthority } from '../src';

const worker = UserId('worker');
const supervisor = UserId('supervisor');
const manager = UserId('manager');
const senior = UserId('senior');
const directory = new Map<UserId, OrgMember>([
  [worker, { id: worker, roles: ['staff'], managerId: supervisor }],
  [supervisor, { id: supervisor, roles: ['supervisor'], managerId: manager }],
  [manager, { id: manager, roles: ['manager'], managerId: senior }],
  [senior, { id: senior, roles: ['executive', 'manager'] }],
]);

describe('time adjustment authority', () => {
  it('allows any active Manager role up the line, including a second Manager', () => {
    expect(timeAuthority(worker, worker, directory)).toEqual({ depth: 0, mode: 'view' });
    expect(timeAuthority(supervisor, worker, directory)).toEqual({ depth: 1, mode: 'submit' });
    expect(timeAuthority(manager, worker, directory)).toEqual({ depth: 2, mode: 'direct' });
    expect(timeAuthority(senior, worker, directory)).toEqual({ depth: 3, mode: 'direct' });
    expect(timeAuthority(worker, senior, directory)).toBeUndefined();
  });
  it('keeps a line with no Manager readable and refuses broken chains', () => {
    const members = new Map(directory);
    members.delete(manager);
    expect(timeAuthority(supervisor, worker, members)).toEqual({ depth: 1, mode: 'view' });
    expect(timeAuthority(manager, worker, members)).toBeUndefined();
    expect(timeAuthority(worker, manager, members)).toBeUndefined();
    expect(timeAuthority(senior, worker, members)).toBeUndefined();
    members.set(manager, { id: manager, roles: ['owner'], managerId: senior });
    expect(timeAuthority(manager, worker, members)).toBeUndefined();
    members.set(manager, { id: manager, roles: ['manager'], managerId: worker });
    expect(timeAuthority(manager, worker, members)).toBeUndefined();
  });
});
