import { ApprovalRouting } from '@/components/ApprovalRouting';
import { ActivityPolicy } from '@/components/ActivityPolicy';
import { DepartmentDashboards } from '@/components/DepartmentDashboards';
import { CompanyStructure } from '@/components/CompanyStructure';
import { RoleProfiles } from '@/components/RoleProfiles';
import { localized } from '@/i18n/copy';
import { ROLE_GRANTS, ROLE_TEMPLATES, type RoleTemplate } from '@nforce/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { Image, Platform, StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Toggle } from '@/components/Controls';
import { GridTable } from '@/components/GridTable';
import { LogoPicker } from '@/components/LogoPicker';
import { ErrorState, LoadingBlock, Screen } from '@/components/Screen';
import { Card } from '@/components/Surface';
import { Text } from '@/components/Text';
import { Touchable } from '@/components/Touchable';
import { DeskField, DeskSearch, DeskTabs, Notice, PersonCell, matches } from '@/components/Workspace';
import {
  blocking,
  colors,
  controls,
  profileSchema,
  type Business,
  type Control,
  type OrgChange,
  type OrgSettings,
  type Scope,
  type Sales,
} from '@/data/organization';
import { workspaceCall, errorMessage, keys, useAdmin, useSession } from '@/data/queries';
import type { DirectoryEntry, SessionInfo } from '@/data/types';
import { usePreference } from '@/state/preferences';
import { useTheme } from '@/design/theme';
import { useResponsive } from '@/hooks/useResponsive';
import { useI18n } from '@/i18n';
import { orgLabels } from '@/i18n/organization';

type Tab = 'business' | 'departments' | 'access' | 'roles' | 'structure' | 'activities' | 'routing';
type Save = { save: (change: OrgChange, done?: () => void) => void; busy: boolean };

export default function Organization() {
  const session = useSession();
  const i = useI18n();
  if (session.isError)
    return (
      <Screen>
        <ErrorState onRetry={() => void session.refetch()} />
      </Screen>
    );
  if (!session.data)
    return (
      <Screen>
        <LoadingBlock />
      </Screen>
    );
  if (!session.data.capabilities.manageSettings)
    return (
      <Screen>
        <Notice error>{i.t('desk.unavailable')}</Notice>
      </Screen>
    );
  return <Settings key={session.data.organization.id + session.data.user.id} session={session.data} />;
}

