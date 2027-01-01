import { UserId, type RoleTemplate } from '@nforce/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';

import { AuthField } from '@/components/AuthLayout';
import { Button } from '@/components/Button';
import { SegmentedControl } from '@/components/Controls';
import { EmployeeChoice, EmployeeRecordFields } from '@/components/EmployeeFields';
import { EmptyState, ErrorState, LoadingBlock, Screen } from '@/components/Screen';
import { Card } from '@/components/Surface';
import { Text } from '@/components/Text';
import { employeeInvitations } from '@/data/employeeInvitations';
import { assignmentPatch, privateDraft, recordPatch, validEmail, validRecord, type AssignmentDraft } from '@/data/personnel';
import { keys, workspaceCall, useCreateEmployee, useDirectory, useEmployeeUnits, useProfile, useSession, useUpdateEmployee } from '@/data/queries';
import { liveConfigured, supabase } from '@/data/supabase';
import {
  ApiError,
  type DirectoryEntry,
  type EmployeeInput,
  type EmployeeUnits,
  type PersonProfile,
  type SessionInfo,
} from '@/data/types';
import { haptics } from '@/design/haptics';
import { useTheme } from '@/design/theme';
import { useI18n, type MessageKey } from '@/i18n';
import { usePreference } from '@/state/preferences';

export default function EmployeeForm() {
  const params = useLocalSearchParams<{ id?: string }>();
  const id = typeof params.id === 'string' && params.id.length ? UserId(params.id) : undefined;
  const { t } = useI18n();
  const session = useSession();
  const allowed = session.data?.capabilities.managePeople === true;
  const directory = useDirectory();
  const units = useEmployeeUnits(allowed);
  const profile = useProfile(id ?? UserId('none'), allowed && id !== undefined);
  if (session.isError || directory.isError || units.isError || (id && profile.isError)) {
    return (
      <Screen>
        <ErrorState
          onRetry={() => {
            void session.refetch();
            void directory.refetch();
            if (allowed) void units.refetch();
            if (allowed && id) void profile.refetch();
          }}
        />
      </Screen>
    );
  }
  if ((session.data && !allowed) || (id && profile.data && !profile.data.access.canEdit)) {
    return (
      <Screen>
        <EmptyState icon="shield" title={t('people.form.blocked')} />
      </Screen>
    );
  }
  if (!session.data || !directory.data || !units.data || (id && !profile.data)) {
    return (
      <Screen>
        <LoadingBlock rows={4} height={60} />
      </Screen>
    );
  }
  return (
    <Form
      key={[session.data.organization.id, session.data.user.id, id].join('/')}
      session={session.data}
      initial={id ? profile.data : undefined}
      people={directory.data}
      units={units.data}
    />
  );
}

const errorKeys: Record<string, MessageKey> = {
  duplicate_unit: 'people.form.duplicate',
  multiple_teams: 'people.form.multiple',
  invalid_record: 'people.form.invalidRecord',
  forbidden: 'people.form.blocked',
  escalation: 'people.form.blocked',
  protected_member: 'people.protected',
  user_not_found: 'people.form.unknownAccount',
  already_member: 'people.form.member',
  already_invited: 'people.form.duplicateInvite',
  saved_refresh_failed: 'people.form.refresh',
  reporting_cycle: 'people.form.failed',
  invalid: 'people.form.failed',
};

