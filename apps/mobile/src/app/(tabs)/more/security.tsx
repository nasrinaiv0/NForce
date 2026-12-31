import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { Pill } from '@/components/Display';
import { Icon } from '@/components/Icon';
import { ErrorState, LoadingBlock, Screen } from '@/components/Screen';
import { Card } from '@/components/Surface';
import { Text } from '@/components/Text';
import { DeskTabs, Facts, Notice, RecordPanel } from '@/components/Workspace';
import { IdentityAccessChallenge, identityFailure } from '@/components/identityAccessChallenge';
import { IdentityAccessBoundary, type IdentityAccess } from '@/components/identityAccessGuard';
import { IdentityAccessPolicy } from '@/components/identityAccessPolicy';
import type { IdentityDevice, IdentityOverview } from '@/data/identityAccess';
import { useTheme } from '@/design/theme';
import { useResponsive } from '@/hooks/useResponsive';
import { useI18n } from '@/i18n';
import { identityText, identityTime, type IdentityLabel } from '@/i18n/identityAccess';

export default function Security() {
  return <IdentityAccessBoundary>{(access) => <Workspace access={access} />}</IdentityAccessBoundary>;
}

function Workspace({ access }: { access: IdentityAccess }) {
  const { api, name, queryKey, refresh } = access;
  const i = useI18n();
  const c = identityText(i.locale);
  const qc = useQueryClient();
  const key = [...queryKey, 'overview'];
  const overview = useQuery({
    queryKey: key,
    queryFn: api.overview,
    retry: false,
    networkMode: 'always',
    gcTime: 0,
    staleTime: 0,
  });
  const [tab, choose] = useState<'personal' | 'workspace'>('personal');
  const [panel, show] = useState<'enroll' | 'others' | 'local'>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<IdentityLabel>();
  const [error, setError] = useState<IdentityLabel>();
  const data = overview.data;
  const reload = async () => {
    setNotice(undefined);
    setError(undefined);
    await refresh();
  };
  const close = () => {
    show(undefined);
    setError(undefined);
  };
  const complete = async () => {
    setBusy(false);
    close();
    await reload();
  };
  const enroll = () => {
    setNotice(undefined);
    show('enroll');
  };
  const saved = (value: IdentityOverview) => {
    if (qc.getQueryState(key)) qc.setQueryData(key, value);
    setNotice('saved');
    void qc.invalidateQueries({ queryKey: [...queryKey, 'status'] });
  };
  const signOut = async (scope: 'others' | 'local') => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.signOut(scope);
      close();
      if (scope === 'others') {
        setNotice('ended');
        await refresh();
      } else if (api.viewer.backend === 'demo') await qc.invalidateQueries({ queryKey: [...queryKey, 'status'] });
    } catch (e) {
      setError(identityFailure(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Screen onRefresh={reload} maxWidth={1120} contentStyle={{ gap: 18 }}>
      <View style={s.row}>
        <View style={s.title}>
          <Text variant="title" accessibilityRole="header">
            {c('security')}
          </Text>
          <Text variant="subhead" color="textSecondary">
            {name}
          </Text>
        </View>
        <Button
          variant="plain"
          size="small"
          title={c('refresh')}
          disabled={busy || overview.isFetching}
          onPress={() => void reload()}
        />
      </View>
      {api.viewer.backend === 'demo' && (
        <Text variant="footnote" color="textSecondary">
          {c('fictional')}
        </Text>
      )}
      {overview.isError ? (
        <ErrorState message={c('unavailable')} onRetry={() => void reload()} />
      ) : !data ? (
        <LoadingBlock />
      ) : (
        <>
          {data.admin && (
            <DeskTabs
              value={tab}
              onChange={(next) => {
                choose(next);
                setNotice(undefined);
              }}
              options={[
                { id: 'personal', label: c('personal') },
                { id: 'workspace', label: c('workspace') },
              ]}
            />
          )}
          {notice && <Notice>{c(notice)}</Notice>}
          {tab === 'workspace' && data.admin ? (
            <IdentityAccessPolicy access={access} status={data.status} admin={data.admin} saved={saved} enroll={enroll} />
          ) : (
            <Account
              data={data}
              enroll={enroll}
              signOut={(scope) => {
                setNotice(undefined);
                show(scope);
              }}
            />
          )}
          {panel === 'enroll' && (
            <RecordPanel title={c('auth')} subtitle={name} close={close} busy={busy}>
              <Text variant="subhead" color="textSecondary">
                {c('moreProtection')}
              </Text>
              <IdentityAccessChallenge api={api} enrolled={data.status.enrolled} complete={complete} onBusy={setBusy} />
            </RecordPanel>
          )}
          {(panel === 'others' || panel === 'local') && (
            <RecordPanel title={c(panel)} subtitle={name} close={close} busy={busy}>
              <Text variant="body">{c(panel === 'others' ? 'confirmOthers' : 'confirmLocal')}</Text>
              {error && <Notice error>{c(error)}</Notice>}
              <Button title={c('confirm')} variant="destructive" loading={busy} onPress={() => void signOut(panel)} />
            </RecordPanel>
          )}
        </>
      )}
    </Screen>
  );
}

function Account({
  data,
  enroll,
  signOut,
}: {
  data: IdentityOverview;
  enroll: () => void;
  signOut: (scope: 'others' | 'local') => void;
}) {
  const i = useI18n();
  const c = identityText(i.locale);
  const wide = useResponsive().width >= 1120;
  const { colors } = useTheme();
  const { status, sessions, sessionCount } = data;
  return (
    <View style={[s.columns, wide && s.wide]}>
      <View style={[s.columns, wide && s.left]}>
        <Card style={s.stack}>
          <View style={s.row}>
            <View style={[s.badge, { backgroundColor: colors.primaryContainer }]}>
              <Icon name="shield" color={colors.primary} size={25} />
            </View>
            <Pill label={c(status.enrolled ? 'verified' : 'optional')} tone={status.enrolled ? 'success' : 'neutral'} dot />
          </View>
          <View style={{ gap: 7 }}>
            <Text variant="title2" accessibilityRole="header">
              {c('protected')}
            </Text>
            <Text variant="subhead" color="textSecondary">
              {c(status.enrolled ? 'protectedBody' : 'moreProtection')}
            </Text>
          </View>
          {!status.enrolled && <Button title={c('setup')} onPress={enroll} />}
        </Card>
        <Card style={s.stack}>
          <Text variant="headline" accessibilityRole="header">
            {c('session')}
          </Text>
          <Facts
            rows={[
              [c('provider'), c(status.sso ? 'ssoName' : 'standard')],
              [c('assurance'), status.level.toUpperCase()],
              [c('expires'), status.expiresAt ? identityTime(status.expiresAt, i.tag) : c('defaultLimit')],
            ]}
          />
          <Button title={c('local')} size="small" icon="logout" variant="plain" onPress={() => signOut('local')} />
        </Card>
      </View>
      <Card style={[s.stack, wide && s.right]}>
        <View style={s.row}>
          <Text variant="title2" style={{ flex: 1 }} accessibilityRole="header">
            {c('devices')}
          </Text>
          <Pill label={i.number(sessionCount)} tone="primary" />
        </View>
        <Text variant="footnote" color="textSecondary">
          {c('deviceInfo')}
        </Text>
        {sessionCount > sessions.length && (
          <Text variant="caption" color="textSecondary">
            {c('recent')}
          </Text>
        )}
        {!sessions.length && (
          <Text variant="subhead" color="textSecondary">
            {c('empty')}
          </Text>
        )}
        {sessions.map((row, index) => (
          <Device key={row.started + index} row={row} />
        ))}
        {sessionCount > 1 && <Button title={c('others')} variant="tonal" onPress={() => signOut('others')} />}
      </Card>
    </View>
  );
}

const platforms = { android: 'Android', windows: 'Windows', ios: 'iOS', mac: 'macOS', linux: 'Linux' };
const browsers = { edge: 'Edge', firefox: 'Firefox', safari: 'Safari', chrome: 'Chrome' };
function Device({ row }: { row: IdentityDevice }) {
  const i = useI18n();
  const c = identityText(i.locale);
  const { colors } = useTheme();
  const { platform, browser } = row;
  const label = [platform === 'other' ? '' : platforms[platform], browser === 'other' ? '' : browsers[browser]]
    .filter(Boolean)
    .join(' · ');
  return (
    <View style={[s.device, { borderColor: colors.separator }]}>
      <View style={s.row}>
        <Icon name={platform === 'ios' || platform === 'android' ? 'phone' : 'globe'} color={colors.textSecondary} size={21} />
        <Text variant="headline" style={{ flexGrow: 1, flexShrink: 1 }}>
          {label || c('unknown')}
        </Text>
        {row.current && <Pill label={c('current')} tone="success" icon="checkCircle" />}
      </View>
      <Text variant="footnote" color="textSecondary" tabular>
        {c('started')} · {identityTime(row.started, i.tag)}
      </Text>
      <Text variant="footnote" color="textSecondary" tabular>
        {c('updated')} · {identityTime(row.updated, i.tag)}
      </Text>
    </View>
  );
}
const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, justifyContent: 'space-between', flexWrap: 'wrap' },
  title: { flex: 1, minWidth: 140, gap: 4 },
  columns: { gap: 18 },
  wide: { flexDirection: 'row', alignItems: 'flex-start' },
  left: { flex: 0.92, minWidth: 0 },
  right: { flex: 1.08, minWidth: 0 },
  stack: { gap: 16 },
  badge: { width: 46, height: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 14 },
  device: { paddingTop: 16, borderTopWidth: StyleSheet.hairlineWidth, gap: 7 },
});
