import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { IdentityManagement, IdentityOverview, IdentityPolicy, IdentityStatus } from '@/data/identityAccess';
import { useTheme } from '@/design/theme';
import { useResponsive } from '@/hooks/useResponsive';
import { useI18n } from '@/i18n';
import { identityText, identityTime, type IdentityLabel } from '@/i18n/identityAccess';

import { Button } from './Button';
import { Toggle } from './Controls';
import { DeskSelect } from './DeskChoices';
import { Card } from './Surface';
import { Text } from './Text';
import { Facts, Notice, RecordPanel } from './Workspace';
import { identityFailure } from './identityAccessChallenge';
import type { IdentityAccess } from './identityAccessGuard';
import { IdentityBrandMark } from './identityAccessLogin';

type Draft = { version: number; value: IdentityPolicy };
type Props = {
  access: IdentityAccess;
  admin: IdentityManagement;
  status: IdentityStatus;
  enroll: () => void;
  saved: (next: IdentityOverview) => void;
};

const limits = { 0: 'defaultLimit', 8: 'hours8', 24: 'hours24', 168: 'hours168' } as const;

export function IdentityAccessPolicy({ access, admin, status, enroll, saved }: Props) {
  const { api, refresh, name } = access;
  const demo = api.viewer.backend === 'demo';
  const i = useI18n();
  const c = identityText(i.locale);
  const { colors } = useTheme();
  const wide = useResponsive().width >= 1120;
  const [draft, setDraft] = useState<Draft>();
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<IdentityLabel>();
  const { domain, history } = admin;
  const form = draft?.value ?? admin.policy;
  const conflict = draft !== undefined && draft.version !== admin.version;
  const editable = admin.canEdit && status.level === 'aal2' && !conflict;
  const update = (change: Partial<IdentityPolicy>) => {
    if (!editable) return;
    setError(undefined);
    setDraft({ version: admin.version, value: { ...form, ...change } });
  };
  const changed =
    form.mfa !== admin.policy.mfa ||
    form.sso !== admin.policy.sso ||
    form.hours !== admin.policy.hours ||
    form.branding !== admin.policy.branding;
  const save = async () => {
    if (!editable || !draft || !changed || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const next = await api.save(draft.version, draft.value);
      setReview(false);
      setDraft(undefined);
      saved(next);
    } catch (e) {
      setError(identityFailure(e));
    } finally {
      setBusy(false);
    }
  };
  const reset = () => {
    setError(undefined);
    setDraft(undefined);
    setReview(false);
    void refresh();
  };
  const providerHint = !domain?.provider ? 'noProvider' : demo ? 'demoProvider' : 'providerInfo';
  const problem = conflict ? 'stale' : error;
  const trouble = problem ? (
    <View style={{ gap: 10 }}>
      <Notice error>{c(problem)}</Notice>
      <Button title={c('refresh')} icon="clock" size="small" variant="tonal" onPress={reset} />
    </View>
  ) : null;
  return (
    <>
      {!review && trouble}
      {(!admin.canEdit || status.level !== 'aal2') && (
        <Card style={s.row}>
          <Text variant="subhead" color="textSecondary" style={s.grow}>
            {c('enable')}
          </Text>
          {admin.canEdit && <Button title={c('setup')} onPress={enroll} icon="shield" size="small" />}
        </Card>
      )}
      <View style={[s.columns, wide && s.wide]}>
        <Card style={[s.stack, wide && s.column]}>
          <Text variant="title2" accessibilityRole="header">
            {c('rules')}
          </Text>
          <DeskSelect
            label={c('mfa')}
            disabled={!editable}
            value={form.mfa}
            onChange={(mfa) => update({ mfa })}
            options={(['optional', 'admins', 'all'] as const).map((id) => ({ id, label: c(id) }))}
          />
          <DeskSelect
            label={c('limit')}
            disabled={!editable}
            value={String(form.hours)}
            options={([0, 8, 24, 168] as const).map((hours) => ({ id: String(hours), label: c(limits[hours]) }))}
            onChange={(value) => update({ hours: Number(value) as IdentityPolicy['hours'] })}
          />
          <Text variant="footnote" color="textSecondary">
            {c('guidance')}
          </Text>
          <DeskSelect
            label={c('ssoName')}
            disabled={!editable || (!domain?.provider && form.sso === 'off')}
            value={form.sso}
            onChange={(sso) => update({ sso })}
            options={(['off', 'optional', 'required'] as const)
              .filter((id) => id === 'off' || id === form.sso || (domain?.provider && (id !== 'required' || status.sso)))
              .map((id) => ({ id, label: c(id) }))}
          />
          <Text variant="footnote" color="textSecondary">
            {c(providerHint)}
          </Text>
          {editable && (
            <Button
              title={c('save')}
              disabled={
                !changed ||
                (form.sso === 'required' && !status.sso) ||
                (form.branding && !domain) ||
                (form.sso !== 'off' && !domain?.provider)
              }
              onPress={() => setReview(true)}
            />
          )}
        </Card>
        <View style={[s.stack, wide && s.column]}>
          <Card style={s.stack}>
            <Text variant="title2" accessibilityRole="header">
              {c('domain')}
            </Text>
            {domain ? (
              <>
                <IdentityBrandMark brand={domain} domain={domain.domain} />
                <Text variant="caption" color="textSecondary">
                  {c('validUntil')} · {identityTime(domain.validUntil, i.tag)}
                </Text>
              </>
            ) : (
              <Text variant="subhead" color="textSecondary">
                {c('noDomain')}
              </Text>
            )}
            {(domain || form.branding) && (
              <>
                <View style={s.row}>
                  <Text variant="subhead" weight="600" style={s.grow}>
                    {c('branding')}
                  </Text>
                  {editable ? (
                    <Toggle label={c('branding')} value={form.branding} onValueChange={(branding) => update({ branding })} />
                  ) : (
                    <Text variant="subhead">{c(form.branding ? 'enabled' : 'off')}</Text>
                  )}
                </View>
                <Text variant="footnote" color="textSecondary">
                  {c('brandHint')}
                </Text>
              </>
            )}
          </Card>
          <Card style={s.stack}>
            <Text variant="headline" accessibilityRole="header">
              {c('changes')}
            </Text>
            {!history.length && (
              <Text variant="footnote" color="textSecondary">
                {c('noChanges')}
              </Text>
            )}
            {history.map((item) => (
              <View
                key={item.version}
                style={{ gap: 5, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.separator, paddingTop: 12 }}
              >
                <Text variant="subhead" weight="600" tabular>
                  #{item.version} · {identityTime(item.at, i.tag)}
                </Text>
                <Text variant="footnote" color="textSecondary">
                  MFA · {c(item.mfa)} / SSO · {c(item.sso)}
                </Text>
                <Text variant="footnote" color="textSecondary">
                  {c(limits[item.hours])} / {c('publicBrand')} · {c(item.branding ? 'enabled' : 'off')}
                </Text>
              </View>
            ))}
          </Card>
        </View>
      </View>
      {review && (
        <RecordPanel title={c('save')} subtitle={name} busy={busy} close={() => setReview(false)}>
          <Facts
            rows={[
              [c('mfa'), c(form.mfa)],
              [c('limit'), c(limits[form.hours])],
              [c('ssoName'), c(form.sso)],
              [c('publicBrand'), form.branding && domain ? domain.domain : c('off')],
            ]}
          />
          <Text variant="subhead">{c('impact')}</Text>
          {form.sso === 'required' && (
            <Text variant="subhead" color="warning">
              {c('risk')}
            </Text>
          )}
          {trouble}
          <Button title={c('apply')} loading={busy} disabled={!editable || !!problem} onPress={() => void save()} />
        </RecordPanel>
      )}
    </>
  );
}

const s = StyleSheet.create({
  columns: { gap: 18 },
  wide: { flexDirection: 'row', alignItems: 'flex-start' },
  column: { flex: 1, minWidth: 0 },
  stack: { gap: 16 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 },
  grow: { flex: 1, minWidth: 160 },
});
