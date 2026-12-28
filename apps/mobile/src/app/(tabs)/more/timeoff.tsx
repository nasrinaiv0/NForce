import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ApproverChain } from '@/components/ApproverChain';
import { Button } from '@/components/Button';
import { Meter } from '@/components/Display';
import { MyRequestsTable } from '@/components/ApprovalTable';
import { DeskSearch, matches } from '@/components/Workspace';
import { ErrorState, LoadingBlock, Screen } from '@/components/Screen';
import { Card } from '@/components/Surface';
import { Text } from '@/components/Text';
import { errorMessage, keys, queryClient, useApproverPreview, useBalances, useMyRequests, useSession } from '@/data/queries';
import { useTheme } from '@/design/theme';
import { useResponsive } from '@/hooks/useResponsive';
import { useI18n } from '@/i18n';
import { requestTitle } from '@/components/requestText';

export default function TimeOffScreen() {
  const t = useTheme();
  const i18n = useI18n();
  const { isDesktop } = useResponsive();
  const balances = useBalances();
  const requests = useMyRequests();
  const chain = useApproverPreview();
  const session = useSession();
  const [query,setQuery]=useState('');
  const rows=(requests.data??[]).filter(r=>{
    const desc=requestTitle(r,i18n);
    return matches(query,desc.title,desc.subtitle,i18n.t(`approvals.status.${r.status}`));
  });
  const refresh = () => Promise.all([queryClient.invalidateQueries({ queryKey: keys.balances() }), queryClient.invalidateQueries({ queryKey: keys.requests() })]);

  const balancesBlock = (
    <View style={{ gap: t.space.md }}>
      <Button title={i18n.t('timeoff.new')} icon="add" onPress={() => router.push('/request-time-off')} />
      {chain.data !== undefined && (
        <Card style={{ gap: t.space.sm }}>
          <Text variant="footnote" color="textSecondary" weight="600">
            {i18n.t('approvals.routeTo')}
          </Text>
          <ApproverChain steps={chain.data} i18n={i18n} />
        </Card>
      )}
      {chain.isError && (
        <Card style={{ backgroundColor: t.colors.fill }}>
          <Text variant="footnote" color="textSecondary" accessibilityRole="alert">
            {errorMessage(chain.error, i18n.t('common.errorBody'))}
          </Text>
        </Card>
      )}
      {balances.isError ? (
        <ErrorState onRetry={() => void balances.refetch()} />
      ) : balances.data === undefined ? (
        <LoadingBlock rows={3} height={64} />
      ) : (
        balances.data.map((b) => (
          <Card key={b.leaveTypeId} style={{ gap: t.space.sm }}>
            <View style={styles.rowBetween}>
              <Text variant="headline">{b.name}</Text>
              <Text variant="subhead" color="textSecondary" tabular>
                {i18n.t('timeoff.of', { available: i18n.number(b.available), entitled: i18n.number(b.entitled) })}
              </Text>
            </View>
            <Meter value={b.available / b.entitled} color={`hsl(${b.hue}, 70%, ${t.scheme === 'dark' ? 65 : 45}%)`} height={8} />
          </Card>
        ))
      )}
    </View>
  );

  const requestsBlock = (
    <View style={{ gap: t.space.md }}>
      <View style={styles.rowBetween}>
        <Text variant={t.flavor === 'ios' ? 'title2' : 'headline'} accessibilityRole="header">
          {i18n.t('timeoff.myRequests')}
        </Text>
      </View>
      <DeskSearch placeholder={i18n.t('list.search')} value={query} onChange={setQuery}/>
      {requests.isError ? <ErrorState onRetry={()=>void requests.refetch()}/> :
        !requests.data||!session.data ? <LoadingBlock rows={2} height={52}/> :
        <MyRequestsTable rows={rows} person={session.data.user}/>}
    </View>
  );

  return (
    <Screen onRefresh={refresh} maxWidth={1100}>
      {isDesktop ? (
        <View style={[styles.columns, { gap: t.space.xxl }]}>
          <View style={{ flex: 1 }}>{balancesBlock}</View>
          <View style={{ flex: 1.3 }}>{requestsBlock}</View>
        </View>
      ) : (
        <>
          {balancesBlock}
          {requestsBlock}
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  columns: { flexDirection: 'row', alignItems: 'flex-start' },
  reqRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 },
});