function Settings({ session }: { session: SessionInfo }) {
  const i = useI18n();
  const c = orgLabels[i.locale];
  const admin = useAdmin();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>('business');
  const [saved, setSaved] = useState(false);
  const viewer = [usePreference('backend'), session.organization.id, session.user.id, session.role] as const;
  const call = workspaceCall(viewer);
  const key = [...keys.all, 'organization-settings', ...viewer];
  const config = useQuery({
    queryKey: key,
    queryFn: () => call(client => client.organizationSettings()),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const update = useMutation({
    mutationFn: ({ version, change }: { version: number; change: OrgChange }) => call(client => client.updateOrganization(version, change)),
    onSuccess: async (data) => {
      if (!qc.getQueryState(key)) return;
      qc.setQueryData(key, data);
      await qc.invalidateQueries({ queryKey: keys.all, predicate: (q) => q.queryKey[1] !== 'organization-settings' });
      setSaved(true);
    },
  });
  const reload = async () => {
    update.reset();
    setSaved(false);
    await Promise.all([config.refetch(), admin.refetch()]);
  };
  if (config.isError || admin.isError)
    return (
      <Screen>
        <ErrorState onRetry={() => void reload()} />
      </Screen>
    );
  if (!config.data || !admin.data)
    return (
      <Screen>
        <LoadingBlock />
      </Screen>
    );
  const value = config.data;
  const form: Save = {
    busy: update.isPending,
    save: (change, done) => {
      setSaved(false);
      update.mutate({ version: value.version, change }, { onSuccess: () => done?.() });
    },
  };
  const members = admin.data.members;
  return (
    <Screen maxWidth={1380} contentStyle={{ gap: 18 }}>
      <View style={s.spread}>
        <DeskTabs<Tab>
          value={tab}
          onChange={(next) => {
            if (!form.busy) {
              setTab(next);
              setSaved(false);
              update.reset();
            }
          }}
          options={[
            { id: 'business', label: c.business },
            { id: 'departments', label: c.departments },
            { id: 'structure', label: localized(i.locale)('Structure','Estructura','Istruktura') },
            { id: 'access', label: c.access },
            { id: 'routing',label:localized(i.locale)('Approval rules','Reglas de aprobación','Mga patakaran sa pag-apruba') },
            { id: 'activities',label:localized(i.locale)('Clock activities','Actividades de fichaje','Mga aktibidad') },
            { id: 'roles', label: localized(i.locale)('Custom roles','Roles personalizados','Mga tungkulin') },
          ]}
        />
        <Text variant="footnote" color="textSecondary">
          {members.length} {i.t('payroll.employees')} · {value.departments.length} {c.departments}
        </Text>
      </View>
      {saved && <Notice>{c.saved}</Notice>}
      {update.isError && (
        <View style={s.spread}>
          <Notice error>{errorMessage(update.error, i.t('common.errorBody'))}</Notice>
          <Button title={c.reload} variant="tonal" size="small" onPress={() => void reload()} />
        </View>
      )}
      {tab==='departments'&&<DepartmentDashboards session={session} departments={value.departments}/>}
      {tab === 'routing'? <ApprovalRouting/>:tab === 'activities'? <ActivityPolicy/>:tab === 'structure' ? <CompanyStructure session={session}/> : tab === 'roles' ? <RoleProfiles session={session} members={members}/> : tab === 'business' ? (
        <Profile key={value.version} profile={value.profile} {...form} />
      ) : (
        <AccessTable
          key={tab}
          departmentsOnly={tab === 'departments'}
          value={value}
          members={members}
          session={session}
          {...form}
        />
      )}
    </Screen>
  );
}

function Profile({ profile, save, busy }: Save & { profile: Business }) {
  const i = useI18n();
  const c = orgLabels[i.locale];
  const { width } = useResponsive();
  const [draft, setDraft] = useState(profile);
  const [invalid, setInvalid] = useState(false);
  const changed = JSON.stringify(draft) !== JSON.stringify(profile);
  const valid = profileSchema.safeParse(draft).success;
  const change = (field: keyof Business, value: string) => setDraft((prev) => ({ ...prev, [field]: value }));
  const pick = (uri: string) => {
    setInvalid(false);
    change('logo', uri);
  };
  const field = (k: Exclude<keyof Business, 'color' | 'logo'>, max: number) => (
    <View style={{ flex: 1, minWidth: 195 }}>
      <DeskField
        label={c[k]}
        value={draft[k]}
        maxLength={max}
        onChangeText={(v) => change(k, v)}
        autoCapitalize={k === 'website' || k === 'email' ? 'none' : 'sentences'}
      />
    </View>
  );
  return (
    <View style={s.stack}>
      <View style={[s.split, width < 1090 && s.column]}>
        <Card style={[s.stack, width >= 1090 && { flex: 2 }]}>
          <Text variant="title2" accessibilityRole="header">
            {c.business}
          </Text>
          <View style={s.pair}>
            {field('name', 96)}
            {field('legalName', 150)}
          </View>
          <View style={s.pair}>
            {field('industry', 80)}
            {field('website', 180)}
          </View>
          <View style={s.pair}>
            {field('email', 150)}
            {field('phone', 40)}
          </View>
          <DeskField label={c.address} maxLength={240} value={draft.address} onChangeText={(v) => change('address', v)} />
          {!valid && <Notice error>{c.invalid}</Notice>}
        </Card>
        <Card style={[s.stack, width >= 1090 && { flex: 1, minWidth: 320 }]}>
          <Text variant="title2" accessibilityRole="header">
            {c.brand}
          </Text>
          <View style={{ gap: 7 }}>
            <Text variant="label" color="textSecondary">
              {c.preview}
            </Text>
            <View style={[s.brand, { backgroundColor: colors[draft.color] }]}>
              <Image
                style={s.logo}
                resizeMode="contain"
                source={draft.logo ? { uri: draft.logo } : require('../../../../assets/brand/logo.png')}
                accessibilityLabel={draft.name}
              />
              <View style={{ flex: 1 }}>
                <Text variant="title2" style={{ color: 'white' }}>
                  NForce
                </Text>
                <Text variant="footnote" style={{ color: '#D4E0EC' }} numberOfLines={2}>
                  {draft.name}
                </Text>
              </View>
            </View>
          </View>
          {Platform.OS === 'web' && (
            <>
              <View style={s.pair}>
                <LogoPicker choose={pick} error={() => setInvalid(true)} />
                {draft.logo && <Button title={c.remove} variant="plain" size="small" onPress={() => pick('')} />}
              </View>
              <Text variant="footnote" color={invalid ? 'danger' : 'textSecondary'}>
                {invalid ? c.logoError : c.logoHint}
              </Text>
            </>
          )}
          <Text variant="label">{c.palette}</Text>
          <View style={s.pair}>
            {(Object.keys(colors) as Business['color'][]).map((k) => (
              <Touchable
                key={k}
                accessibilityLabel={c.palette + ' · ' + k}
                accessibilityRole="radio"
                accessibilityState={{ checked: draft.color === k }}
                onPress={() => change('color', k)}
                style={[s.color, { backgroundColor: colors[k] }]}
              >
                <Text weight="700" style={{ color: 'white' }}>
                  {draft.color === k ? '✓' : ''}
                </Text>
              </Touchable>
            ))}
          </View>
        </Card>
      </View>
      <View style={[s.pair, { justifyContent: 'flex-end' }]}>
        {changed && (
          <Button
            title={i.t('common.cancel')}
            variant="plain"
            disabled={busy}
            onPress={() => {
              setDraft(profile);
              setInvalid(false);
            }}
          />
        )}
        <Button
          title={i.t('common.save')}
          loading={busy}
          disabled={!valid || !changed}
          onPress={() => save({ kind: 'profile', profile: draft })}
        />
      </View>
    </View>
  );
}

type Row = { id: string; name: string; meta: string; member?: DirectoryEntry; role?: RoleTemplate; count: number };
type Props = Save & { departmentsOnly: boolean; value: OrgSettings; members: readonly DirectoryEntry[]; session: SessionInfo };
function AccessTable(props: Props) {
  const { departmentsOnly, value, members, busy } = props;
  const i = useI18n();
  const c = orgLabels[i.locale];
  const { width } = useResponsive();
  const t = useTheme();
  const [scope, setScope] = useState<Scope>(departmentsOnly ? 'department' : 'employee');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string>();
  const [limit, setLimit] = useState(25);
  const roles = ROLE_TEMPLATES;
  const rows: Row[] =
    scope === 'organization'
      ? [{ id: 'all', name: value.profile.name, meta: i.t('org.title'), count: members.length }]
      : scope === 'role'
        ? roles.map((role) => ({
            id: role,
            name: i.t(`role.${role}`),
            role,
            meta: i.t('field.role'),
            count: members.filter((m) => m.role === role).length,
          }))
        : scope === 'department'
          ? value.departments.map((d) => ({
              ...d,
              meta: i.t('field.department'),
              count: members.filter((m) => m.departmentKey === d.id).length,
            }))
          : members.map((member) => ({
              id: member.person.id,
              name: member.person.name,
              meta: i.t(`role.${member.role}`),
              role: member.role,
              member,
              count: 1,
            }));
  const direct = new Map(value.rules.filter((r) => r.scope === scope).map((r) => [r.id, r]));
  const addOn = (row: Row) => {
    const mode = direct.get(row.id)?.sales;
    return mode === 'view' ? c.view : mode === 'edit' ? c.editSales : '';
  };
  const filtered = rows
    .filter((r) => matches(search, r.name, r.meta, r.member?.department, r.member?.manager?.name, addOn(r) && 'CRM ' + addOn(r)))
    .sort((a, b) => a.name.localeCompare(b.name));
  const isNew = departmentsOnly && selected === 'new';
  const current = isNew ? undefined : (filtered.find((r) => r.id === selected) ?? filtered[0]);
  const names: Record<Scope, string> = {
    organization: i.t('org.title'),
    role: i.t('field.role'),
    department: i.t('field.department'),
    employee: i.t('payroll.employees'),
  };
  const ruleCount = (row: Row) => direct.get(row.id)?.blocked.length ?? 0;
  return (
    <View style={s.stack}>
      {!departmentsOnly && (
        <View style={s.pair}>
          {(['employee', 'role', 'department', 'organization'] as const).map((k) => (
            <Button
              key={k}
              size="small"
              title={names[k]}
              variant={scope === k ? 'filled' : 'tonal'}
              disabled={busy}
              onPress={() => {
                setScope(k);
                setSelected(undefined);
                setSearch('');
                setLimit(25);
              }}
            />
          ))}
        </View>
      )}
      <View style={[s.split, width < 1140 && s.column]}>
        <View style={[s.stack, width >= 1140 && { flex: 1 }]}>
          <View style={s.spread}>
            <View style={{ flex: 1, minWidth: 220 }}>
              <DeskSearch
                value={search}
                placeholder={c.search}
                onChange={(next) => {
                  setSearch(next);
                  setSelected(undefined);
                  setLimit(25);
                }}
              />
            </View>
            {departmentsOnly && (
              <Button
                title={c.create}
                icon="add"
                variant="tonal"
                size="small"
                disabled={busy}
                onPress={() => setSelected('new')}
              />
            )}
          </View>
          <GridTable<Row>
            caption={names[scope]}
            rows={filtered.slice(0, limit)}
            rowKey={(r) => r.id}
            rowLabel={(r) => [r.name, r.meta, r.member?.department, addOn(r) && 'CRM ' + addOn(r)].filter(Boolean).join(', ')}
            onRowPress={(r) => {
              if (!busy) setSelected(r.id);
            }}
            rowTint={(r) => (r.id === current?.id ? t.colors.primaryContainer : undefined)}
            emptyLabel={i.t('list.noMatches')}
            columns={[
              {
                key: 'name',
                title: names[scope],
                width: 183,
                render: (r) => <PersonCell compact name={r.name} meta={r.member ? r.meta : ''} />,
              },
              ...(scope === 'employee'
                ? [
                    {
                      key: 'dept',
                      title: i.t('field.department'),
                      width: 112,
                      render: (r: Row) => <Text variant="footnote">{r.member?.department}</Text>,
                    },
                    {
                      key: 'mgr',
                      title: i.t('field.manager'),
                      width: 115,
                      render: (r: Row) => <Text variant="footnote">{r.member?.manager?.name ?? '—'}</Text>,
                    },
                    {
                      key: 'sales',
                      title: 'CRM +',
                      width: 76,
                      render: (r: Row) => (
                        <Text variant="footnote" color={addOn(r) ? 'primary' : 'textSecondary'}>
                          {addOn(r) || '—'}
                        </Text>
                      ),
                    },
                  ]
                : [
                    {
                      key: 'members',
                      title: c.members,
                      width: 100,
                      render: (r: Row) => (
                        <Text variant="footnote" tabular>
                          {r.count}
                        </Text>
                      ),
                    },
                  ]),
              {
                key: 'rules',
                title: c.rules,
                width: 100,
                align: 'right',
                render: (r) => (
                  <Text variant="footnote" tabular color={ruleCount(r) ? 'warning' : 'textSecondary'}>
                    {ruleCount(r)}
                  </Text>
                ),
              },
            ]}
          />
          {filtered.length > limit && <Button title={i.t('tabs.more')} variant="plain" onPress={() => setLimit(limit + 25)} />}
        </View>
        <View style={{ width: width >= 1140 ? 350 : '100%' }}>
          {departmentsOnly && (isNew || current) ? (
            <Department
              key={String(value.version) + selected + current?.id}
              {...props}
              row={current}
              created={() => {
                setSelected(undefined);
                setSearch('');
              }}
            />
          ) : current ? (
            <Restrictions key={[scope, current.id, value.version].join('|')} {...props} scope={scope} row={current} />
          ) : (
            <Notice>{c.details}</Notice>
          )}
        </View>
      </View>
    </View>
  );
}

function Department({ save, busy, row, created }: Save & { row: Row | undefined; created: () => void }) {
  const i = useI18n();
  const c = orgLabels[i.locale];
  const [name, setName] = useState(row?.name ?? '');
  return (
    <Card style={s.stack}>
      <Text variant="headline">{row ? c.edit : c.create}</Text>
      <DeskField label={i.t('field.name')} value={name} onChangeText={setName} maxLength={96} />
      <Text variant="footnote" color="textSecondary">
        {c.teamNote}
      </Text>
      <Button
        title={i.t('common.save')}
        disabled={name.trim().length < 2 || name.trim() === row?.name}
        loading={busy}
        onPress={() => save({ kind: 'department', id: row?.id ?? null, name }, row ? undefined : created)}
      />
    </Card>
  );
}

function Restrictions({ scope, row, value, session, save, busy }: Props & { scope: Scope; row: Row }) {
  const i = useI18n();
  const c = orgLabels[i.locale];
  const t = useTheme();
  const owner = session.capabilities.approveAnything;
  const own = value.rules.find((r) => r.scope === scope && r.id === row.id);
  const [sales, setSales] = useState<Sales>(own?.sales);
  const [blocked, setBlocked] = useState<Control[]>(own?.blocked ?? []);
  const other = row.member
    ? blocking(
        value.rules.filter((r) => r !== own),
        row.member.role,
        row.member.departmentKey ?? '',
        row.id,
      )
    : value.rules.filter((r) => r !== own && r.scope === 'organization').flatMap((r) => r.blocked);
  const dirty = sales !== own?.sales || controls.some((k) => blocked.includes(k) !== (own?.blocked.includes(k) ?? false));
  return (
    <Card style={{ gap: 12 }}>
      <Text variant="title2" accessibilityRole="header">
        {row.name}
      </Text>
      <Text variant="footnote" color="textSecondary">
        {owner ? c.explain : c.read}
      </Text>
      {row.member && row.member.role !== 'owner' && (
        <View style={{ gap: 6 }}>
          <Text variant="label">{c.sales}</Text>
          {owner ? (
            <View style={s.pair}>
              {([undefined, 'view', 'edit'] as const).map((level) => (
                <Button
                  key={level ?? 'none'}
                  size="small"
                  title={level === 'view' ? c.view : level === 'edit' ? c.editSales : c.none}
                  disabled={busy}
                  variant={sales === level ? 'filled' : 'tonal'}
                  onPress={() => setSales(level)}
                />
              ))}
            </View>
          ) : (
            <Text>{sales === 'view' ? c.view : sales === 'edit' ? c.editSales : c.none}</Text>
          )}
        </View>
      )}
      {controls.map((k) => {
        const outside =
          !(k === 'crm.manage' && sales === 'edit') && row.role && !ROLE_GRANTS[row.role].some((grant) => grant.permission === k);
        const checked = blocked.includes(k);
        return (
          <View style={[s.spread, { borderTopWidth: 1, borderColor: t.colors.separator, paddingTop: 9 }]} key={k}>
            <View style={{ flex: 1 }}>
              <Text variant="subhead" weight="600">
                {c[k]}
              </Text>
              <Text variant="caption" color={checked ? 'warning' : 'textSecondary'}>
                {checked ? c.assigned : outside ? c.unavailable : other.includes(k) ? c.inherited : c.allowed}
              </Text>
            </View>
            {owner && (!outside || checked) && (
              <Toggle
                label={c.assigned + ' · ' + c[k]}
                value={checked}
                onValueChange={(on) => setBlocked((prev) => (on ? [...prev, k] : prev.filter((op) => op !== k)))}
              />
            )}
          </View>
        );
      })}
      <Text variant="caption" color="textSecondary">
        {c.locked}
      </Text>
      {owner && (
        <Button
          title={i.t('common.save')}
          disabled={!dirty}
          loading={busy}
          onPress={() => save({ kind: 'access', rule: { scope, id: row.id, blocked, ...(sales ? { sales } : {}) } })}
        />
      )}
      {row.member && row.id !== session.user.id && session.capabilities.managePeople && (
        <Button
          title={i.t('people.edit')}
          variant="tonal"
          size="small"
          onPress={() => router.push({ pathname: '/employee-form', params: { id: row.id } })}
        />
      )}
    </Card>
  );
}

const s = StyleSheet.create({
  split: { flexDirection: 'row', gap: 20, alignItems: 'flex-start' },
  column: { flexDirection: 'column', alignItems: 'stretch' },
  spread: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' },
  pair: { flexDirection: 'row', alignItems: 'center', gap: 12, flexWrap: 'wrap' },
  stack: { gap: 16 },
  brand: { padding: 16, borderRadius: 12, gap: 12, flexDirection: 'row', alignItems: 'center' },
  logo: { width: 48, height: 48, backgroundColor: 'white', borderRadius: 12 },
  color: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
});
