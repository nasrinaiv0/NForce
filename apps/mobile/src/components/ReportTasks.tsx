import { UserId } from '@nforce/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';
import { workspaceCall, keys } from '@/data/queries';
import type { TeamReport } from '@/data/workforce';
import { useViewerKey } from '@/data/workforceQueries';
import { useI18n } from '@/i18n';
import { Button } from './Button';
import { EmployeeChoice } from './EmployeeFields';
import { GridTable } from './GridTable';
import { ErrorState, LoadingBlock } from './Screen';
import { Text } from './Text';
import { Notice, RecordPanel } from './Workspace';

export function ReportTasks({ report, roster }: { report: TeamReport; roster: TeamReport[] }) {
  const i = useI18n();
  const viewer = useViewerKey();
  const call = workspaceCall(viewer);
  const qc = useQueryClient();
  const tasks = useQuery({
    queryKey: [...keys.tasks(), ...viewer, report.userId],
    queryFn: () => call(client => client.tasks(report.userId)),
    retry: false,
    gcTime: 0,
    refetchInterval: 30000,
    staleTime: 0,
  });
  const [selected, setSelected] = useState('');
  const [next, setNext] = useState('');
  const move = useMutation({
    mutationFn: () => call(client => client.reassignTask(selected, report.userId, UserId(next))),
    onSuccess: () => setSelected(''),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.tasks() }),
  });
  if (tasks.isError) return <ErrorState onRetry={() => void tasks.refetch()} />;
  if (!tasks.data) return <LoadingBlock />;
  const task = tasks.data.find((t) => t.id === selected);
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <Text variant="headline">{i.t('work.assigned')}</Text>
        <Button
          title={i.t('work.new')}
          icon="add"
          size="small"
          onPress={() => router.push({ pathname: '/new-task', params: { assignee: report.userId } })}
        />
      </View>
      <GridTable tools={{id:'report-tasks',area:'work'}}
        caption={i.t('work.assigned')}
        rows={tasks.data}
        rowKey={(t) => t.id}
        emptyLabel={i.t('desk.missing')}
        rowLabel={(r) => [r.title, i.t(`opt.task.${r.status}`)].join(', ')}
        onRowPress={(r) => {
          move.reset();
          setNext('');
          setSelected(r.id);
        }}
        columns={[
          {
            key: 'title',
            title: i.t('field.title.task'),
            width: 165,
            render: (t) => (
              <Text variant="subhead" weight="600">
                {t.title}
              </Text>
            ),
          },
          {
            key: 'status',
            title: i.t('field.status'),
            width: 106,
            render: (t) => <Text variant="footnote">{i.t(`opt.task.${t.status}`)}</Text>,
          },
          {
            key: 'due',
            title: i.t('field.due'),
            width: 112,
            render: (t) => <Text variant="footnote">{t.due ? i.date(t.due) : '—'}</Text>,
          },
          {
            key: 'priority',
            title: i.t('field.priority'),
            width: 110,
            render: (t) => <Text variant="footnote">{i.t(`work.priority.${t.priority}`)}</Text>,
          },
        ]}
      />
      {task && (
        <RecordPanel title={task.title} subtitle={report.name} busy={move.isPending} close={() => setSelected('')}>
          <Text>
            {i.t(`opt.task.${task.status}`)} · {task.due ? i.date(task.due) : i.t('work.noDue')}
          </Text>
          {task.status !== 'done' && (
            <>
              <EmployeeChoice
                choices={roster
                  .filter((p) => p.userId !== report.userId)
                  .map((p) => ({ value: p.userId, label: p.name, description: p.title }))}
                label={i.t('desk.people')}
                value={next}
                onChange={setNext}
              />
              {move.isError && <Notice error>{i.t('desk.unavailable')}</Notice>}
              <Button
                title={i.t('work.reassign')}
                loading={move.isPending}
                disabled={!next || move.isPending}
                onPress={() => move.mutate()}
              />
            </>
          )}
        </RecordPanel>
      )}
    </>
  );
}
