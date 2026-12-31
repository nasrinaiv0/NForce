import { formatDuration, type DateKey } from '@nforce/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';
import { z } from 'zod';

import { keys } from '@/data/queries';
import { supabase } from '@/data/supabase';
import { useViewerKey } from '@/data/workforceQueries';
import { useI18n } from '@/i18n';
import { GridTable } from './GridTable';
import { FilterChips } from './ListToolbar';
import { ErrorState, LoadingBlock, Screen } from './Screen';
import { Card } from './Surface';
import { Text } from './Text';
import { Facts } from './Workspace';

const count = z.number().int().nonnegative();
const result = z
  .array(z.strictObject({ start: z.iso.date(), end: z.iso.date(), people: count, present: count, minutes: count, open: count }))
  .length(2);

/** Aggregate-only viewers cannot build meaningful totals from self-visible events. */
export function OrganizationTime({ compact = false, personal }: { compact?: boolean; personal?: React.ReactNode }) {
  const i = useI18n();
  const viewer = useViewerKey();
  const [weeks, setWeeks] = useState(4);
  const report = useQuery({
    queryKey: [...keys.all, 'org-time', ...viewer, weeks],
    gcTime: 0,
    staleTime: 0,
    refetchInterval: 60000,
    retry: false,
    enabled: viewer[0] === 'live' && !!viewer[2],
    queryFn: async () => {
      const { data, error } = await supabase().rpc('organization_time', { p_organization_id: viewer[1], p_weeks: weeks });
      if (error) throw error;
      return result.parse(data);
    },
  });
  const rows = report.isError ? undefined : report.data;
  const period = (r: z.infer<typeof result>[number]) =>
    i.date(r.start as DateKey) + ' – ' + i.date(r.end as DateKey, { month: 'short', day: 'numeric', year: 'numeric' });
  const current = rows?.[0];
  const state = report.isError ? <ErrorState onRetry={() => void report.refetch()} /> : <LoadingBlock />;
  if (compact)
    return (
      <Card style={{ gap: 12 }}>
        <Text variant="headline">{i.t('home.orgMetrics')}</Text>
        {current ? (
          <>
            <Text variant="footnote" color="textSecondary">
              {period(current)}
            </Text>
            <Facts
              rows={[
                [i.t('reports.headcount'), current.people],
                [i.t('reports.personDays'), current.present],
                [i.t('reports.workedHours'), formatDuration(current.minutes)],
              ]}
            />
          </>
        ) : (
          state
        )}
      </Card>
    );
  return (
    <Screen onRefresh={() => report.refetch()}>
      {personal}
      <View style={{ gap: 12 }}>
        <Text variant="title2">{i.t('home.orgMetrics')}</Text>
        <FilterChips
          options={[1, 4, 8].map((n) => ({ value: String(n), label: i.plural('reports.weeks', n) }))}
          value={String(weeks)}
          onChange={(v) => setWeeks(Number(v))}
        />
        <Text variant="footnote" color="textSecondary">
          {i.t('reports.aggregatesOnly')}
        </Text>
      </View>
      {rows ? (
        <GridTable tools={{id:'organization-time',area:'reports'}}
          caption={i.t('home.orgMetrics')}
          rows={rows}
          rowKey={(r) => r.start}
          columns={[
            {
              key: 'date',
              title: i.t('field.date'),
              width: 146,
              render: (r) => (
                <Text variant="footnote" weight="600">
                  {period(r)}
                </Text>
              ),
            },
            {
              key: 'hours',
              title: i.t('reports.workedHours'),
              width: 123,
              render: (r) => (
                <Text variant="label" color="primary">
                  {formatDuration(r.minutes)}
                </Text>
              ),
            },
            { key: 'days', title: i.t('reports.personDays'), width: 132, render: (r) => <Text>{r.present}</Text> },
            { key: 'people', title: i.t('reports.headcount'), width: 120, render: (r) => <Text>{r.people}</Text> },
            { key: 'open', title: i.t('desk.openShift'), width: 128, render: (r) => <Text>{r.open}</Text> },
          ]}
        />
      ) : (
        state
      )}
    </Screen>
  );
}
