import { Stack, router } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { Pill } from '@/components/Display';
import { ErrorState, LoadingBlock, Screen } from '@/components/Screen';
import { Text } from '@/components/Text';
import { DeskTabs, Notice } from '@/components/Workspace';
import { BenefitPlans, MonthlyCredits } from '@/components/peopleOpsBenefits';
import { Checklists, Recruitment } from '@/components/peopleOpsHiring';
import { PeopleOpsContext } from '@/components/peopleOpsKit';
import { DisciplinaryCases, EmployeeDocuments } from '@/components/peopleOpsRecords';
import type { PeopleOpsSnapshot } from '@/data/peopleOps';
import { usePeopleOps, usePeopleOpsSession, type PeopleOpsController } from '@/data/peopleOpsQueries';
import type { SessionInfo } from '@/data/types';
import { useI18n } from '@/i18n';
import { peopleOpsLabel } from '@/i18n/peopleOps';

type Tab = 'recruitment' | 'clearance' | 'documents' | 'cases' | 'benefits' | 'accruals';

export default function PeopleOps() {
  const { current, session, scope, backend } = usePeopleOpsSession();
  const t = peopleOpsLabel(useI18n().locale);
  return (
    <>
      <Stack.Screen options={{ title: t('title') }} />
      {current ? (
        <Workspace key={scope} session={current} backend={backend} />
      ) : (
        <Screen>
          {session.isError || (!session.isFetching && !!session.data) ? (
            <ErrorState message={t('forbidden')} onRetry={() => void session.refetch()} />
          ) : (
            <LoadingBlock />
          )}
        </Screen>
      )}
    </>
  );
}

function Workspace({ session, backend }: { session: SessionInfo; backend: 'live' | 'demo' }) {
  const ctl = usePeopleOps(session, backend);
  const { query } = ctl;
  if (query.isError)
    return (
      <Screen>
        <ErrorState onRetry={() => void ctl.reload()} />
      </Screen>
    );
  if (!query.data)
    return (
      <Screen>
        <LoadingBlock rows={4} />
      </Screen>
    );
  return <Desk data={query.data} ctl={ctl} demo={backend === 'demo'} />;
}

function Desk({ data, ctl, demo }: { data: PeopleOpsSnapshot; ctl: PeopleOpsController; demo: boolean }) {
  const t = peopleOpsLabel(useI18n().locale);
  const manager = data.access !== 'self';
  const [tab, setTab] = useState<Tab>(
    manager
      ? 'recruitment'
      : data.checklists.some((l) => !l.closed)
        ? 'clearance'
        : data.documents.length
          ? 'documents'
          : 'benefits',
  );
  const options: Tab[] = manager
    ? ['recruitment', 'clearance', 'documents', 'benefits', 'accruals']
    : ['clearance', 'documents', 'benefits', 'accruals'];
  if (data.access === 'hr') options.push('cases');
  const counts: Partial<Record<Tab, number>> = {
    clearance: data.checklists.filter((l) => !l.closed).length,
    documents: data.documents.filter((d) => !d.archived && (d.retainUntil <= data.today || (d.shared && !d.acknowledged))).length,
    benefits: manager ? data.enrollments.filter((e) => e.state === 'requested' && e.employee !== data.viewer).length : 0,
  };
  return (
    <PeopleOpsContext.Provider value={{ data, controller: ctl }}>
      <Screen onRefresh={ctl.reload} contentStyle={{ gap: 18 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
          <Pill tone="primary" icon="shield" label={manager ? t('title') : t('personal')} />
          <Text variant="footnote" color="textSecondary" style={{ flexGrow: 1, flexBasis: 150 }}>
            {demo ? t('demo') : data.people.find((p) => p.id === data.viewer)?.name}
          </Text>
          {manager && (
            <Button
              title={t('employees')}
              icon="people"
              variant="plain"
              size="small"
              onPress={() => router.push('/more/people')}
            />
          )}
          <Button
            title={t('refresh')}
            variant="plain"
            size="small"
            loading={ctl.query.isFetching}
            onPress={() => void ctl.reload()}
          />
        </View>
        <DeskTabs
          value={tab}
          onChange={(v) => {
            ctl.reset();
            setTab(v);
          }}
          options={options.map((id) => ({ id, label: t(id), count: counts[id] || undefined }))}
        />
        {ctl.saved && <Notice>{t('saved')}</Notice>}
        {tab === 'recruitment' && manager && <Recruitment />}
        {tab === 'clearance' && <Checklists />}
        {tab === 'documents' && <EmployeeDocuments />}
        {tab === 'cases' && data.access === 'hr' && <DisciplinaryCases />}
        {tab === 'benefits' && <BenefitPlans />}
        {tab === 'accruals' && <MonthlyCredits />}
      </Screen>
    </PeopleOpsContext.Provider>
  );
}