function Form({
  initial,
  session,
  people,
  units,
}: {
  initial?: PersonProfile;
  session: SessionInfo;
  people: readonly DirectoryEntry[];
  units: EmployeeUnits;
}) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const query = useQueryClient();
  const live = usePreference('backend') === 'live' && liveConfigured;
  const create = useCreateEmployee();
  const update = useUpdateEmployee();
  const call = workspaceCall(['live', session.organization.id, session.user.id, session.role]);
  const invite = useMutation({
    mutationFn: (input: EmployeeInput) => call(() => employeeInvitations(supabase()).create(session.organization.id, input)),
    gcTime: 0,
    onSuccess: () => query.invalidateQueries({ queryKey: keys.all }),
  });
  const [mode, setMode] = useState<'invite' | 'direct'>('invite');
  const inviting = live && !initial && mode === 'invite';
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [draft, setDraft] = useState<AssignmentDraft>(() => ({
    title: initial?.person.title ?? '',
    role: initial?.role ?? 'staff',
    managerId: initial?.manager?.id,
    departmentId: initial?.departmentKey === 'unassigned' ? '' : (initial?.departmentKey ?? ''),
    teamId: initial?.teamId ?? '',
    departmentName: '',
    teamName: '',
  }));
  const [original] = useState(initial);
  const [initialRecord] = useState(() => (live ? privateDraft(initial) : {}));
  const [record, setRecord] = useState(initialRecord);
  const showRecord = live && !inviting && (!initial || initial.canViewRecord);
  const recordChanges = showRecord ? recordPatch(initialRecord, record) : undefined;
  const recordValid = !showRecord || validRecord(Object.fromEntries(Object.entries(record).filter(([, v]) => v.trim())));
  const patch = { ...assignmentPatch(draft, original), ...(recordChanges ? { record: recordChanges } : {}) };
  const roles = initial ? [...new Set([initial.role, ...initial.access.assignableRoles])] : session.capabilities.assignableRoles;
  const teams = units.teams.filter((team) => team.departmentId === (draft.departmentId || null));
  const managers = people.filter(
    (p) => p.person.id !== initial?.person.id && (p.role !== 'staff' || p.person.id === initial?.manager?.id),
  );
  const valid =
    draft.title.trim().length > 1 &&
    (initial || (live ? validEmail(email) : name.trim().length > 1)) &&
    (draft.managerId !== undefined || (initial && !initial.manager)) &&
    roles.includes(draft.role) &&
    (draft.departmentId !== 'new' || draft.departmentName.trim()) &&
    (draft.teamId !== 'new' || draft.teamName.trim()) &&
    recordValid &&
    Object.keys(patch).length > 0;
  const busy = create.isPending || update.isPending || invite.isPending;
  const error = initial ? update.error : inviting ? invite.error : create.error;
  const errorKey = error instanceof ApiError ? errorKeys[error.code] : undefined;
  const saved = errorKey === 'people.form.refresh';
  const saving = useRef(false);
  const save = async () => {
    if (!valid || saved || busy || saving.current) return;
    saving.current = true;
    try {
      if (initial) {
        await update.mutateAsync({ id: initial.person.id, patch });
      } else {
        if (!draft.managerId) return;
        const input = { ...patch, title: draft.title, role: draft.role, managerId: draft.managerId, ...(live ? { email } : { name }) };
        if (inviting) await invite.mutateAsync(input);
        else await create.mutateAsync(input);
      }
      haptics.success();
      router.back();
    } catch {
      haptics.error();
    } finally {
      saving.current = false;
    }
  };

  return (
    <Screen maxWidth={680} contentStyle={{ gap: t.space.lg }}>
      <Stack.Screen options={{ title: tr(initial ? 'people.edit' : 'people.form.add') }} />
      <Card style={{ gap: t.space.md }}>
        {initial ? (
          <Text variant="headline" accessibilityRole="header">
            {initial.person.name}
          </Text>
        ) : live ? (
          <>
            <SegmentedControl
              value={mode}
              onChange={setMode}
              segments={[
                { value: 'invite', label: tr('people.form.invite') },
                { value: 'direct', label: tr('people.form.existing') },
              ]}
            />
            <AuthField
              value={email}
              onChangeText={setEmail}
              label={tr('people.form.email')}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              keyboardType="email-address"
              maxLength={254}
              placeholder="name@example.com"
            />
            <Text variant="footnote" color="textSecondary">
              {tr(inviting ? 'people.form.inviteHint' : 'people.form.emailHint')}
            </Text>
          </>
        ) : (
          <AuthField
            label={tr('people.form.name')}
            value={name}
            onChangeText={setName}
            maxLength={120}
            placeholder={tr('people.form.namePlaceholder')}
          />
        )}
        <AuthField
          label={tr('people.form.title')}
          value={draft.title}
          onChangeText={(title) => setDraft({ ...draft, title })}
          maxLength={120}
          placeholder={tr('people.form.titlePlaceholder')}
        />
        <EmployeeChoice
          label={tr('people.department')}
          value={draft.departmentId}
          onChange={(departmentId) => {
            if (draft.departmentId !== departmentId) setDraft({ ...draft, departmentId, teamId: '', teamName: '' });
          }}
          choices={[
            { value: '', label: tr('people.unassigned') },
            { value: 'new', label: tr('people.newDepartment') },
            ...units.departments.map((d) => ({ value: d.id, label: d.name })),
          ]}
        />
        {draft.departmentId === 'new' && (
          <AuthField
            label={tr('people.newDepartment')}
            value={draft.departmentName}
            onChangeText={(departmentName) => setDraft({ ...draft, departmentName })}
            maxLength={120}
          />
        )}
        <EmployeeChoice
          label={tr('team.col.team')}
          value={draft.teamId}
          onChange={(teamId) => setDraft({ ...draft, teamId })}
          choices={[
            { value: '', label: tr('team.noTeam') },
            { value: 'new', label: tr('people.newTeam') },
            ...teams.map((team) => ({ value: team.id, label: team.name })),
          ]}
        />
        {draft.teamId === 'new' && (
          <AuthField
            label={tr('people.newTeam')}
            value={draft.teamName}
            onChangeText={(teamName) => setDraft({ ...draft, teamName })}
            maxLength={120}
          />
        )}
        <EmployeeChoice
          label={tr('people.form.manager')}
          searchLabel={tr('people.form.managerSearch')}
          value={draft.managerId ?? ''}
          onChange={(id) => setDraft({ ...draft, managerId: id ? UserId(id) : undefined })}
          choices={[
            ...(initial && !initial.manager ? [{ value: '', label: tr('people.topOfOrg') }] : []),
            ...managers.map((m) => ({
              value: m.person.id,
              label: m.person.name,
              description: [m.person.title, m.department].join(' · '),
            })),
          ]}
        />
        {initial && !initial.access.canChangeRole ? (
          <Text variant="footnote" color="textSecondary">
            {tr(`role.${draft.role}`)} · {tr('people.form.roleLocked')}
          </Text>
        ) : (
          <EmployeeChoice
            label={tr('people.role')}
            value={draft.role}
            onChange={(role) => setDraft({ ...draft, role: role as RoleTemplate })}
            choices={roles.map((role) => ({ value: role, label: tr(`role.${role}`) }))}
          />
        )}
      </Card>
      {showRecord && (
        <Card>
          <EmployeeRecordFields values={record} onChange={setRecord} valid={recordValid} />
        </Card>
      )}
      {error !== null && (
        <Text variant="footnote" color={saved ? 'textSecondary' : 'danger'} accessibilityRole="alert">
          {tr(errorKey ?? 'people.form.checkStatus')}
        </Text>
      )}
      {saved ? (
        <Button title={tr('common.close')} onPress={() => router.back()} />
      ) : (
        <Button
          title={tr(initial ? 'common.save' : inviting ? 'people.form.offer' : 'people.form.add')}
          icon={initial ? 'check' : 'add'}
          size="large"
          onPress={() => void save()}
          disabled={!valid}
          loading={busy}
        />
      )}
    </Screen>
  );
}
